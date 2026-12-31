// Share links and "delete only when the drive deleted", against a real Postgres and a fake Drive.
import { describe, it, expect, afterAll, vi } from 'vitest';
import request from 'supertest';
import { Readable } from 'node:stream';
import { prisma } from '@ucss/database';
import { createApp } from '../app.js';
import { GoogleDriveService } from '../services/google-drive.service.js';
import { encryptToken } from '../lib/crypto.js';

const app = createApp();
const email = `share_${Date.now()}@ucss.dev`;
afterAll(async () => { vi.restoreAllMocks(); await prisma.$disconnect(); });

describe('share links and delete', () => {
  it('shares, stops sharing, and keeps a file its drive did not delete', async () => {
    const reg = await request(app).post('/api/auth/register').send({ email, password: 'Password123!@#' }).expect(201);
    const auth = { Authorization: `Bearer ${reg.body.data.accessToken}` };
    const me = (await request(app).get('/api/auth/me').set(auth).expect(200)).body.data;
    const account = await prisma.driveAccount.create({ data: { userId: me.id, googleEmail: 'd@gmail.com', googleAccountId: email, encryptedRefreshToken: encryptToken('t') } });
    const file = await prisma.file.create({ data: { userId: me.id, driveAccountId: account.id, driveFileId: `s-${Date.now()}`, originalFilename: 'a.txt', displayFilename: 'a.txt', sizeBytes: 5n, uploadStatus: 'COMPLETED' } });
    vi.spyOn(GoogleDriveService, 'downloadFileStream').mockImplementation(async () => Readable.from(Buffer.from('hello')));

    const { token } = (await request(app).post(`/api/files/${file.id}/share`).set(auth).expect(200)).body.data;
    // Whoever holds the link can read what is inside it, so the owner's address must not be.
    expect(Buffer.from(token.split('.')[1]!, 'base64url').toString()).not.toContain('@');
    const got = await request(app).get(`/api/files/shared/${token}?inline=true`).expect(200);
    expect(got.headers['content-disposition']).toMatch(/^attachment/);
    await request(app).get(`/api/files/${file.id}/download?token=${token}`).expect(401); // a share link is not a file token
    await request(app).get(`/api/files`).set({ Authorization: `Bearer ${token}` }).expect(401);
    await request(app).delete(`/api/files/${file.id}/share`).set(auth).expect(200);
    await request(app).get(`/api/files/shared/${token}`).expect(410);
    const again = (await request(app).post(`/api/files/${file.id}/share`).set(auth).expect(200)).body.data;
    await request(app).get(`/api/files/shared/${again.token}`).expect(200);

    const del = vi.spyOn(GoogleDriveService, 'deleteFile').mockResolvedValue(false);
    await request(app).delete(`/api/files/${file.id}`).set(auth).expect(502);
    expect((await prisma.file.findUnique({ where: { id: file.id } }))!.isDeleted).toBe(false);
    await request(app).delete(`/api/files/${file.id}?force=1`).set(auth).expect(200);
    expect(del).toHaveBeenCalledTimes(2);
    await request(app).get(`/api/files/shared/${again.token}`).expect(404);
  });
});
