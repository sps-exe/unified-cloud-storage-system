// =============================================================================
// Upload → list → range-stream → delete, against a real Postgres and a fake Drive.
// Run with a throwaway DB:  DATABASE_URL=postgresql://…/ucss_scratch pnpm --filter @ucss/api test
// =============================================================================

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { prisma } from '@ucss/database';
import { createApp } from '../app.js';
import { GoogleDriveService } from '../services/google-drive.service.js';
import { encryptToken } from '../lib/crypto.js';
import { AllocationService } from '../services/allocation.service.js';
import { ReconciliationService } from '../services/reconciliation.service.js';

const app = createApp();
const drive = new Map<string, Buffer>();

const email = `flow_${Date.now()}@ucss.dev`;
const password = 'Password123!@#';
const content = Buffer.from('héllo unified storage — 0123456789');
let token = '';
let userId = '';
let accountId = '';

const used = async () =>
  (await prisma.$queryRaw<Array<{ u: string; r: string }>>`
    SELECT quota_used_bytes::text AS u, reserved_bytes::text AS r FROM drive_accounts WHERE id = ${accountId}::uuid`)[0]!;

beforeAll(async () => {
  vi.spyOn(GoogleDriveService, 'uploadFile').mockImplementation(async ({ body }) => {
    const chunks: Buffer[] = [];
    const source = typeof body === 'function' ? body() : body;
    for await (const c of source as AsyncIterable<Buffer>) chunks.push(c);
    const id = `drive-${crypto.randomUUID()}`; // drive_file_id is unique in the database
    drive.set(id, Buffer.concat(chunks));
    return { driveFileId: id };
  });
  vi.spyOn(GoogleDriveService, 'downloadFileStream').mockImplementation(async ({ driveFileId, range }) => {
    const buf = drive.get(driveFileId)!;
    const m = range && /bytes=(\d+)-(\d+)/.exec(range);
    return Readable.from(m ? buf.subarray(Number(m[1]), Number(m[2]) + 1) : buf);
  });
  vi.spyOn(GoogleDriveService, 'deleteFile').mockImplementation(async (_t, id) => drive.delete(id));

  const reg = await request(app).post('/api/auth/register').send({ email, password });
  token = reg.body.data.accessToken;
  userId = reg.body.data.user.id;
  const [acc] = await prisma.$queryRaw<Array<{ id: string }>>`
    INSERT INTO drive_accounts (id, user_id, google_email, google_account_id, encrypted_refresh_token, status,
      quota_limit_bytes, quota_used_bytes, reserved_bytes, updated_at)
    VALUES (gen_random_uuid(), ${userId}::uuid, 'fake@gmail.com', 'perm-1', ${encryptToken('fake')},
      'ACTIVE'::"AccountStatus", 16106127360, 0, 0, NOW())
    RETURNING id`;
  accountId = acc!.id;
});

afterAll(async () => {
  // files → drive_accounts is ON DELETE RESTRICT, so clear files before the user cascade
  await prisma.$executeRaw`DELETE FROM files WHERE user_id = ${userId}::uuid`;
  await prisma.$executeRaw`DELETE FROM users WHERE id = ${userId}::uuid`;
  vi.restoreAllMocks();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe('file lifecycle', () => {
  let fileId = '';

  it('uploads a file (multipart → disk → Drive) and commits quota', async () => {
    const res = await request(app)
      .post('/api/files/upload')
      .set(auth())
      .attach('file', content, { filename: 'résumé.txt', contentType: 'text/plain' });
    expect(res.status).toBe(201);
    fileId = res.body.data.id;
    expect(res.body.data.originalFilename).toBe('résumé.txt');
    expect(res.body.data.checksumSha256).toBe(crypto.createHash('sha256').update(content).digest('hex'));
    expect(await used()).toEqual({ u: String(content.length), r: '0' });
  });

  it('lists with working type filters', async () => {
    const hit = await request(app).get('/api/files?mimeType=text/').set(auth());
    expect(hit.body.data).toHaveLength(1);
    const multi = await request(app).get('/api/files?mimeType=image/,text/plain').set(auth());
    expect(multi.body.data).toHaveLength(1);
    const miss = await request(app).get('/api/files?mimeType=image/').set(auth());
    expect(miss.body.data).toHaveLength(0);
    const byUpdated = await request(app).get('/api/files?sortBy=updatedAt&sortOrder=asc').set(auth());
    expect(byUpdated.status).toBe(200);
  });

  it('serves ranges, suffix ranges and rejects unsatisfiable ones', async () => {
    const part = await request(app).get(`/api/files/${fileId}/stream`).set(auth()).set('Range', 'bytes=2-5').buffer().parse(binary);
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 2-5/${content.length}`);
    expect(Buffer.from(part.body)).toEqual(content.subarray(2, 6));

    const full = await request(app).get(`/api/files/${fileId}/download`).set(auth()).buffer().parse(binary);
    expect(full.status).toBe(200);
    expect(full.headers['content-disposition']).toContain("filename*=UTF-8''r%C3%A9sum%C3%A9.txt");
    expect(Buffer.from(full.body)).toEqual(content);

    const bad = await request(app).get(`/api/files/${fileId}/stream`).set(auth()).set('Range', 'bytes=9999-');
    expect(bad.status).toBe(416);
  });

  it('puts only a file-scoped token in URLs, never the login token', async () => {
    const link = await request(app).post(`/api/files/${fileId}/link`).set(auth());
    expect(link.status).toBe(200);
    const scoped = link.body.data.token;
    const other = crypto.randomUUID();
    expect((await request(app).get(`/api/files/${fileId}/stream?token=${scoped}`)).status).toBe(200);
    expect((await request(app).get(`/api/files/${other}/stream?token=${scoped}`)).status).toBe(401);
    expect((await request(app).get(`/api/files/${fileId}/stream?token=${token}`)).status).toBe(401);
    expect((await request(app).get(`/api/files?token=${scoped}`)).status).toBe(401);
    expect((await request(app).get('/api/files').set({ Authorization: `Bearer ${scoped}` })).status).toBe(401);
    expect((await request(app).get('/webdav/').set({ Authorization: `Bearer ${scoped}` })).status).toBe(401);
    expect((await request(app).post(`/api/files/${other}/link`).set(auth())).status).toBe(404);
    expect((await request(app).get('/api/files/not-a-uuid').set(auth())).status).toBe(404);
  });

  it('scopes admin health to the caller', async () => {
    const res = await request(app).get('/api/admin/health').set(auth());
    expect(res.body.data.completedFiles).toBe(1);
  });

  it('deletes from Drive and frees the quota', async () => {
    const res = await request(app).delete(`/api/files/${fileId}`).set(auth());
    expect(res.status).toBe(200);
    expect(drive.size).toBe(0);
    expect(await used()).toEqual({ u: '0', r: '0' });
    expect((await request(app).get('/api/files').set(auth())).body.data).toHaveLength(0);
  });

  it('releases the reservation when the Drive upload fails', async () => {
    vi.mocked(GoogleDriveService.uploadFile).mockRejectedValueOnce(new Error('drive down'));
    const res = await request(app).post('/api/files/upload').set(auth()).attach('file', content, 'x.txt');
    expect(res.status).toBe(500);
    expect(await used()).toEqual({ u: '0', r: '0' });
  });
});

describe('reservations', () => {
  const reserve = (bytes: number) =>
    AllocationService.allocateStorage({ userId, originalFilename: 'r.bin', fileSizeBytes: BigInt(bytes) });

  it('lets a reservation be used only once, even by simultaneous uploads', async () => {
    const before = await used();
    const r = await reserve(content.length);
    const send = () =>
      request(app).post('/api/files/upload').set(auth())
        .field('fileId', r.fileId).field('uploadOperationId', r.uploadOperationId).attach('file', content, 'r.bin');
    // Hold both uploads at the point where each has seen the reservation as free.
    const mark = AllocationService.markUploading.bind(AllocationService);
    let waiting = 0;
    const gate = vi.spyOn(AllocationService, 'markUploading').mockImplementation(async (...args) => {
      waiting++;
      for (let i = 0; i < 50 && waiting < 2; i++) await new Promise((r2) => setTimeout(r2, 10));
      return mark(...args);
    });
    const statuses = (await Promise.all([send(), send()])).map((x) => x.status).sort();
    gate.mockRestore();
    expect(statuses[0]).toBe(201);
    expect(statuses[1]).toBeGreaterThanOrEqual(400);
    expect(await used()).toEqual({ u: String(Number(before.u) + content.length), r: '0' });
    await request(app).delete(`/api/files/${r.fileId}`).set(auth());
  });

  it('never releases or commits the same reservation twice', async () => {
    const mine = await reserve(100);
    const other = await reserve(100);
    const release = { ...mine, reservedBytesToRelease: 100n, errorMessage: 'x' };
    await AllocationService.releaseReservation(release);
    await AllocationService.releaseReservation(release);
    expect((await used()).r).toBe('100');
    await expect(
      AllocationService.commitUploadSuccess({ ...mine, userId, googleDriveFileId: 'late', checksumSha256: 'x', durationMs: 1 }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect((await used()).r).toBe('100');
    await AllocationService.releaseReservation({ ...other, reservedBytesToRelease: 100n, errorMessage: 'x' });
  });

  it('keeps a reservation that is made while the repair job runs', async () => {
    await prisma.$executeRaw`UPDATE drive_accounts SET reserved_bytes = 50 WHERE id = ${accountId}::uuid`; // drift to repair
    let repair: Promise<unknown> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE drive_accounts SET reserved_bytes = reserved_bytes + 100 WHERE id = ${accountId}::uuid`;
      await tx.$executeRaw`
        INSERT INTO files (id, user_id, drive_account_id, original_filename, display_filename, mime_type, size_bytes, upload_status, updated_at)
        VALUES (gen_random_uuid(), ${userId}::uuid, ${accountId}::uuid, 'race', 'race', 'x/y', 100, 'PENDING'::"UploadStatus", NOW())`;
      repair = ReconciliationService.reconcileOrphanedReservations(userId);
      await new Promise((r) => setTimeout(r, 500)); // the repair job is now waiting on this transaction
    });
    await repair;
    expect((await used()).r).toBe('100');
    await prisma.$executeRaw`DELETE FROM files WHERE display_filename = 'race' AND user_id = ${userId}::uuid`;
    await prisma.$executeRaw`UPDATE drive_accounts SET reserved_bytes = 0 WHERE id = ${accountId}::uuid`;
  });
});

describe('network drive (WebDAV)', () => {
  const put = (name: string, body: Buffer | string) =>
    request(app).put(`/webdav/${encodeURIComponent(name)}`).set(auth()).set('Content-Type', 'text/plain').send(body);
  const read = async (name: string) =>
    (await request(app).get(`/webdav/${encodeURIComponent(name)}`).set(auth()).buffer().parse(binary)).body.toString();
  const names = async () =>
    [...(await request(app).propfind('/webdav/').set(auth()).set('Depth', '1').buffer().parse(binary)).body
      .toString().matchAll(/<D:href>\/webdav\/([^<]+)</g)].map((m: RegExpMatchArray) => decodeURIComponent(m[1]!));

  it('writes, replaces, renames and deletes', async () => {
    expect((await put('a b.txt', 'one')).status).toBe(201);
    expect((await put('a b.txt', 'two')).status).toBe(204);
    expect(await read('a b.txt')).toBe('two');
    expect((await request(app).move('/webdav/a%20b.txt').set(auth()).set('Destination', '/webdav/c.txt')).status).toBe(201);
    expect(await names()).toEqual(['c.txt']);
    expect((await request(app).delete('/webdav/c.txt').set(auth())).status).toBe(204);
    expect(await names()).toEqual([]);
  });

  it('acts on the real file, not on a failed upload with the same name', async () => {
    vi.mocked(GoogleDriveService.uploadFile).mockRejectedValueOnce(new Error('drive down'));
    expect((await put('same.txt', 'broken')).status).toBe(500);
    await put('same.txt', 'good');
    await request(app).move('/webdav/same.txt').set(auth()).set('Destination', '/webdav/moved.txt');
    expect(await names()).toEqual(['moved.txt']);
    vi.mocked(GoogleDriveService.uploadFile).mockRejectedValueOnce(new Error('drive down'));
    await put('moved.txt', 'broken');
    await request(app).delete('/webdav/moved.txt').set(auth());
    expect(await names()).toEqual([]);
  });

  it('stores empty files instead of only claiming to', async () => {
    expect((await put('empty.txt', '')).status).toBe(201);
    expect(await names()).toEqual(['empty.txt']);
    expect(await read('empty.txt')).toBe('');
    await request(app).delete('/webdav/empty.txt').set(auth());
    const web = await request(app).post('/api/files/allocate').set(auth()).send({ originalFilename: '__init__.py', fileSizeBytes: 0 });
    expect(web.status).toBe(201);
  });

  it('refuses folders and does not advertise what it cannot do', async () => {
    expect((await request(app).mkcol('/webdav/folder').set(auth())).status).toBe(403);
    const allow = (await request(app).options('/webdav/')).headers['allow'];
    expect(allow).toContain('PROPFIND');
    expect(allow).not.toMatch(/COPY|MKCOL/);
  });

  it('replaces only the visible copy when web uploads share a name', async () => {
    for (const body of ['older', 'newer']) await request(app).post('/api/files/upload').set(auth()).attach('file', Buffer.from(body), 'dup.txt');
    expect(await names()).toEqual(['dup.txt']);
    expect(await read('dup.txt')).toBe('newer');
    await put('dup.txt', 'saved');
    expect(await read('dup.txt')).toBe('saved');
    await request(app).delete('/webdav/dup.txt').set(auth());
    expect(await read('dup (2).txt')).toBe('older'); // kept, but no longer under the deleted name
    expect(await names()).toEqual(['dup (2).txt']);
    await request(app).delete('/webdav/dup%20(2).txt').set(auth());
  });
});

describe('public config', () => {
  it('reports setup state without auth', async () => {
    const res = await request(app).get('/api/config');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ registrationOpen: true });
    expect(typeof res.body.data.googleConfigured).toBe('boolean');
  });
});

function binary(res: any, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}
