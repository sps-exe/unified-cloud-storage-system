// =============================================================================
// UCSS API — Pretend Google Drive for sample mode
// =============================================================================
// Answers the few Drive calls UCSS makes, from a folder on this server. Everything above it
// (choosing a drive, reserving, hashing, retrying, repairing) is the same code real drives use.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { drive_v3 } from '@googleapis/drive';
import { uploadTmpDir } from './tmp.js';

const TOKEN_PREFIX = 'sample-drive:';
const SAMPLE_DOMAIN = '@sample.ucss.invalid'; // .invalid can never be a real address

export const isSampleEmail = (email: string) => email.toLowerCase().endsWith(SAMPLE_DOMAIN);
export const newSampleEmail = () => `${crypto.randomUUID()}${SAMPLE_DOMAIN}`;
export const sampleEmailPattern = `%${SAMPLE_DOMAIN}`;

/** Biggest single upload in sample mode, so visitors cannot fill the server's disk. */
export const SAMPLE_MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

interface StoredFile { size: number; tag?: string; name?: string; md5?: string; trashed?: boolean }
interface OldFile { name: string; size: number; md5: string }
interface SampleDrive { limit: number; otherUsed: number; plugged: boolean; files: Map<string, StoredFile>; old: Map<string, OldFile> }

/** All pretend drives together, so a crowd of visitors cannot fill the server's disk. */
const SAMPLE_MAX_TOTAL_BYTES = 500 * 1024 * 1024;

// shortcut: kept in memory, so one server process only and a restart ends every sample; use a table if UCSS ever runs on several servers.
const drives = new Map<string, SampleDrive>();

const sampleRoot = () => path.join(path.dirname(uploadTmpDir()), 'ucss-sample');
const dirOf = (id: string) => path.join(sampleRoot(), id);
const usedBy = (d: SampleDrive) => d.otherUsed + [...d.files.values()].reduce((sum, f) => sum + f.size, 0);

export function createSampleDrive(id: string, limit: number, otherUsed: number, already: OldFile[] = []): string {
  drives.set(id, { limit, otherUsed, plugged: true, files: new Map(), old: new Map(already.map((f) => [crypto.randomUUID(), f])) });
  fs.mkdirSync(dirOf(id), { recursive: true });
  return TOKEN_PREFIX + id;
}

export function setSampleDrivePlugged(id: string, plugged: boolean): void {
  const drive = drives.get(id);
  if (drive) drive.plugged = plugged;
}

export function removeSampleDrive(id: string): void {
  drives.delete(id);
  fs.rmSync(dirOf(id), { recursive: true, force: true });
}

export function wipeSampleFolder(): void {
  drives.clear();
  fs.rmSync(sampleRoot(), { recursive: true, force: true });
}

const httpError = (code: number, message: string) => Object.assign(new Error(message), { code });

/** The pretend Drive client for a sample token, or undefined for a real Google token. */
export function sampleDriveClient(token: string): drive_v3.Drive | undefined {
  if (!token.startsWith(TOKEN_PREFIX)) return undefined;
  const id = token.slice(TOKEN_PREFIX.length);
  const open = () => {
    const drive = drives.get(id);
    if (!drive?.plugged) throw new Error('invalid_grant'); // what Google says once access is withdrawn
    return drive;
  };
  const stored = (drive: SampleDrive, fileId: string) => {
    const file = drive.files.get(fileId);
    if (!file) throw httpError(404, 'File not found');
    return file;
  };

  const client = {
    about: {
      get: async () => {
        const d = open();
        const used = usedBy(d);
        return { data: { storageQuota: { limit: String(d.limit), usage: String(used), usageInDrive: String(used - d.otherUsed), usageInDriveTrash: '0' } } };
      },
    },
    files: {
      list: async ({ q }: { q: string }) => {
        const d = open();
        if (q.includes("'me' in owners")) {
          const all = [...d.old, ...[...d.files].filter(([, f]) => !f.trashed)];
          return { data: { files: all.map(([fileId, f]) => ({ id: fileId, name: f.name, quotaBytesUsed: String(f.size), md5Checksum: f.md5 })) } };
        }
        const tag = /value='([^']+)'/.exec(q)?.[1];
        return { data: { files: tag ? [...d.files].filter(([, f]) => f.tag === tag).map(([fileId]) => ({ id: fileId })) : [{ id: 'root' }] } };
      },
      create: async ({ requestBody, media }: { requestBody: { name?: string; appProperties?: { ucssUploadId?: string } }; media: { body: Readable } }) => {
        const d = open();
        const fileId = crypto.randomUUID();
        const target = path.join(dirOf(id), fileId);
        await pipeline(media.body, fs.createWriteStream(target));
        const { size } = fs.statSync(target);
        const everyone = [...drives.values()].reduce((sum, other) => sum + usedBy(other) - other.otherUsed, 0);
        if (usedBy(d) + size > d.limit || everyone + size > SAMPLE_MAX_TOTAL_BYTES) {
          fs.rmSync(target, { force: true });
          throw httpError(403, "The user's Drive storage quota has been exceeded.");
        }
        const md5 = crypto.createHash('md5').update(fs.readFileSync(target)).digest('hex');
        d.files.set(fileId, { size, tag: requestBody.appProperties?.ucssUploadId, name: requestBody.name, md5 });
        return { data: { id: fileId } };
      },
      get: async ({ fileId }: { fileId: string }, options: { headers?: Record<string, string> }) => {
        stored(open(), fileId);
        const range = /^bytes=(\d+)-(\d+)$/.exec(options.headers?.['Range'] ?? '');
        return { data: fs.createReadStream(path.join(dirOf(id), fileId), range ? { start: Number(range[1]), end: Number(range[2]) } : {}) };
      },
      update: async ({ fileId, requestBody }: { fileId: string; requestBody?: { trashed?: boolean } }) => {
        const d = open();
        // Binning a file that was already there: like Google, the space comes back only when Trash is emptied.
        if (requestBody?.trashed && d.old.delete(fileId)) return { data: { id: fileId } };
        const file = stored(d, fileId);
        if (requestBody?.trashed) file.trashed = true;
        return { data: { id: fileId } };
      },
      delete: async ({ fileId }: { fileId: string }) => {
        const d = open();
        stored(d, fileId);
        d.files.delete(fileId);
        fs.rmSync(path.join(dirOf(id), fileId), { force: true });
        return {};
      },
    },
  };
  return client as unknown as drive_v3.Drive;
}
