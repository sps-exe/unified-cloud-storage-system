// Requests that arrive together, or at the wrong moment. Pretend drives, real Postgres.
import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import { prisma } from '@ucss/database';
import { createApp } from '../app.js';
import { env } from '../lib/env.js';
import { atOnce } from '../middleware/at-once.js';

const app = createApp();
afterAll(async () => { await prisma.$disconnect(); });

async function visitor() {
  Object.assign(env, { SAMPLE_MODE: true });
  const { accessToken } = (await request(app).post('/api/sample').expect(201)).body.data;
  return { Authorization: `Bearer ${accessToken}` };
}

describe('requests that collide', () => {
  it('turns a crowd away once the slots are full, and frees them again', () => {
    const limit = atOnce(2, 1);
    const call = (user: string) => {
      const closers: Array<() => void> = [];
      let refused = false;
      limit({ user: { id: user } } as never, { setHeader() {}, once: (_: string, fn: () => void) => closers.push(fn) } as never, (err?: unknown) => { refused = Boolean(err); });
      return { refused, close: () => closers.forEach((fn) => fn()) };
    };
    const a = call('a');
    expect([a.refused, call('a').refused, call('b').refused, call('c').refused]).toEqual([false, true, false, true]);
    a.close();
    expect(call('a').refused).toBe(false);
  });

  it('never loses a file to two renames, a trailing space, or a crowd of new drives', async () => {
    const auth = await visitor();
    const names = async () => (await request(app).get('/api/files').set(auth).expect(200)).body.data.map((f: { displayFilename: string }) => f.displayFilename).sort();
    const put = (n: string) => request(app).put(`/webdav/${n}`).set(auth).send(n);
    const move = (from: string, to: string) => request(app).move(`/webdav/${from}`).set(auth).set('Destination', `/webdav/${to}`);
    await put('a.txt').expect(201);
    await put('b.txt').expect(201);
    await Promise.all([move('a.txt', 'b.txt'), move('b.txt', 'a.txt')]);
    expect(await names()).toHaveLength(1);
    const [left] = await names();
    await move(left, `${left}%20`).expect(201);
    expect(await names()).toEqual([left]);

    await Promise.all(Array.from({ length: 8 }, () => request(app).post('/api/sample/drives').set(auth)));
    expect((await request(app).get('/api/accounts').set(auth)).body.data).toHaveLength(6);
    await request(app).get('/api/files?page=100000000000').set(auth).expect(400);
    await request(app).delete('/api/sample').set(auth).expect(200);
  });
});
