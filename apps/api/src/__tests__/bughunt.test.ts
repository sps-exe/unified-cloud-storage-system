// =============================================================================
// Slow and abandoned requests, the folder view, and sign-out. Each failed before its fix.
// Real Postgres, fake Google Drive, real sockets where timing matters.
// =============================================================================

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { prisma } from '@ucss/database';
import { createApp } from '../app.js';
import { env } from '../lib/env.js';
import { encryptToken } from '../lib/crypto.js';
import { GoogleDriveService } from '../services/google-drive.service.js';

const app = createApp();
const GB = 1024 ** 3;
const drive = new Map<string, Buffer>();
const users: string[] = [];
let server: http.Server;
let port = 0;
/** While set, the pretend Google takes this long to answer an upload. */
let gate: Promise<void> | null = null;
let entered = () => {};

async function signUp(withDrive = true) {
  const res = await request(app).post('/api/auth/register').send({ email: `b_${crypto.randomUUID()}@ucss.dev`, password: 'Password123!@#' });
  const user = { id: res.body.data.user.id as string, auth: { Authorization: `Bearer ${res.body.data.accessToken}` }, refresh: res.body.data.refreshToken as string };
  users.push(user.id);
  if (withDrive) {
    await prisma.$executeRaw`
      INSERT INTO drive_accounts (id, user_id, google_email, google_account_id, encrypted_refresh_token, status, quota_limit_bytes, quota_used_bytes, updated_at)
      VALUES (gen_random_uuid(), ${user.id}::uuid, 'd@gmail.com', ${crypto.randomUUID()}, ${encryptToken('fake')}, 'ACTIVE'::"AccountStatus", ${BigInt(GB)}, ${BigInt(0)}, NOW())`;
  }
  return user;
}
type User = Awaited<ReturnType<typeof signUp>>;

const names = async (u: User) => ((await request(app).get('/api/files').set(u.auth)).body.data as Array<{ displayFilename: string }>).map((f) => f.displayFilename).sort();
const reserved = async (u: User) => (await prisma.$queryRaw<Array<{ n: string }>>`SELECT COALESCE(SUM(reserved_bytes), 0)::text AS n FROM drive_accounts WHERE user_id = ${u.id}::uuid`)[0]!.n;
const upload = (u: User, name: string, body = 'x') => request(app).post('/api/files/upload').set(u.auth).attach('file', Buffer.from(body), name);
const listing = async (u: User) => {
  const res = await request(app).propfind('/webdav/').set(u.auth).set('Depth', '1').buffer().parse((r: any, cb) => {
    let text = '';
    r.on('data', (c: Buffer) => (text += c));
    r.on('end', () => cb(null, text));
  });
  expect(res.status).toBe(207);
  return res.body as unknown as string;
};
const allocate = async (u: User, name: string, size: number) =>
  (await request(app).post('/api/files/allocate').set(u.auth).send({ originalFilename: name, fileSizeBytes: size })).body.data as { fileId: string; uploadOperationId: string };

/** A multipart upload sent in two halves, so a test can act while it is on the line. */
function slowUpload(u: User, slot: { fileId: string; uploadOperationId: string }, content: string) {
  const b = 'slowboundary';
  const field = (n: string, v: string) => `--${b}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`;
  const head = field('fileId', slot.fileId) + field('uploadOperationId', slot.uploadOperationId) + `--${b}\r\nContent-Disposition: form-data; name="file"; filename="slow.txt"\r\nContent-Type: text/plain\r\n\r\n`;
  const tail = `\r\n--${b}--\r\n`;
  const req = http.request({ port, method: 'POST', path: '/api/files/upload', headers: { ...u.auth, 'Content-Type': `multipart/form-data; boundary=${b}`, 'Content-Length': Buffer.byteLength(head + content + tail) } });
  const answer = new Promise<number>((resolve) => {
    req.on('response', (res) => { res.resume(); resolve(res.statusCode!); });
    req.on('error', () => resolve(0));
  });
  req.write(head + content.slice(0, 1));
  return { answer, finish: () => req.end(content.slice(1) + tail), abort: () => req.destroy() };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function holdGoogle() {
  let release = () => {};
  gate = new Promise<void>((r) => (release = r));
  const arrived = new Promise<void>((r) => (entered = r));
  return { arrived, release: () => { gate = null; release(); } };
}

beforeAll(async () => {
  vi.spyOn(GoogleDriveService, 'uploadFile').mockImplementation(async ({ body }) => {
    const chunks: Buffer[] = [];
    for await (const c of (typeof body === 'function' ? body() : body) as AsyncIterable<Buffer>) chunks.push(c);
    entered();
    await gate;
    const id = crypto.randomUUID();
    drive.set(id, Buffer.concat(chunks));
    return { driveFileId: id };
  });
  vi.spyOn(GoogleDriveService, 'downloadFileStream').mockImplementation(async ({ driveFileId }) => Readable.from(drive.get(driveFileId)!));
  vi.spyOn(GoogleDriveService, 'deleteFile').mockImplementation(async (_t, id) => drive.delete(id));
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.close();
  for (const id of users) {
    await prisma.$executeRaw`DELETE FROM files WHERE user_id = ${id}::uuid`;
    await prisma.$executeRaw`DELETE FROM users WHERE id = ${id}::uuid`;
  }
  vi.restoreAllMocks();
});

describe('slow and abandoned uploads', () => {
  it('keeps a reservation while its bytes are still arriving, even through "check and repair"', async () => {
    const u = await signUp();
    const slot = await allocate(u, 'slow.txt', 5);
    const line = slowUpload(u, slot, 'hello');
    await wait(150);
    await prisma.$executeRaw`UPDATE files SET updated_at = NOW() - INTERVAL '6 minutes' WHERE id = ${slot.fileId}::uuid`;
    const report = await request(app).post('/api/admin/reconcile').set(u.auth).send({ pendingThresholdMinutes: 0, uploadingThresholdMinutes: 0 });
    expect(report.body.data.stuckUploadsRecovered).toEqual([]);
    line.finish();
    expect(await line.answer).toBe(201);
    expect(await names(u)).toEqual(['slow.txt']);
  });

  it('saves nothing when the person presses Stop while Google is still taking the file', async () => {
    const u = await signUp();
    const slot = await allocate(u, 'stop.txt', 5);
    const google = holdGoogle();
    const line = slowUpload(u, slot, 'hello');
    line.finish();
    await google.arrived;
    const stopped = await request(app).post(`/api/files/${slot.fileId}/cancel?stop=1`).set(u.auth);
    expect(stopped.body.data).toEqual({ saved: false });
    line.abort();
    const before = drive.size;
    google.release();
    await vi.waitFor(async () => expect(await reserved(u)).toBe('0'));
    expect(await names(u)).toEqual([]);
    expect(drive.size).toBe(before); // the copy on Google was removed again
  });

  it('says so when Stop came too late', async () => {
    const u = await signUp();
    const done = await upload(u, 'late.txt');
    const stopped = await request(app).post(`/api/files/${done.body.data.id}/cancel?stop=1`).set(u.auth);
    expect(stopped.body.data).toEqual({ saved: true });
    expect(await names(u)).toEqual(['late.txt']);
  });

  it('does not let a plain cancel (a broken line) throw away a file that fully arrived', async () => {
    const u = await signUp();
    const slot = await allocate(u, 'kept.txt', 5);
    const google = holdGoogle();
    const line = slowUpload(u, slot, 'hello');
    line.finish();
    await google.arrived;
    await request(app).post(`/api/files/${slot.fileId}/cancel`).set(u.auth).expect(200);
    google.release();
    expect(await line.answer).toBe(201);
    expect(await names(u)).toEqual(['kept.txt']);
  });
});

describe('logins', () => {
  it('answers 401, not 404, for a user that no longer exists', async () => {
    const u = await signUp(false);
    await prisma.$executeRaw`DELETE FROM users WHERE id = ${u.id}::uuid`;
    expect((await request(app).get('/api/auth/me').set(u.auth)).status).toBe(401);
  });

  it('ends the session on the server at sign-out', async () => {
    const u = await signUp(false);
    await request(app).post('/api/auth/refresh').send({ refreshToken: u.refresh }).expect(200);
    await request(app).post('/api/auth/logout').send({ refreshToken: u.refresh }).expect(200);
    await request(app).post('/api/auth/refresh').send({ refreshToken: u.refresh }).expect(401);
  });
});

describe('the folder view', () => {
  it('shows an uploaded folder path as one usable name and keeps the path when saved back', async () => {
    const u = await signUp();
    const slot = (await request(app).post('/api/files/allocate').set(u.auth).send({ originalFilename: 'a.txt', displayFilename: 'photos/a.txt', fileSizeBytes: 3 })).body.data;
    await request(app).post('/api/files/upload').set(u.auth).field('fileId', slot.fileId).field('uploadOperationId', slot.uploadOperationId).attach('file', Buffer.from('one'), 'a.txt').expect(201);
    const xml = await listing(u);
    expect(xml).not.toContain('%2F');
    const dav = `/webdav/${encodeURIComponent('photos∕a.txt')}`;
    expect(xml).toContain(dav);
    await request(app).put(dav).set(u.auth).set('Content-Type', 'text/plain').send('two').expect(204);
    expect(await names(u)).toEqual(['photos/a.txt']);
  });

  it('does not bring an older file back under the same name after a delete', async () => {
    const u = await signUp();
    await upload(u, 'dup.txt', 'old');
    await upload(u, 'dup.txt', 'new');
    await request(app).delete('/webdav/dup.txt').set(u.auth).expect(204);
    await request(app).get('/webdav/dup.txt').set(u.auth).expect(404);
    expect(await names(u)).toEqual(['dup (2).txt']); // still there, nothing was lost
  });

  it('keeps control characters out of names, so one file cannot break the listing', async () => {
    const u = await signUp();
    const done = await upload(u, 'a.png');
    await request(app).patch(`/api/files/${done.body.data.id}`).set(u.auth).send({ displayFilename: 'b\u0001.png' }).expect(200);
    expect(await names(u)).toEqual(['b.png']);
    await prisma.$executeRaw`UPDATE files SET display_filename = ${'old\u0002row'} WHERE user_id = ${u.id}::uuid`;
    expect(await listing(u)).not.toContain('\u0002');
  });

  it('answers 400 to names it cannot store', async () => {
    const u = await signUp();
    for (const res of [
      await request(app).get('/api/files?mimeType=%00').set(u.auth),
      await request(app).get('/webdav/%00').set(u.auth),
      await request(app).put('/webdav/%00').set(u.auth).send('x'),
      await request(app).delete('/webdav/%00').set(u.auth),
      await request(app).put(`/webdav/${'n'.repeat(1200)}`).set(u.auth).send('x'),
    ]) expect(res.status).toBe(400);
  });
});

describe('the web page', () => {
  it('may show a stream from another origin, since the link token guards it', async () => {
    const u = await signUp();
    const done = await upload(u, 'p.png');
    const res = await request(app).get(`/api/files/${done.body.data.id}/stream`).set(u.auth);
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
  });

  it('gets a code, never free text, back from a failed Google connection', async () => {
    Object.assign(env, { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', googleConfigured: true });
    const cancelled = await request(app).get('/api/oauth/google/callback?error=access_denied');
    expect(new URL(cancelled.headers['location']!).searchParams.get('connect_error')).toBe('cancelled');
    const forged = await request(app).get('/api/oauth/google/callback?code=c&state=nonsense');
    expect(new URL(forged.headers['location']!).searchParams.get('connect_error')).toBe('expired');
  });
});
