// What is in the drives, whether UCSS put it there or not: list it, point out duplicates, move chosen ones to Trash.
import { prisma } from '@ucss/database';
import { AppError, NotFoundError } from '../lib/errors.js';
import { AccountsService } from './accounts.service.js';
import { GoogleDriveService, isTokenRevokedError } from './google-drive.service.js';

interface Found { id: string; accountId: string; email: string; name: string; bytes: number; modified: string | null; link: string | null; copy: string | null; extra: boolean; added: boolean; theirs: boolean }

export class DriveBrowseService {
  private static drives(userId: string) {
    return prisma.driveAccount.findMany({ where: { userId, status: 'ACTIVE' }, orderBy: { connectedAt: 'asc' } });
  }

  /** UCSS records for files in these Google accounts, from every login that connected them. */
  private static async records(googleAccountIds: string[]) {
    const rows = await prisma.file.findMany({
      where: { driveAccount: { googleAccountId: { in: googleAccountIds } }, isDeleted: false, driveFileId: { not: null } },
      select: { id: true, userId: true, driveFileId: true, displayFilename: true },
    });
    return new Map(rows.map((r) => [r.driveFileId!, r]));
  }

  static async list(userId: string) {
    const accounts = await this.drives(userId);
    const records = await this.records(accounts.map((a) => a.googleAccountId));
    // Without full access Google only shows what UCSS itself uploaded, so every drive can be read.
    const read = await Promise.all(accounts.map(async (a) => {
      try {
        const files: Found[] = (await GoogleDriveService.listOwnFiles(a.encryptedRefreshToken, a.fullAccess))
          // Another login's uploads stay out of sight: they are not this person's to bin.
          .filter((f) => (records.get(f.id!)?.userId ?? userId) === userId)
          .map((f) => ({
            id: f.id!, accountId: a.id, email: a.googleEmail, name: records.get(f.id!)?.displayFilename ?? f.name ?? 'Untitled', added: records.has(f.id!), bytes: Number(f.quotaBytesUsed ?? 0),
            modified: f.modifiedTime ?? null, link: f.webViewLink ?? null,
            // Someone else's file takes none of this person's space and is not theirs to bin.
            theirs: f.ownedByMe === false,
            // Same fingerprint means same contents. Google Docs have none, so they are never called copies.
            copy: f.ownedByMe !== false && f.md5Checksum && Number(f.quotaBytesUsed) > 0 ? f.md5Checksum : null, extra: false,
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
    const record = (await this.records([account.googleAccountId])).get(fileId);
    if (record && record.userId !== userId) throw new AppError(409, 'MANAGED_FILE', 'Another UCSS login uploaded this file.');
    try {
      await GoogleDriveService.trashFile(account.encryptedRefreshToken, fileId);
    } catch (error) {
      if (isTokenRevokedError(error)) await AccountsService.markTokenExpired(userId, accountId);
      throw error;
    }
    // It was added through UCSS: take it off "Your files" too.
    if (record) await prisma.file.update({ where: { id: record.id }, data: { isDeleted: true, deletedAt: new Date() } });
  }
}
