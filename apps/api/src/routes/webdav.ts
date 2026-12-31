// =============================================================================
// UCSS API — Native WebDAV Server Router (RFC 4918)
// =============================================================================
// Enables native network drive mounting in macOS Finder (Cmd+K -> http://localhost:4000/webdav),
// Windows File Explorer ("Map network drive"), Cyberduck, and Linux file managers.
//
// Supported WebDAV Methods:
//   - OPTIONS: WebDAV capability discovery (Class 1 & 2 compliant)
//   - PROPFIND: Directory & file metadata listing with Depth 0 / 1
//   - GET / HEAD: Stream reading with HTTP 206 Range seeking
//   - PUT: File creation / upload from native desktop drag-and-drop
//   - DELETE: Permanent deletion (removes the file from Google Drive)
//   - MOVE: Rename / move
//   - LOCK / UNLOCK: Compatibility for macOS Finder and Windows Explorer locking
//   - PROPPATCH: Accepted and ignored (Explorer sets timestamps after a copy)
//   - MKCOL: Refused, because the drive has no sub-folders
// =============================================================================

import { Router, type Request, type Response, type NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { prisma } from '@ucss/database';
import { AllocationService } from '../services/allocation.service.js';
import { AuthService } from '../services/auth.service.js';
import { FilesService } from '../services/files.service.js';
import { GoogleDriveService } from '../services/google-drive.service.js';
import { UploadService } from '../services/upload.service.js';
import { logger } from '../lib/logger.js';
import { AppError, ValidationError } from '../lib/errors.js';
import { uploadTmpDir } from '../lib/tmp.js';
import { withLock } from '../lib/lock.js';
import { atOnce } from '../middleware/at-once.js';
import { uploadSlots } from '../middleware/upload-slots.js';
import { nameSchema, uploadLimit } from './files.js';
import { verifyAccessToken } from '../middleware/index.js';
import { contentDisposition, guessMime, lockDownContent, parseRange, pipeToResponse } from '../lib/http.js';

export const webdavRouter = Router();

// ─── Helper: XML Escaping ───────────────────────────────────────────────────

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/[\x00-\x1f\x7f]/g, '') // names saved before these were refused
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// ─── Helper: Names ──────────────────────────────────────────────────────────
// The drive is flat. A path from a folder upload ("photos/a.txt") is shown with a look-alike slash,
// which every file manager accepts, and turned back into the real one when it comes in again.
const SLASH = '\u2215';
const toDav = (name: string) => name.replaceAll('/', SLASH);
const hrefOf = (name: string) => `/webdav/${encodeURIComponent(toDav(name))}`;

/** The stored name a request path means. Refuses what cannot be a name. */
function davName(encoded: string): string {
  const raw = decodeURIComponent(encoded);
  if (raw.includes('\0') || raw.includes('/')) throw new ValidationError('This drive has no folders, and names cannot hold that character');
  if (!raw) return '';
  const name = nameSchema.safeParse(raw.replaceAll(SLASH, '/'));
  if (!name.success) throw new ValidationError(name.error.issues[0]!.message);
  return name.data;
}

/**
 * After the newest file of a name leaves the drive, an older one must not show up in its place:
 * it would look as if the delete did nothing. Older ones are renamed to "name (2)", never deleted.
 */
async function setAsideOlder(userId: string, name: string): Promise<void> {
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 2, file = await findFile(userId, name); file; file = await findFile(userId, name)) {
    let next: string;
    do next = `${stem.slice(0, 990 - ext.length)} (${n++})${ext}`;
    while (await findFile(userId, next));
    await FilesService.renameFile(userId, file.id, next);
  }
}

// ─── Helper: File Lookup ────────────────────────────────────────────────────

interface DavFile {
  id: string;
  display_filename: string;
  size_bytes: string;
  mime_type: string;
  created_at: Date;
  updated_at: Date;
  checksum_sha256: string | null;
  drive_file_id: string | null;
  encrypted_refresh_token: string;
}

/** The finished file a drive path refers to. Web uploads may share a name; the drive shows the latest one. */
async function findFile(userId: string, name: string): Promise<DavFile | undefined> {
  const [file] = await prisma.$queryRaw<DavFile[]>`
    SELECT f.id, f.display_filename, f.size_bytes::text, f.mime_type, f.created_at, f.updated_at,
           f.checksum_sha256, f.drive_file_id, da.encrypted_refresh_token
    FROM files f
    JOIN drive_accounts da ON da.id = f.drive_account_id
    WHERE f.user_id = ${userId}::uuid
      AND f.is_deleted = false
      AND f.upload_status = 'COMPLETED'::"UploadStatus"
      AND f.display_filename = ${name}
    ORDER BY f.updated_at DESC, f.id
    LIMIT 1;
  `;
  return file;
}

// ─── WebDAV Authentication Middleware ───────────────────────────────────────

// Finder/Explorer send Basic credentials on every request; bcrypt per request is too slow.
// Verified credentials are remembered in memory for a minute (keyed by a hash of the header).
const basicAuthCache = new Map<string, { user: { id: string; email: string }; expires: number }>();

async function authenticateWebDAV(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers['authorization'];

  if (!authHeader) {
    res.setHeader('WWW-Authenticate', 'Basic realm="UCSS Cloud Storage Network Drive"');
    res.status(401).send('Authentication required');
    return;
  }

  try {
    // 1. Check for Bearer token
    if (authHeader.startsWith('Bearer ')) {
      req.user = verifyAccessToken(authHeader.slice(7));
      return next();
    }

    // 2. Check for Basic Auth (standard WebDAV client auth)
    if (authHeader.startsWith('Basic ')) {
      const credentials = Buffer.from(authHeader.slice(6), 'base64').toString('utf8');
      const colonIdx = credentials.indexOf(':');
      if (colonIdx === -1) {
        res.setHeader('WWW-Authenticate', 'Basic realm="UCSS Cloud Storage Network Drive"');
        res.status(401).send('Invalid credentials format');
        return;
      }

      const cacheKey = crypto.createHash('sha256').update(authHeader).digest('hex');
      const cached = basicAuthCache.get(cacheKey);
      if (cached && cached.expires > Date.now()) {
        req.user = cached.user;
        return next();
      }

      const email = credentials.substring(0, colonIdx);
      const password = credentials.substring(colonIdx + 1);

      const loginResult = await AuthService.login(email, password, req.ip, { audit: false });
      req.user = { id: loginResult.user.id, email: loginResult.user.email };
      basicAuthCache.set(cacheKey, { user: req.user, expires: Date.now() + 60_000 });
      if (basicAuthCache.size > 500) basicAuthCache.delete(basicAuthCache.keys().next().value!);
      return next();
    }

    res.setHeader('WWW-Authenticate', 'Basic realm="UCSS Cloud Storage Network Drive"');
    res.status(401).send('Unsupported authentication method');
  } catch (error) {
    logger.warn({ error, ip: req.ip }, 'WebDAV authentication failed');
    res.setHeader('WWW-Authenticate', 'Basic realm="UCSS Cloud Storage Network Drive"');
    res.status(401).send('Authentication failed');
  }
}

// Apply authentication to all WebDAV operations
webdavRouter.use(authenticateWebDAV);

// ─── 1. OPTIONS Handler (Class 1 & 2 WebDAV Server) ─────────────────────────

webdavRouter.options('*', (_req: Request, res: Response) => {
  res.setHeader('DAV', '1, 2');
  res.setHeader('MS-Author-Via', 'DAV');
  res.setHeader(
    'Allow',
    'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MOVE, LOCK, UNLOCK',
  );
  res.status(200).end();
});

// ─── 2. PROPFIND Handler (Directory & File Metadata) ────────────────────────

// A listing is built whole in memory, so only so many may be on their way out at once.
const listingSlots = atOnce(20, 8);
webdavRouter.all('*', (req, res, next) => (req.method === 'PROPFIND' ? listingSlots(req, res, next) : next()));

webdavRouter.all('*', async (req: Request, res: Response, next: NextFunction) => {
  if (req.method !== 'PROPFIND') {
    return next();
  }

  try {
    const userId = req.user!.id;
    const depth = req.headers['depth'] || '1';
    const rawPath = davName(req.path.replace(/^\/+/, ''));

    // If requesting root folder
    if (!rawPath || rawPath === '') {
      let xml = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>/webdav/</D:href>
    <D:propstat>
      <D:prop>
        <D:resourcetype><D:collection/></D:resourcetype>
        <D:displayname>UCSS Cloud Storage</D:displayname>
        <D:getlastmodified>${new Date().toUTCString()}</D:getlastmodified>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>`;

      // If depth is not 0, list all active completed files
      if (depth !== '0') {
        const files = await prisma.$queryRaw<
          Array<{
            id: string;
            display_filename: string;
            size_bytes: string;
            mime_type: string;
            created_at: Date;
            updated_at: Date;
            checksum_sha256: string | null;
          }>
        >`
          SELECT DISTINCT ON (display_filename)
            id, display_filename, size_bytes::text, mime_type, created_at, updated_at, checksum_sha256
          FROM files
          WHERE user_id = ${userId}::uuid
            AND is_deleted = false
            AND upload_status = 'COMPLETED'::"UploadStatus"
          ORDER BY display_filename ASC, updated_at DESC, id;
        `;

        for (const file of files) {
          xml += `
  <D:response>
    <D:href>${hrefOf(file.display_filename)}</D:href>
    <D:propstat>
      <D:prop>
        <D:resourcetype/>
        <D:displayname>${escapeXml(toDav(file.display_filename))}</D:displayname>
        <D:getcontentlength>${file.size_bytes}</D:getcontentlength>
        <D:getcontenttype>${escapeXml(file.mime_type || 'application/octet-stream')}</D:getcontenttype>
        <D:getlastmodified>${new Date(file.updated_at).toUTCString()}</D:getlastmodified>
        <D:creationdate>${new Date(file.created_at).toISOString()}</D:creationdate>
        <D:getetag>"${file.checksum_sha256 || file.id}"</D:getetag>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>`;
        }
      }

      xml += `\n</D:multistatus>`;
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.status(207).send(xml);
      return;
    }

    // Specific file PROPFIND
    const file = await findFile(userId, rawPath);

    if (!file) {
      res.status(404).send('Not Found');
      return;
    }

    const xml = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>${hrefOf(file.display_filename)}</D:href>
    <D:propstat>
      <D:prop>
        <D:resourcetype/>
        <D:displayname>${escapeXml(toDav(file.display_filename))}</D:displayname>
        <D:getcontentlength>${file.size_bytes}</D:getcontentlength>
        <D:getcontenttype>${escapeXml(file.mime_type || 'application/octet-stream')}</D:getcontenttype>
        <D:getlastmodified>${new Date(file.updated_at).toUTCString()}</D:getlastmodified>
        <D:creationdate>${new Date(file.created_at).toISOString()}</D:creationdate>
        <D:getetag>"${file.checksum_sha256 || file.id}"</D:getetag>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
</D:multistatus>`;

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.status(207).send(xml);
  } catch (error) {
    logger.error({ error }, 'WebDAV PROPFIND failed');
    next(error);
  }
});

// ─── 3. GET / HEAD Handlers (Streaming with Range Support) ──────────────────

webdavRouter.get('*', async (req: Request, res: Response, next: NextFunction) => {
  if (req.method === 'HEAD') return next(); // Express routes HEAD here first; the head handler below answers without streaming
  try {
    const userId = req.user!.id;
    const rawPath = davName(req.path.replace(/^\/+/, ''));

    if (!rawPath) {
      res.status(200).json({ ok: true, message: 'UCSS WebDAV Root. Use a WebDAV client to mount.' });
      return;
    }

    const fileRecord = await findFile(userId, rawPath);

    if (!fileRecord || !fileRecord.drive_file_id) {
      res.status(404).send('File not found');
      return;
    }

    const totalSize = BigInt(fileRecord.size_bytes);
    const range = parseRange(req.headers['range'], totalSize);
    if (range === 'unsatisfiable') {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }

    const stream = await GoogleDriveService.downloadFileStream({
      encryptedRefreshToken: fileRecord.encrypted_refresh_token,
      driveFileId: fileRecord.drive_file_id,
      ...(range ? { range: `bytes=${range.start}-${range.end}` } : {}),
    });

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', fileRecord.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition('inline', toDav(fileRecord.display_filename)));
    lockDownContent(res, fileRecord.mime_type);
    if (fileRecord.checksum_sha256) res.setHeader('ETag', `"${fileRecord.checksum_sha256}"`);
    if (range) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${totalSize}`);
      res.setHeader('Content-Length', (range.end - range.start + 1n).toString());
    } else {
      res.status(200);
      res.setHeader('Content-Length', totalSize.toString());
    }
    pipeToResponse(stream, res);
  } catch (error) {
    logger.error({ error }, 'WebDAV GET failed');
    next(error);
  }
});

webdavRouter.head('*', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const rawPath = davName(req.path.replace(/^\/+/, ''));

    if (!rawPath) {
      res.status(200).end(); // the drive itself
      return;
    }

    const fileRecord = await findFile(userId, rawPath);

    if (!fileRecord) {
      res.status(404).end();
      return;
    }

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', fileRecord.mime_type || 'application/octet-stream');
    res.setHeader('Content-Length', fileRecord.size_bytes);
    res.setHeader('Last-Modified', new Date(fileRecord.updated_at).toUTCString());
    if (fileRecord.checksum_sha256) {
      res.setHeader('ETag', `"${fileRecord.checksum_sha256}"`);
    }
    res.status(200).end();
  } catch (error) {
    next(error);
  }
});

// ─── 4. PUT Handler (Native Desktop File Upload) ────────────────────────────

webdavRouter.put('*', uploadSlots, async (req: Request, res: Response, next: NextFunction) => {
  const tmpPath = path.join(uploadTmpDir(), `webdav-${crypto.randomUUID()}`);
  try {
    const userId = req.user!.id;
    const filename = davName(req.path.replace(/^\/+/, ''));

    if (!filename) {
      res.status(400).send('Filename missing');
      return;
    }

    // Ignore macOS system metadata files
    if (filename === '.DS_Store' || filename.startsWith('._')) {
      req.resume();
      res.status(201).end();
      return;
    }

    await AllocationService.requireDrive(userId);

    // Spool to disk with a hard size cap instead of buffering the body in memory.
    let received = 0;
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > uploadLimit(req)) throw new AppError(413, 'FILE_TOO_LARGE', 'File exceeds the upload limit of this server');
    req.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > uploadLimit(req)) req.destroy(new AppError(413, 'FILE_TOO_LARGE', 'File exceeds the upload limit of this server'));
    });
    await pipeline(req, fs.createWriteStream(tmpPath));

    // PUT replaces: remember what currently has this name, delete it once the new copy is safe.
    const previous = await findFile(userId, filename);

    await UploadService.storeFromDisk({
      userId,
      filePath: tmpPath,
      sizeBytes: BigInt(received),
      originalFilename: filename,
      displayFilename: filename,
      mimeType: guessMime(filename, req.headers['content-type']),
    });

    // The upload took a while: delete the old copy only if it is still there under this name, not renamed away.
    if (previous) await withLock(`dav:${userId}`, async () => {
      if (await prisma.file.findFirst({ where: { id: previous.id, displayFilename: filename, isDeleted: false } })) {
        await FilesService.softDeleteFile(userId, previous.id, true);
      }
    });
    res.status(previous ? 204 : 201).end();
  } catch (error) {
    logger.error({ error }, 'WebDAV PUT upload failed');
    next(error);
  } finally {
    fs.rm(tmpPath, { force: true }, () => undefined);
  }
});

// ─── 5. DELETE Handler (Permanent) ──────────────────────────────

webdavRouter.delete('*', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const filename = davName(req.path.replace(/^\/+/, ''));

    if (!filename) {
      res.status(400).send('Filename missing');
      return;
    }

    await withLock(`dav:${userId}`, async () => {
      const file = await findFile(userId, filename);
      if (!file) return void res.status(404).send('File not found');
      await FilesService.softDeleteFile(userId, file.id);
      await setAsideOlder(userId, filename);
      res.status(204).end();
    });
  } catch (error) {
    next(error);
  }
});

// ─── 6. MOVE Handler (Desktop File Rename) ───────────────────────────────────

webdavRouter.all('*', async (req: Request, res: Response, next: NextFunction) => {
  if (req.method !== 'MOVE') return next();

  try {
    const userId = req.user!.id;
    const sourceFilename = davName(req.path.replace(/^\/+/, ''));
    const destinationHeader = req.headers['destination'];

    if (!destinationHeader || typeof destinationHeader !== 'string') {
      res.status(400).send('Missing Destination header');
      return;
    }

    const destUrl = new URL(destinationHeader, `http://${req.headers.host || 'localhost'}`);
    // Trimmed like the stored name, or "a.txt " would count as another file and set this one aside.
    const destFilename = davName(destUrl.pathname.replace(/^\/webdav\/?/, '')).trim();

    await withLock(`dav:${userId}`, async () => {
      const file = await findFile(userId, sourceFilename);
      if (!file) return void res.status(404).send('Source file not found');
      if (!destFilename) return void res.status(400).send('Destination must be a file name directly under /webdav/');

      const clobbered = destFilename === sourceFilename ? undefined : await findFile(userId, destFilename);
      if (clobbered && String(req.headers['overwrite'] ?? 'T').toUpperCase() === 'F') {
        return void res.status(412).send('Destination exists and Overwrite is F');
      }
      await FilesService.renameFile(userId, file.id, destFilename);
      if (clobbered) await FilesService.softDeleteFile(userId, clobbered.id, true);
      if (destFilename !== sourceFilename) await setAsideOlder(userId, sourceFilename);
      res.status(clobbered ? 204 : 201).end();
    });
  } catch (error) {
    next(error);
  }
});

// ─── 7. LOCK / UNLOCK Handlers (macOS Finder Compatibility) ─────────────────

webdavRouter.all('*', (req: Request, res: Response, next: NextFunction) => {
  if (req.method === 'LOCK') {
    const lockToken = `opaquelocktoken:${crypto.randomUUID()}`;
    res.setHeader('Lock-Token', `<${lockToken}>`);
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<D:prop xmlns:D="DAV:">
  <D:lockdiscovery>
    <D:activelock>
      <D:locktype><D:write/></D:locktype>
      <D:lockscope><D:exclusive/></D:lockscope>
      <D:depth>Infinity</D:depth>
      <D:owner><D:href>${escapeXml(req.user?.email || 'ucss')}</D:href></D:owner>
      <D:timeout>Second-3600</D:timeout>
      <D:locktoken><D:href>${lockToken}</D:href></D:locktoken>
    </D:activelock>
  </D:lockdiscovery>
</D:prop>`;
    res.status(200).send(xml);
    return;
  }

  if (req.method === 'UNLOCK') {
    res.status(204).end();
    return;
  }

  if (req.method === 'PROPPATCH') {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.status(207).send(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"/>`);
    return;
  }

  if (req.method === 'MKCOL') {
    res.status(403).send('This drive does not support sub-folders');
    return;
  }

  next();
});
