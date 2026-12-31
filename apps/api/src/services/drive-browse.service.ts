// Files people already had in their drives: list them, point out duplicates, and move chosen ones to Trash.
import { prisma } from '@ucss/database';
import { AppError, NotFoundError } from '../lib/errors.js';
import { AccountsService } from './accounts.service.js';
import { GoogleDriveService, isTokenRevokedError } from './google-drive.service.js';

interface Found { id: string; accountId: string; email: string; name: string; bytes: number; modified: string | null; link: string | null; copy: string | null; extra: boolean }

export class DriveBrowseService {
  private static drives(userId: string) {
    return prisma.driveAccount.findMany({ where: { userId, status: 'ACTIVE' }, orderBy: { connectedAt: 'asc' } });
  }

  static async list(userId: string) {
    const accounts = await this.drives(userId);
    // Files UCSS uploaded are managed in the main list; binning them here would leave its records wrong.
    // Matched by Google account, not UCSS login: a second login on the same Gmail must not bin the first one's uploads.
    const managed = new Set(
      (await prisma.file.findMany({ where: { driveAccount: { googleAccountId: { in: accounts.map((a) => a.googleAccountId) } }, isDeleted: false, driveFileId: { not: null } }, select: { driveFileId: true } })).map((f) => f.driveFileId),
    );
    const read = await Promise.all(accounts.filter((a) => a.fullAccess).map(async (a) => {
      try {
        const files: Found[] = (await GoogleDriveService.listOwnFiles(a.encryptedRefreshToken))
          .filter((f) => !managed.has(f.id!))
          .map((f) => ({
            id: f.id!, accountId: a.id, email: a.googleEmail, name: f.name ?? 'Untitled', bytes: Number(f.quotaBytesUsed ?? 0),
            modified: f.modifiedTime ?? null, link: f.webViewLink ?? null,
            // Same fingerprint means same contents. Google Docs have none, so they are never called copies.
            copy: f.md5Checksum && Number(f.quotaBytesUsed) > 0 ? f.md5Checksum : null, extra: false,
          }));
        return { files, problem: null };
      } catch (error) {
        if (isTokenRevokedError(error)) await AccountsService.markTokenExpired(userId, a.id);
        return { files: [] as Found[], problem: `${a.googleEmail}: ${error instanceof Error ? error.message : 'could not be read'}` };
      }
    }));
    const files = read.flatMap((r) => r.files).sort((x, y) => y.bytes - x.bytes);
    const groups = new Map<string, Found[]>();
    for (const f of files) if (f.copy) groups.set(f.copy, [...(groups.get(f.copy) ?? []), f]);
    for (const group of groups.values()) {
      // The oldest one is the original to keep; the rest are spare copies.
      group.sort((x, y) => (x.modified ?? '').localeCompare(y.modified ?? ''));
      if (group.length === 1) group[0]!.copy = null;
      for (const f of group.slice(1)) f.extra = true;
    }
    return {
      locked: accounts.filter((a) => !a.fullAccess).map((a) => a.googleEmail),
      problems: read.flatMap((r) => (r.problem ? [r.problem] : [])),
      files,
    };
  }

  static async trash(userId: string, accountId: string, fileId: string): Promise<void> {
    const account = (await this.drives(userId)).find((a) => a.id === accountId);
    if (!account) throw new NotFoundError('Drive account');
    if (!fileId) throw new NotFoundError('File');
    if (!account.fullAccess) throw new AppError(409, 'ACCESS_NEEDED', 'Press “Show my old files” for this drive first.');
    const managed = await prisma.file.findFirst({ where: { driveAccount: { googleAccountId: account.googleAccountId }, driveFileId: fileId, isDeleted: false } });
    if (managed) throw new AppError(409, 'MANAGED_FILE', 'UCSS uploaded this file. Delete it from your main file list.');
    try {
      await GoogleDriveService.trashFile(account.encryptedRefreshToken, fileId);
    } catch (error) {
      if (isTokenRevokedError(error)) await AccountsService.markTokenExpired(userId, accountId);
      throw error;
    }
  }
}
