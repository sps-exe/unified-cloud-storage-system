// Files people already had in their drives: list them, and move chosen ones to Trash.
import { prisma } from '@ucss/database';
import { AppError, NotFoundError } from '../lib/errors.js';
import { isSampleEmail } from '../lib/sample-drive.js';
import { GoogleDriveService } from './google-drive.service.js';

export class DriveBrowseService {
  private static async drives(userId: string) {
    const all = await prisma.driveAccount.findMany({ where: { userId, status: 'ACTIVE' } });
    return all.filter((a) => !isSampleEmail(a.googleEmail));
  }

  static async list(userId: string, search: string) {
    const accounts = await this.drives(userId);
    // Files UCSS uploaded are managed in the main list; binning them here would leave its records wrong.
    const managed = new Set(
      (await prisma.file.findMany({ where: { userId, isDeleted: false, driveFileId: { not: null } }, select: { driveFileId: true } })).map((f) => f.driveFileId),
    );
    const drives = await Promise.all(accounts.map(async (a) => {
      try {
        const files = (await GoogleDriveService.listOwnFiles(a.encryptedRefreshToken, search))
          .filter((f) => !managed.has(f.id!))
          .map((f) => ({ id: f.id!, accountId: a.id, email: a.googleEmail, name: f.name ?? 'Untitled', bytes: Number(f.quotaBytesUsed ?? 0), modified: f.modifiedTime ?? null, link: f.webViewLink ?? null }));
        return { email: a.googleEmail, files, problem: null };
      } catch (error) {
        return { email: a.googleEmail, files: [], problem: error instanceof Error ? error.message : 'Could not read this drive' };
      }
    }));
    return {
      drives: drives.map((d) => ({ email: d.email, count: d.files.length, problem: d.problem })),
      files: drives.flatMap((d) => d.files).sort((x, y) => y.bytes - x.bytes),
    };
  }

  static async trash(userId: string, accountId: string, fileId: string): Promise<void> {
    const account = (await this.drives(userId)).find((a) => a.id === accountId);
    if (!account) throw new NotFoundError('Drive account');
    if (!fileId) throw new NotFoundError('File');
    const managed = await prisma.file.findFirst({ where: { driveAccountId: accountId, driveFileId: fileId, isDeleted: false } });
    if (managed) throw new AppError(409, 'MANAGED_FILE', 'UCSS uploaded this file. Delete it from your main file list.');
    await GoogleDriveService.trashFile(account.encryptedRefreshToken, fileId);
  }
}
