// Listing and binning files already in a drive, against a real Postgres and a fake Drive.
import { describe, it, expect, afterAll, vi } from 'vitest';
import request from 'supertest';
import { prisma } from '@ucss/database';
import { createApp } from '../app.js';
import { GoogleDriveService } from '../services/google-drive.service.js';
import { encryptToken } from '../lib/crypto.js';

const app = createApp();
const stamp = Date.now();
afterAll(async () => { vi.restoreAllMocks(); await prisma.$disconnect(); });

const signUp = async (name: string) => {
  const reg = await request(app).post('/api/auth/register').send({ email: `${name}_${stamp}@ucss.dev`, password: 'Password123!@#' }).expect(201);
  const auth = { Authorization: `Bearer ${reg.body.data.accessToken}` };
  return { auth, id: (await request(app).get('/api/auth/me').set(auth).expect(200)).body.data.id as string };
};

describe('files already in a drive', () => {
  it('lists only unmanaged files and bins only your own', async () => {
    const me = await signUp('browse');
    const other = await signUp('nosy');
    const account = await prisma.driveAccount.create({ data: { userId: me.id, googleEmail: 'd@gmail.com', googleAccountId: `b-${stamp}`, encryptedRefreshToken: encryptToken('t') } });
    await prisma.file.create({ data: { userId: me.id, driveAccountId: account.id, driveFileId: `mine-${stamp}`, originalFilename: 'u.txt', displayFilename: 'u.txt', sizeBytes: 5n, uploadStatus: 'COMPLETED' } });
    const update = vi.fn(async () => ({ data: {} }));
    const list = vi.fn(async () => ({ data: { files: [{ id: `mine-${stamp}`, name: 'u.txt' }, { id: 'old', name: 'holiday.mp4', quotaBytesUsed: '900' }] } }));
    vi.spyOn(GoogleDriveService, 'getAuthenticatedClient').mockReturnValue({ files: { list, update } } as never);

    const res = await request(app).get("/api/accounts/files?q=it's").set(me.auth).expect(200);
    expect(res.body.data.files.map((f: { id: string }) => f.id)).toEqual(['old']);
    expect((list.mock.calls[0] as unknown as [{ q: string }])[0].q).toContain("name contains 'it\\'s'");

    await request(app).post(`/api/accounts/${account.id}/trash`).set(other.auth).send({ fileId: 'old' }).expect(404);
    await request(app).post(`/api/accounts/${account.id}/trash`).set(me.auth).send({ fileId: `mine-${stamp}` }).expect(409);
    expect(update).not.toHaveBeenCalled();
    await request(app).post(`/api/accounts/${account.id}/trash`).set(me.auth).send({ fileId: 'old' }).expect(200);
    expect(update).toHaveBeenCalledWith({ fileId: 'old', requestBody: { trashed: true } });
  });
});
