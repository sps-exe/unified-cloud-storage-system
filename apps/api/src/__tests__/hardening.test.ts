// =============================================================================
// Bugs found while using UCSS as a stranger would. Each one failed before its fix.
// Real Postgres, fake Google Drive.
// =============================================================================

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { prisma } from '@ucss/database';
import { createApp } from '../app.js';
import { env } from '../lib/env.js';
import { AppError } from '../lib/errors.js';
import { uploadTmpDir } from '../lib/tmp.js';
import { encryptToken } from '../lib/crypto.js';
import { AccountsService } from '../services/accounts.service.js';
import { AllocationService } from '../services/allocation.service.js';
import { GoogleDriveService } from '../services/google-drive.service.js';

const app = createApp();
const GB = 1024 ** 3;
const drive = new Map<string, Buffer>();
const users: Array<{ id: string; token: string }> = [];

async function signUp() {
  const res = await request(app).post('/api/auth/register').send({ email: `h_${crypto.randomUUID()}@ucss.dev`, password: 'Password123!@#' });
  const user = { id: res.body.data.user.id as string, token: res.body.data.accessToken as string };
  users.push(user);
  return user;
}

async function addDrive(userId: string, limit: number, used = 0) {
  const [row] = await prisma.$queryRaw<Array<{ id: string }>>`
    INSERT INTO drive_accounts (id, user_id, google_email, google_account_id, encrypted_refresh_token, status, quota_limit_bytes, quota_used_bytes, updated_at)
    VALUES (gen_random_uuid(), ${userId}::uuid, 'd@gmail.com', ${crypto.randomUUID()}, ${encryptToken('fake')}, 'ACTIVE'::"AccountStatus", ${BigInt(limit)}, ${BigInt(used)}, NOW())
    RETURNING id`;
  return row!.id;
}

const quota = async (id: string) =>
  (await prisma.$queryRaw<Array<{ used: string; reserved: string }>>`
    SELECT quota_used_bytes::text AS used, reserved_bytes::text AS reserved FROM drive_accounts WHERE id = ${id}::uuid`)[0]!;

const as = (u: { token: string }) => ({ Authorization: `Bearer ${u.token}` });
const upload = (u: { token: string }, body: string, name: string, type = 'text/plain') =>
  request(app).post('/api/files/upload').set(as(u)).attach('file', Buffer.from(body), { filename: name, contentType: type });

beforeAll(() => {
  vi.spyOn(GoogleDriveService, 'uploadFile').mockImplementation(async ({ body }) => {
    const chunks: Buffer[] = [];
    for await (const c of (typeof body === 'function' ? body() : body) as AsyncIterable<Buffer>) chunks.push(c);
    const id = crypto.randomUUID();
    drive.set(id, Buffer.concat(chunks));
    return { driveFileId: id };
  });
  vi.spyOn(GoogleDriveService, 'downloadFileStream').mockImplementation(async ({ driveFileId }) => Readable.from(drive.get(driveFileId)!));
  vi.spyOn(GoogleDriveService, 'deleteFile').mockResolvedValue(true);
});

afterAll(async () => {
  for (const { id } of users) {
    await prisma.$executeRaw`DELETE FROM files WHERE user_id = ${id}::uuid`;
    await prisma.$executeRaw`DELETE FROM users WHERE id = ${id}::uuid`;
  }
  vi.restoreAllMocks();
});

describe('connecting Google', () => {
  it('only finishes in the browser that started it', async () => {
    const attacker = await signUp();
    Object.assign(env, { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', googleConfigured: true });
    const connect = vi.spyOn(AccountsService, 'connectAccount').mockResolvedValue({ googleEmail: 'v@gmail.com' } as never);

    const start = await request(app).get('/api/oauth/google/connect').set(as(attacker));
    const state = new URL(start.body.data.url).searchParams.get('state')!;
    const cookie = start.headers['set-cookie']![0]!;
    expect(cookie).toMatch(/HttpOnly/i);
    const callback = `/api/oauth/google/callback?code=c&state=${encodeURIComponent(state)}`;

    // A victim who opens the attacker's link would have added their own Drive to the attacker's pool.
    const victim = await request(app).get(callback);
    expect(victim.headers['location']).toContain('connect_error=');
    const other = await request(app).get('/api/oauth/google/connect').set(as(attacker));
    expect((await request(app).get(callback).set('Cookie', other.headers['set-cookie']![0]!.split(';')[0]!)).headers['location']).toContain('connect_error=');
    expect(connect).not.toHaveBeenCalled();

    const owner = await request(app).get(callback).set('Cookie', cookie.split(';')[0]!);
    expect(owner.headers['location']).toContain('connected=true');
    expect(connect).toHaveBeenCalledOnce();
    connect.mockRestore();
  });
});

describe('choosing a drive', () => {
  it('sees earlier uploads even when many start at the same moment', async () => {
    const u = await signUp();
    await addDrive(u.id, 15 * GB, 5 * GB);
    await addDrive(u.id, 15 * GB, 6 * GB);
    const picks = await Promise.all(
      [1, 2].map((n) => AllocationService.allocateStorage({ userId: u.id, originalFilename: `${n}`, fileSizeBytes: BigInt(7 * GB) })),
    );
    expect(new Set(picks.map((p) => p.driveAccountId)).size).toBe(2);
  });

  it('does not count a disconnected drive as free space', async () => {
    const u = await signUp();
    const id = await addDrive(u.id, 15 * GB);
    await request(app).delete(`/api/accounts/${id}`).set(as(u));
    const me = await request(app).get('/api/auth/me').set(as(u));
    expect(me.body.data.storage).toMatchObject({ totalAvailableBytes: '0', totalQuotaBytes: '0', totalAccountsCount: 1 });
  });
});

describe('odd input gets a clear answer, not a crash', () => {
  it('refuses broken JSON, impossible sizes and names Postgres cannot store', async () => {
    const u = await signUp();
    await addDrive(u.id, 15 * GB);
    const post = (body: string) => request(app).post('/api/files/allocate').set(as(u)).set('Content-Type', 'application/json').send(body);
    expect((await post('{"broken')).status).toBe(400);
    expect((await post(JSON.stringify({ originalFilename: 'a', fileSizeBytes: '9'.repeat(40) }))).status).toBe(413);
    expect((await post(JSON.stringify({ originalFilename: 'a\0b', fileSizeBytes: 1 }))).status).toBe(400);
    expect((await request(app).get('/api/files?search=%00').set(as(u))).status).toBe(400);
    expect((await request(app).get('/webdav/%E0%A4%A').set(as(u))).status).toBe(400);
    expect((await request(app).head('/webdav/').set(as(u))).status).toBe(200);
  });

  it('accepts a long folder path as the name', async () => {
    const u = await signUp();
    await addDrive(u.id, 15 * GB);
    const displayFilename = `${'a-long-folder-name/'.repeat(20)}x.txt`;
    const res = await request(app).post('/api/files/allocate').set(as(u)).send({ originalFilename: 'x.txt', displayFilename, fileSizeBytes: 1 });
    expect(res.status).toBe(201);
  });

  it('searches for % and _ literally and sorts names without caring about case', async () => {
    const u = await signUp();
    await addDrive(u.id, 15 * GB);
    for (const n of ['Zoo.txt', 'apple_1.txt', '100% done.txt']) expect((await upload(u, 'x', n)).status).toBe(201);
    const find = async (q: string) => (await request(app).get(`/api/files?${q}`).set(as(u))).body.data.map((f: { displayFilename: string }) => f.displayFilename);
    expect(await find('search=_')).toEqual(['apple_1.txt']);
    expect(await find('search=%25')).toEqual(['100% done.txt']);
    expect(await find('sortBy=name&sortOrder=asc')).toEqual(['100% done.txt', 'apple_1.txt', 'Zoo.txt']);
  });
});

describe('when things go wrong', () => {
  it('gives the space back once when a file is deleted twice at the same time', async () => {
    const u = await signUp();
    const d = await addDrive(u.id, 15 * GB, 1000);
    const id = (await upload(u, 'x'.repeat(100), 'a.txt')).body.data.id;
    await Promise.all([1, 2, 3].map(() => request(app).delete(`/api/files/${id}`).set(as(u))));
    expect((await quota(d)).used).toBe('1000');
  });

  it('frees the reserved space at once when an upload is cut off, and keeps no temp file', async () => {
    const u = await signUp();
    const d = await addDrive(u.id, 15 * GB);
    const { fileId, uploadOperationId } = (await request(app).post('/api/files/allocate').set(as(u)).send({ originalFilename: 'big', fileSizeBytes: 5000 })).body.data;
    expect((await quota(d)).reserved).toBe('5000');
    const before = new Set(fs.readdirSync(uploadTmpDir())); // other test files spool here too
    const server = app.listen(0);
    const req = http.request({
      port: (server.address() as AddressInfo).port, method: 'POST', path: '/api/files/upload',
      headers: { ...as(u), 'Content-Type': 'multipart/form-data; boundary=b', 'Content-Length': 9000 },
    });
    req.on('error', () => undefined);
    const field = (n: string, v: string) => `--b\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`;
    req.write(`${field('fileId', fileId)}${field('uploadOperationId', uploadOperationId)}--b\r\nContent-Disposition: form-data; name="file"; filename="big"\r\n\r\nhalf of it`);
    await new Promise((r) => setTimeout(r, 200));
    req.destroy();
    await vi.waitFor(async () => expect((await quota(d)).reserved).toBe('0'), { timeout: 3000 });
    await vi.waitFor(() => expect(fs.readdirSync(uploadTmpDir()).filter((f) => !before.has(f))).toEqual([]), { timeout: 3000 });
    server.close();
  });

  it('lets only the owner cancel a reservation, and never a finished file', async () => {
    const [a, b] = [await signUp(), await signUp()];
    const d = await addDrive(a.id, 15 * GB);
    const held = (await request(app).post('/api/files/allocate').set(as(a)).send({ originalFilename: 'r', fileSizeBytes: 500 })).body.data.fileId;
    await request(app).post(`/api/files/${held}/cancel`).set(as(b));
    expect((await quota(d)).reserved).toBe('500');
    await request(app).post(`/api/files/${held}/cancel`).set(as(a)).expect(200);
    expect((await quota(d)).reserved).toBe('0');
    const done = (await upload(a, 'xyz', 'done.txt')).body.data.id;
    await request(app).post(`/api/files/${done}/cancel`).set(as(a)).expect(200);
    expect((await request(app).get(`/api/files/${done}`).set(as(a))).body.data.uploadStatus).toBe('COMPLETED');
  });

  it('does not sign people out (401) because Google refused a drive', async () => {
    const u = await signUp();
    const d = await addDrive(u.id, 15 * GB);
    vi.spyOn(GoogleDriveService, 'getAuthenticatedClient').mockImplementationOnce(() => { throw new Error('invalid_grant'); });
    const res = await request(app).post(`/api/accounts/${d}/sync`).set(as(u));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('asks Google for the real numbers when a drive turns out to be full', async () => {
    const u = await signUp();
    const d = await addDrive(u.id, 15 * GB);
    vi.mocked(GoogleDriveService.uploadFile).mockRejectedValueOnce(new AppError(502, 'EXTERNAL_SERVICE_ERROR', "The user's Drive storage quota has been exceeded."));
    const sync = vi.spyOn(GoogleDriveService, 'fetchStorageQuota').mockResolvedValueOnce({ quotaLimitBytes: BigInt(15 * GB), quotaUsedBytes: BigInt(15 * GB), usageInDrive: 0n, usageInTrash: 0n });
    expect((await upload(u, 'x', 'a.txt')).status).toBe(502);
    expect(sync).toHaveBeenCalledOnce();
    expect((await quota(d)).used).toBe(String(15 * GB));
  });
});

describe('between two users', () => {
  it('runs nothing from an uploaded web page that is opened by its link', async () => {
    const u = await signUp();
    await addDrive(u.id, 15 * GB);
    const { id } = (await upload(u, '<script>alert(1)</script>', 'page.html', 'text/html')).body.data;
    const { token } = (await request(app).post(`/api/files/${id}/link`).set(as(u))).body.data;
    expect((await request(app).get(`/api/files/${id}/stream?token=${token}`)).headers['content-security-policy']).toMatch(/^sandbox/);
    expect((await request(app).get('/webdav/page.html').set(as(u))).headers['content-security-policy']).toMatch(/^sandbox/);
  });

  it('takes no bytes from someone with nowhere to put them', async () => {
    const u = await signUp();
    expect((await upload(u, 'x', 'a.txt')).body.error.code).toBe('NO_DRIVE_ACCOUNT');
    expect((await request(app).put('/webdav/a.txt').set(as(u)).send('x')).status).toBe(409);
  });

  it('refuses a form stuffed with fields before it can fill the memory', async () => {
    const u = await signUp();
    await addDrive(u.id, 15 * GB);
    let form = request(app).post('/api/files/upload').set(as(u));
    for (let i = 0; i < 20; i++) form = form.field(`f${i}`, 'x');
    expect((await form.attach('file', Buffer.from('a'), 'a.txt')).body.error.code).toBe('MULTIPART_ERROR');
  });

  it('keeps files, drives and reservations private', async () => {
    const [a, b] = [await signUp(), await signUp()];
    const d = await addDrive(a.id, 15 * GB);
    await addDrive(b.id, 15 * GB); // or b is turned away for having nowhere to upload, before ownership is even looked at
    const id = (await upload(a, 'secret', 'a.txt')).body.data.id;
    const { fileId, uploadOperationId } = (await request(app).post('/api/files/allocate').set(as(a)).send({ originalFilename: 'r', fileSizeBytes: 6 })).body.data;
    const denied = [
      request(app).get(`/api/files/${id}`), request(app).get(`/api/files/${id}/stream`), request(app).get(`/api/files/${id}/download`),
      request(app).post(`/api/files/${id}/link`), request(app).patch(`/api/files/${id}`).send({ displayFilename: 'x' }), request(app).delete(`/api/files/${id}`),
      request(app).post(`/api/accounts/${d}/sync`), request(app).delete(`/api/accounts/${d}`), request(app).get('/webdav/a.txt'),
      request(app).post('/api/files/upload').field('fileId', fileId).field('uploadOperationId', uploadOperationId).attach('file', Buffer.from('secret'), 'r'),
    ];
    for (const r of denied) expect((await r.set(as(b))).status).toBe(404);
    expect((await request(app).post('/api/files/allocate').set(as(b)).send({ originalFilename: 'r', fileSizeBytes: 6, driveAccountId: d })).status).toBe(507);
    expect((await request(app).get('/api/files').set(as(b))).body.data).toEqual([]);
    expect((await request(app).get(`/api/files?driveAccountId=${d}`).set(as(b))).body.data).toEqual([]);
  });
});
