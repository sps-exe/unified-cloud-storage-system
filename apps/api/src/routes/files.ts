// =============================================================================
// UCSS API — Files Router
// =============================================================================
// Complete REST endpoints for file upload, quota-aware storage allocation,
// paginated browsing, metadata retrieval, streaming download, renaming, and
// soft deletion.
//
// RAW SQL USAGE:
// Backed by AllocationService and FilesService using PostgreSQL CTEs, advisory
// locks, window functions, and single-pass queries.
// =============================================================================

import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import { uploadSlots } from '../middleware/upload-slots.js';
import { z } from 'zod';
import fs from 'node:fs';
import { requireAuth, signFileToken, signShareToken, verifyShareToken, validateBody, validateQuery } from '../middleware/index.js';
import { AllocationService } from '../services/allocation.service.js';
import { AccountsService } from '../services/accounts.service.js';
import { FilesService } from '../services/files.service.js';
import { UploadService } from '../services/upload.service.js';
import { GoogleDriveService, isTokenRevokedError } from '../services/google-drive.service.js';
import { AppError, ValidationError, NotFoundError } from '../lib/errors.js';
import { env } from '../lib/env.js';
import { uploadTmpDir } from '../lib/tmp.js';
import { isSampleEmail, SAMPLE_MAX_UPLOAD_BYTES } from '../lib/sample-drive.js';
import { contentDisposition, guessMime, lockDownContent, parseRange, pipeToResponse } from '../lib/http.js';

export const filesRouter = Router();

// ─── Multer Configuration ───────────────────────────────────────────────────
// Spooled to disk (not RAM) so large files don't balloon the Node heap.
const storage = multer.diskStorage({
  destination: (req, _file, cb) => {
    // The ids arrive before the file, so the reservation is kept alive for as long as the bytes travel.
    req.res!.once('close', UploadService.hold(req.body?.fileId));
    cb(null, uploadTmpDir());
  },
});

export const uploadLimit = (req: Request) => (isSampleEmail(req.user!.email) ? Math.min(SAMPLE_MAX_UPLOAD_BYTES, env.MAX_UPLOAD_BYTES) : env.MAX_UPLOAD_BYTES);
const tooLarge = (req: Request) =>
  new AppError(413, 'FILE_TOO_LARGE', `This file is bigger than the ${Math.floor(uploadLimit(req) / 1024 ** 2)} MB limit ${isSampleEmail(req.user!.email) ? 'of sample mode' : 'of this server'}.`);

function handleMultipart(req: Request, res: Response, next: NextFunction) {
  // Without these caps one request with endless form fields fills the server's memory.
  multer({ storage, limits: { fileSize: uploadLimit(req), files: 1, fields: 8, parts: 9, fieldSize: 16 * 1024 } }).single('file')(req, res, async (err) => {
    if (err) {
      // The reservation ids are sent before the file, so a cut-off upload can give its space back right away.
      await UploadService.cancelReservation(req.user!.id, req.body?.fileId, 'Upload was cut off').catch(() => undefined);
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return next(tooLarge(req));
      }
      return next(new AppError(400, 'MULTIPART_ERROR', err.message));
    }
    next();
  });
}

// ─── Validation Schemas ─────────────────────────────────────────────────────

// 1000 is what the database holds; a long folder path easily passes 255. Postgres cannot store a zero byte.
// Other control characters are dropped: they are invisible, and one of them makes the folder listing unreadable.
export const nameSchema = z.string().transform((s) => s.replace(/[\x01-\x1f\x7f]/g, '')).pipe(z.string().max(1000, 'This name is too long (1000 characters at most)').refine((s) => !s.includes('\0'), 'This name has a character that cannot be saved')
  .refine((s) => !/^\.{1,2}$/.test(s.trim()), 'This name means “this folder” to a computer. Choose another one'));

const initiateUploadSchema = z.object({
  originalFilename: nameSchema.pipe(z.string().min(1, 'Original filename is required')),
  displayFilename: nameSchema.optional(),
  fileSizeBytes: z.union([z.string(), z.number()]).transform((val, ctx) => {
    try {
      const b = BigInt(val);
      if (b < BigInt(0)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'File size cannot be negative' });
        return z.NEVER;
      }
      return b;
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid file size integer' });
      return z.NEVER;
    }
  }),
  mimeType: nameSchema.optional(),
  driveAccountId: z.string().uuid().optional(),
});

const listFilesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
  search: nameSchema.optional(),
  mimeType: nameSchema.optional(),
  driveAccountId: z.string().uuid().optional(),
  sortBy: z.enum(['name', 'size', 'createdAt', 'updatedAt']).optional().default('createdAt'),
  sortOrder: z.enum(['asc', 'desc', 'ASC', 'DESC']).optional().default('desc'),
});

const renameFileSchema = z.object({
  displayFilename: nameSchema.pipe(z.string().min(1, 'Display filename cannot be empty')),
});

// ─── Routes ─────────────────────────────────────────────────────────────────

// Reject malformed ids up front; otherwise the ::uuid cast in SQL surfaces as a 500.
filesRouter.param('id', (_req, _res, next, id: string) => {
  next(z.string().uuid().safeParse(id).success ? undefined : new NotFoundError('File'));
});

/**
 * POST /api/files/allocate (and /initiate-upload)
 * Pre-flights storage reservation on the optimal Drive account.
 */
async function handleAllocate(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.user!.id;
    const { originalFilename, displayFilename, fileSizeBytes, mimeType, driveAccountId } = req.body;
    if (fileSizeBytes > BigInt(uploadLimit(req))) throw tooLarge(req);

    const allocation = await AllocationService.allocateStorage({
      userId,
      originalFilename,
      displayFilename,
      fileSizeBytes,
      mimeType: guessMime(originalFilename, mimeType),
      driveAccountId,
    });

    res.status(201).json({
      ok: true,
      data: {
        fileId: allocation.fileId,
        uploadOperationId: allocation.uploadOperationId,
        driveAccountId: allocation.driveAccountId,
        googleEmail: allocation.googleEmail,
        fileSizeBytes: allocation.fileSizeBytes.toString(),
      },
    });
  } catch (err) {
    next(err);
  }
}

filesRouter.post('/allocate', requireAuth, validateBody(initiateUploadSchema), handleAllocate);
filesRouter.post('/initiate-upload', requireAuth, validateBody(initiateUploadSchema), handleAllocate);

/**
 * POST /api/files/upload
 * Full multipart upload endpoint. Handles automatic allocation if not pre-allocated,
 * streams bytes to target Google Drive account, records SHA-256 checksum, and atomically
 * commits quota usage.
 */
const requireDrive = (req: Request, _res: Response, next: NextFunction) => {
  AllocationService.requireDrive(req.user!.id).then(() => next(), next);
};

filesRouter.post('/upload', requireAuth, uploadSlots, requireDrive, handleMultipart, async (req: Request, res: Response, next: NextFunction) => {
  const file = req.file;
  try {
    if (!file) throw new ValidationError('Missing file payload in "file" form field');

    const userId = req.user!.id;
    // multer decodes multipart filenames as latin1; recover the UTF-8 name.
    const originalFilename = nameSchema.parse(Buffer.from(file.originalname, 'latin1').toString('utf8'));
    const { fileId, uploadOperationId, displayFilename, driveAccountId } = req.body as Record<string, string | undefined>;
    const uuid = z.string().uuid();

    const newFileId = await UploadService.storeFromDisk({
      userId,
      filePath: file.path,
      sizeBytes: BigInt(file.size),
      originalFilename,
      displayFilename: nameSchema.parse(displayFilename || originalFilename),
      mimeType: guessMime(originalFilename, file.mimetype),
      ...(fileId && uploadOperationId
        ? { reservation: { fileId: uuid.parse(fileId), uploadOperationId: uuid.parse(uploadOperationId) } }
        : driveAccountId
          ? { driveAccountId: uuid.parse(driveAccountId) }
          : {}),
    });

    res.status(201).json({ ok: true, data: await FilesService.getFile(userId, newFileId) });
  } catch (err) {
    // Refused before it was stored: give the reserved space back now, not when the repair job runs.
    await UploadService.cancelReservation(req.user!.id, req.body?.fileId, 'Upload was refused').catch(() => undefined);
    next(err instanceof z.ZodError ? new ValidationError(err.issues[0]?.message ?? 'Invalid upload form') : err);
  } finally {
    if (file) fs.rm(file.path, { force: true }, () => undefined);
  }
});

/**
 * GET /api/files
 * Browses files with search, filtering, sorting, and pagination.
 */
filesRouter.get('/', requireAuth, validateQuery(listFilesQuerySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const query = (req as unknown as { parsedQuery: z.infer<typeof listFilesQuerySchema> }).parsedQuery;
    const cleanQuery: Record<string, unknown> = {
      page: query.page,
      pageSize: query.pageSize,
      sortBy: query.sortBy,
      sortOrder: (query.sortOrder?.toLowerCase() as 'asc' | 'desc') || 'desc',
    };
    if (query.search) cleanQuery.search = query.search;
    if (query.driveAccountId) cleanQuery.driveAccountId = query.driveAccountId;
    if (query.mimeType) cleanQuery.mimeType = query.mimeType;

    const result = await FilesService.listFiles(userId, cleanQuery as any);
    res.json({
      ok: true,
      data: result.files,
      meta: result.meta,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/files/:id
 * Retrieves metadata for a single file.
 */
filesRouter.get('/:id', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const fileId = String(req.params.id || '');
    const file = await FilesService.getFile(userId, fileId);
    res.json({
      ok: true,
      data: file,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Handles streaming file contents from Google Drive to client.
 * Supports HTTP 206 Partial Content (Range requests) for seeking in videos/audio
 * and inline preview for images, documents, and code.
 */
async function handleFileStream(req: Request, res: Response, next: NextFunction, forceInline = false) {
  try {
    const userId = req.user!.id;
    const fileId = String(req.params.id || '');
    const { file, encryptedRefreshToken } = await FilesService.prepareDownload(userId, fileId);

    if (!file.driveFileId) {
      throw new AppError(404, 'FILE_NOT_READY', 'File content is not ready or has no Drive reference');
    }

    const totalSize = BigInt(file.sizeBytes);
    const range = parseRange(req.headers.range, totalSize);
    if (range === 'unsatisfiable') {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }

    // Open the Drive stream first: if it fails, the error response must not inherit file headers.
    const fileStream = await GoogleDriveService.downloadFileStream({
      encryptedRefreshToken,
      driveFileId: file.driveFileId,
      ...(range ? { range: `bytes=${range.start}-${range.end}` } : {}),
    }).catch(async (err) => {
      if (isTokenRevokedError(err)) {
        const { driveAccountId } = await FilesService.getFile(userId, fileId);
        await AccountsService.markTokenExpired(userId, driveAccountId);
      }
      throw err;
    });

    const isInline = forceInline || req.query.inline === 'true';
    // The page may be hosted apart from this server; the token in the link is what guards the file.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(isInline ? 'inline' : 'attachment', file.displayFilename));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    lockDownContent(res, file.mimeType);
    if (file.checksumSha256) res.setHeader('ETag', `"${file.checksumSha256}"`);

    if (range) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${totalSize}`);
      res.setHeader('Content-Length', (range.end - range.start + 1n).toString());
    } else {
      res.status(200);
      res.setHeader('Content-Length', totalSize.toString());
    }
    pipeToResponse(fileStream, res);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/files/:id/cancel
 * Gives back the space of a reservation whose upload will not come. Finished files are untouched.
 * With ?stop=1 the person pressed Stop, so bytes already received are thrown away too.
 */
filesRouter.post('/:id/cancel', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    if (req.query.stop === '1') return void res.json({ ok: true, data: await UploadService.stop(req.user!.id, id) });
    await UploadService.cancelReservation(req.user!.id, id, 'Cancelled by the browser');
    res.json({ ok: true, data: {} });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/files/:id/link
 * Returns a token that can read only this file, for use in media and download URLs.
 */
filesRouter.post('/:id/link', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const file = await FilesService.getFile(req.user!.id, String(req.params.id));
    res.json({ ok: true, data: { token: signFileToken(req.user!, file.id) } });
  } catch (err) {
    next(err);
  }
});

/** POST makes a link anyone can download this file with; DELETE switches off every link made before. */
filesRouter.post('/:id/share', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const file = await FilesService.getFile(req.user!.id, String(req.params.id));
    const seconds = isSampleEmail(req.user!.email) ? 3600 : 7 * 24 * 3600;
    const madeAt = await FilesService.logShare(req.user!.id, file.id, 'FILE_SHARED');
    res.json({ ok: true, data: { token: signShareToken(req.user!, file.id, madeAt, seconds), expiresAt: new Date(madeAt.getTime() + seconds * 1000) } });
  } catch (err) {
    next(err);
  }
});

filesRouter.delete('/:id/share', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const file = await FilesService.getFile(req.user!.id, String(req.params.id));
    await FilesService.logShare(req.user!.id, file.id, 'FILE_UNSHARED');
    res.json({ ok: true, data: {} });
  } catch (err) {
    next(err);
  }
});

filesRouter.get('/shared/:token', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const link = (() => { try { return verifyShareToken(String(req.params.token)); } catch { return null; } })();
    if (!link || (await FilesService.shareStopped(link.fileId, link.madeAt))) {
      throw new AppError(410, 'LINK_DEAD', 'This link has ended. Ask for a new one.');
    }
    req.user = link.user;
    req.params.id = link.fileId;
    req.query = {}; // always a download, never shown inside the site
    await handleFileStream(req, res, next, false);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/files/:id/download
 * Prepares and streams file contents as an attachment.
 */
filesRouter.get('/:id/download', requireAuth, (req: Request, res: Response, next: NextFunction) => {
  handleFileStream(req, res, next, false);
});

/**
 * GET /api/files/:id/stream
 * Prepares and streams file contents inline with HTTP Range support for video/audio/PDF.
 */
filesRouter.get('/:id/stream', requireAuth, (req: Request, res: Response, next: NextFunction) => {
  handleFileStream(req, res, next, true);
});

/**
 * PATCH /api/files/:id
 * Renames a file's display name and syncs rename to Google Drive.
 */
filesRouter.patch(
  '/:id',
  requireAuth,
  validateBody(renameFileSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user!.id;
      const fileId = String(req.params.id || '');
      const updated = await FilesService.renameFile(userId, fileId, req.body.displayFilename);
      res.json({
        ok: true,
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * DELETE /api/files/:id
 * Soft deletes a file.
 */
filesRouter.delete('/:id', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const fileId = String(req.params.id || '');
    const result = await FilesService.softDeleteFile(userId, fileId, req.query.force === '1');
    res.json({
      ok: true,
      data: result,
    });
  } catch (err) {
    next(err);
  }
});
