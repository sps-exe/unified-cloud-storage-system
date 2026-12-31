// Old files: what Google is asked for, duplicates, binning, disconnect and the sample, against a real Postgres and a fake Drive.
import { describe, it, expect, afterAll, vi } from 'vitest';
import request from 'supertest';
import { prisma } from '@ucss/database';
import { createApp } from '../app.js';
import { GoogleDriveService } from '../services/google-drive.service.js';
import { encryptToken } from '../lib/crypto.js';
import { env } from '../lib/env.js';

const app = createApp();
const stamp = Date.now();
afterAll(async () => { vi.restoreAllMocks(); await prisma.$disconnect(); });

const signUp = async (name: string) => {
  const reg = await request(app).post('/api/auth/register').send({ email: `${name}_${stamp}@ucss.dev`, password: 'Password123!@#' }).expect(201);
  const auth = { Authorization: `Bearer ${reg.body.data.accessToken}` };
  return { auth, id: (await request(app).get('/api/auth/me').set(auth).expect(200)).body.data.id as string };
};

describe('old files in a drive', () => {
  it('never asks Google for the whole Drive, and opens its file window only to pick old files', () => {
    Object.assign(env, { googleConfigured: true, GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID || 'id', GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET || 'secret' });
    const ask = (pick: boolean) => new URL(GoogleDriveService.getAuthorizationUrl('u', 'n', { pick, email: 'a@gmail.com' })).searchParams;
    for (const pick of [false, true]) expect(ask(pick).get('scope')!.split(' ')).not.toContain('https://www.googleapis.com/auth/drive');
    expect(ask(true).get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
    expect([ask(true).get('trigger_onepick'), ask(true).get('allow_multiple')]).toEqual(['true', 'true']);
    expect(ask(false).has('trigger_onepick')).toBe(false);
  });

  it('lists only unlocked drives, marks spare copies, bins only your own, and forgets the key on disconnect', async () => {
    const me = await signUp('browse');
    const other = await signUp('nosy');
    const data = { userId: me.id, encryptedRefreshToken: encryptToken('t') };
    const account = await prisma.driveAccount.create({ data: { ...data, googleEmail: 'd@gmail.com', googleAccountId: `b-${stamp}`, fullAccess: true } });
    await prisma.driveAccount.create({ data: { ...data, googleEmail: 'locked@gmail.com', googleAccountId: `c-${stamp}` } });
    await prisma.file.create({ data: { userId: me.id, driveAccountId: account.id, driveFileId: `mine-${stamp}`, originalFilename: 'u.txt', displayFilename: 'u.txt', sizeBytes: 5n, uploadStatus: 'COMPLETED' } });
    const update = vi.fn(async () => ({ data: {} }));
    const list = vi.fn(async ({ pageToken }: { pageToken?: string }) => ({ data: pageToken
      ? { files: [{ id: 'new', name: 'copy.mp4', quotaBytesUsed: '900', md5Checksum: 'm', modifiedTime: '2026-02-01' }] }
      : { nextPageToken: 'two', files: [{ id: `mine-${stamp}`, name: 'u.txt' }, { id: 'old', name: 'holiday.mp4', quotaBytesUsed: '900', md5Checksum: 'm', modifiedTime: '2026-01-01' }, { id: 'doc', name: 'A Google Doc' }] } }));
    vi.spyOn(GoogleDriveService, 'getAuthenticatedClient').mockReturnValue({ files: { list, update } } as never);

    const { data: got } = (await request(app).get('/api/accounts/files').set(me.auth).expect(200)).body;
    expect(list).toHaveBeenCalledTimes(4); // both pages of both drives: a locked one still shows UCSS uploads
    expect(got.locked).toEqual(['locked@gmail.com']);
    expect(got.files.filter((f: { accountId: string }) => f.accountId === account.id).map((f: { id: string }) => f.id).sort()).toEqual(['doc', `mine-${stamp}`, 'new', 'old'].sort());

    await request(app).post(`/api/accounts/${account.id}/trash`).set(other.auth).send({ fileId: 'old' }).expect(404);
    expect(update).not.toHaveBeenCalled();
    // Binning a UCSS upload takes it off the main list too.
    await request(app).post(`/api/accounts/${account.id}/trash`).set(me.auth).send({ fileId: `mine-${stamp}` }).expect(200);
    expect((await prisma.file.findFirst({ where: { driveFileId: `mine-${stamp}` } }))!.isDeleted).toBe(true);
    await prisma.file.updateMany({ where: { driveFileId: `mine-${stamp}` }, data: { isDeleted: false } });
    await request(app).post(`/api/accounts/${account.id}/trash`).set(me.auth).send({ fileId: 'new' }).expect(200);
    expect(update).toHaveBeenCalledWith({ fileId: 'new', requestBody: { trashed: true } });

    // The same Gmail on a second UCSS login must not be able to bin the first one's uploads.
    const theirs = await prisma.driveAccount.create({ data: { userId: other.id, encryptedRefreshToken: encryptToken('t'), googleEmail: 'd@gmail.com', googleAccountId: `b-${stamp}`, fullAccess: true } });
    const seen = (await request(app).get('/api/accounts/files').set(other.auth).expect(200)).body.data.files;
    expect(seen.map((f: { id: string }) => f.id)).not.toContain(`mine-${stamp}`);
    await request(app).post(`/api/accounts/${theirs.id}/trash`).set(other.auth).send({ fileId: `mine-${stamp}` }).expect(409);
    await prisma.driveAccount.delete({ where: { id: theirs.id } });

    // A key Google no longer accepts marks the drive, so "Connect again" shows up.
    list.mockRejectedValueOnce(new Error('invalid_grant'));
    await request(app).get('/api/accounts/files').set(me.auth).expect(200);
    expect((await prisma.driveAccount.findUnique({ where: { id: account.id } }))!.status).toBe('TOKEN_EXPIRED');
    await prisma.driveAccount.update({ where: { id: account.id }, data: { status: 'ACTIVE' } });

    const revoke = vi.spyOn(GoogleDriveService, 'revokeAccess').mockResolvedValue();
    await request(app).delete(`/api/accounts/${account.id}`).set(me.auth).expect(200);
    expect(revoke).toHaveBeenCalledOnce();
    const after = await prisma.driveAccount.findUnique({ where: { id: account.id } });
    expect([after!.encryptedRefreshToken, after!.fullAccess]).toEqual(['', false]);
    vi.restoreAllMocks();
    expect(() => GoogleDriveService.getAuthenticatedClient('')).toThrow(/disconnected/);
  });

  it('shows a picked file that someone else shared, but never calls it a spare copy', async () => {
    const me = await signUp('picker');
    await prisma.driveAccount.create({ data: { userId: me.id, encryptedRefreshToken: encryptToken('t'), googleEmail: 'p@gmail.com', googleAccountId: `p-${stamp}` } });
    const file = { quotaBytesUsed: '900', md5Checksum: 'same', modifiedTime: '2026-01-01' };
    const list = vi.fn(async (_query: { q: string }) => ({ data: { files: [{ id: 'mine', name: 'a', ownedByMe: true, ...file }, { id: 'shared', name: 'b', ownedByMe: false, ...file }] } }));
    vi.spyOn(GoogleDriveService, 'getAuthenticatedClient').mockReturnValue({ files: { list } } as never);
    const { files } = (await request(app).get('/api/accounts/files').set(me.auth).expect(200)).body.data;
    expect(list.mock.calls[0]![0].q).not.toContain('in owners');
    expect(files.map((f: { id: string; theirs: boolean; copy: string | null; extra: boolean }) => [f.id, f.theirs, Boolean(f.copy), f.extra]).sort()).toEqual([['mine', false, false, false], ['shared', true, false, false]]);
    vi.restoreAllMocks();
  });

  it('gives the sample old files with duplicates it can bin', async () => {
    Object.assign(env, { SAMPLE_MODE: true });
    const { accessToken } = (await request(app).post('/api/sample').expect(201)).body.data;
    const auth = { Authorization: `Bearer ${accessToken}` };
    const read = async () => (await request(app).get('/api/accounts/files').set(auth).expect(200)).body.data;
    const before = await read();
    expect(before.locked).toEqual([]);
    const spare = before.files.filter((f: { extra: boolean }) => f.extra);
    expect(spare).toHaveLength(3); // two more beach trips and one photo
    for (const f of spare) await request(app).post(`/api/accounts/${f.accountId}/trash`).set(auth).send({ fileId: f.id }).expect(200);
    const after = await read();
    expect(after.files).toHaveLength(before.files.length - 3);
    expect(after.files.some((f: { copy: string | null }) => f.copy)).toBe(false);
    // The same file added twice through UCSS shows up as a spare copy too.
    for (const n of [1, 2]) await request(app).post('/api/files/upload').set(auth).attach('file', Buffer.from('same bytes twice'), `cert${n}.txt`).expect(201);
    const twice = (await read()).files.filter((f: { added: boolean }) => f.added);
    expect(twice.map((f: { extra: boolean }) => f.extra).sort()).toEqual([false, true]);
    await request(app).delete('/api/sample').set(auth).expect(200);
  });
});
