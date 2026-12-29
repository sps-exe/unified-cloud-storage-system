// Sample mode end to end: real Postgres and the real engine on pretend drives. Nothing is mocked.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import { prisma } from '@ucss/database';
import { createApp } from '../app.js';
import { env } from '../lib/env.js';
import { SampleService } from '../services/sample.service.js';

const app = createApp();
const MB = 1024 * 1024;
let headers: { Authorization: string };
let userId = '';

const accounts = async () => (await request(app).get('/api/accounts').set(headers)).body.data as Array<{ id: string; googleEmail: string; usableBytes: string; managedBytes: string; reservedBytes: string; status: string }>;
const drive = async (name: string) => (await accounts()).find((a) => a.googleEmail.startsWith(name))!;
const upload = (bytes: Buffer, name: string) => request(app).post('/api/files/upload').set(headers).attach('file', bytes, name);

beforeAll(async () => {
  Object.assign(env, { SAMPLE_MODE: true });
  const res = await request(app).post('/api/sample');
  expect(res.status).toBe(201);
  expect(res.headers['set-cookie']).toBeUndefined();
  headers = { Authorization: `Bearer ${res.body.data.accessToken}` };
  userId = res.body.data.user.id;
});
afterAll(() => SampleService.purge(0));

describe('sample mode', () => {
  const photo = crypto.randomBytes(8 * MB);
  let photoId = '';

  it('starts with three pretend drives and says it is a sample', async () => {
    expect((await accounts()).map((a) => Number(a.usableBytes) / MB)).toEqual([19, 15, 9]);
    expect((await request(app).get('/api/auth/me').set(headers)).body.data.isSample).toBe(true);
  });

  it('puts each file, whole, on the drive with the most room at that moment', async () => {
    const first = await upload(photo, 'photo.png');
    expect(first.body.data.driveAccountEmail).toBe('home@pretend.drive');
    photoId = first.body.data.id;
    const second = await upload(crypto.randomBytes(5 * MB), 'video.mp4');
    expect(second.body.data.driveAccountEmail).toBe('college@pretend.drive'); // home now has 11 MB, college 15
    expect((await drive('home')).managedBytes).toBe(String(8 * MB));
  });

  it('gives back exactly the same bytes, whole or in part', async () => {
    const full = await request(app).get(`/api/files/${photoId}/download`).set(headers).buffer().parse(binary);
    expect(crypto.createHash('sha256').update(full.body).digest('hex')).toBe(crypto.createHash('sha256').update(photo).digest('hex'));
    const part = await request(app).get(`/api/files/${photoId}/stream`).set(headers).set('Range', 'bytes=10-19').buffer().parse(binary);
    expect(part.body).toEqual(photo.subarray(10, 20));
  });

  it('says why a file fits nowhere even though the free space adds up', async () => {
    const res = await request(app).post('/api/files/allocate').set(headers).send({ originalFilename: 'film.mp4', fileSizeBytes: 20 * MB });
    expect(res.status).toBe(507);
    expect(res.body.error.message).toContain('never cuts a file');
    expect((await request(app).post('/api/files/allocate').set(headers).send({ originalFilename: 'x', fileSizeBytes: 26 * MB })).status).toBe(413);
  });

  it('is the same pool when opened as a folder', async () => {
    const dav = '/webdav/' + encodeURIComponent('day 1 & 2.bin');
    const bytes = crypto.randomBytes(300_000);
    await request(app).put(dav).set(headers).send(bytes).expect(201);
    expect((await request(app).get(dav).set(headers).buffer().parse(binary)).body).toEqual(bytes);
    const listing = (await request(app).propfind('/webdav/').set(headers).set('Depth', '1').buffer().parse(binary)).body.toString();
    expect(listing).toContain('<D:displayname>day 1 &amp; 2.bin</D:displayname>');
    await request(app).delete(dav).set(headers).expect(204);
    await request(app).get(dav).set(headers).expect(404);
  });

  it('notices an unplugged drive, frees the space it held and uses another one', async () => {
    const home = await drive('home');
    await request(app).post(`/api/sample/drives/${home.id}/unplug`).set(headers).expect(200);
    const res = await upload(crypto.randomBytes(MB), 'a.bin');
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
    expect(await drive('home')).toMatchObject({ status: 'TOKEN_EXPIRED', reservedBytes: '0' });
    expect((await upload(crypto.randomBytes(MB), 'a.bin')).body.data.driveAccountEmail).toBe('college@pretend.drive');
    await request(app).post(`/api/sample/drives/${home.id}/plug`).set(headers).expect(200);
    expect((await drive('home')).status).toBe('ACTIVE');
  });

  it('repairs an upload that was started and never finished', async () => {
    await request(app).post('/api/files/allocate').set(headers).send({ originalFilename: 'lost', fileSizeBytes: MB }).expect(201);
    const held = async () => (await accounts()).reduce((sum, a) => sum + Number(a.reservedBytes), 0);
    expect(await held()).toBe(MB);
    const report = await request(app).post('/api/admin/reconcile').set(headers).send({ pendingThresholdMinutes: 0, uploadingThresholdMinutes: 0 });
    expect(report.body.data).toMatchObject({ stuckUploadsRecovered: [{ displayFilename: 'lost' }], quotasSyncedCount: 3 });
    expect(await held()).toBe(0);
    expect((await drive('home')).managedBytes).toBe(String(8 * MB));
  });

  it('frees the space on delete and lets drives be added up to six', async () => {
    const before = Number((await drive('home')).usableBytes);
    await request(app).delete(`/api/files/${photoId}`).set(headers).expect(200);
    expect(Number((await drive('home')).usableBytes)).toBe(before + 8 * MB);
    for (let i = 0; i < 3; i++) await request(app).post('/api/sample/drives').set(headers).expect(201);
    await request(app).post('/api/sample/drives').set(headers).expect(409);
  });

  it('stays apart from real accounts', async () => {
    expect((await request(app).get('/api/oauth/google/connect').set(headers)).status).toBe(403);
    expect((await request(app).post('/api/auth/register').send({ email: 'x@sample.ucss.invalid', password: 'Password123!@#' })).status).toBeGreaterThanOrEqual(400);
    const real = await request(app).post('/api/auth/register').send({ email: `real_${Date.now()}@ucss.dev`, password: 'Password123!@#' });
    const auth = { Authorization: `Bearer ${real.body.data.accessToken}` };
    expect((await request(app).post('/api/sample/drives').set(auth)).status).toBe(403);
    expect((await request(app).delete('/api/sample').set(auth)).status).toBe(403);
    await prisma.$executeRaw`DELETE FROM users WHERE id = ${real.body.data.user.id}::uuid`;
  });

  it('leaves nothing behind, and is off unless the server turns it on', async () => {
    await request(app).delete('/api/sample').set(headers).expect(200);
    const [left] = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT (SELECT COUNT(*) FROM users WHERE id = ${userId}::uuid)::int + (SELECT COUNT(*) FROM files WHERE user_id = ${userId}::uuid)::int AS n`;
    expect(left!.n).toBe(0);
    Object.assign(env, { SAMPLE_MODE: false });
    expect((await request(app).post('/api/sample')).status).toBe(403);
  });
});

function binary(res: any, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}
