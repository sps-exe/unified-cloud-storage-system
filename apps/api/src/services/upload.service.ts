// =============================================================================
// UCSS API — Upload Pipeline (shared by REST multipart and WebDAV PUT)
// =============================================================================
// reserve bytes → stream temp file to Drive (hashing on the fly) → commit.
// Any failure releases the reservation and removes an orphaned Drive file.

import fs from 'node:fs';
import crypto from 'node:crypto';
import { pipeline, Transform } from 'node:stream';
import { prisma } from '@ucss/database';
import { AllocationService } from './allocation.service.js';
import { AccountsService } from './accounts.service.js';
import { GoogleDriveService, isDriveFullError, isTokenRevokedError } from './google-drive.service.js';
import { AppError, NotFoundError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

export interface StoreFileInput {
  userId: string;
  filePath: string;
  sizeBytes: bigint;
  originalFilename: string;
  displayFilename?: string;
  mimeType: string;
  /** Pin to one account; ignored when `reservation` is supplied. */
  driveAccountId?: string;
  /** Result of a prior POST /api/files/allocate. */
  reservation?: { fileId: string; uploadOperationId: string };
}

/** Uploads this process is working on right now. The repair job must not take them for abandoned ones. */
const working = new Map<string, { holds: number; stop: boolean; saving?: boolean }>();
export const uploadsInProgress = () => [...working.keys()];

export class UploadService {
  /**
   * Marks a reservation as alive while its bytes travel. Call the returned function when the work ends.
   * The timestamp is for a second server sharing the database, which cannot see this process's list.
   */
  static hold(fileId: unknown): () => void {
    if (typeof fileId !== 'string' || !/^[0-9a-f-]{36}$/i.test(fileId)) return () => {};
    const entry = working.get(fileId) ?? { holds: 0, stop: false };
    entry.holds++;
    working.set(fileId, entry);
    const touch = () => void prisma.$executeRaw`UPDATE files SET updated_at = NOW() WHERE id = ${fileId}::uuid AND upload_status IN ('PENDING'::"UploadStatus", 'UPLOADING'::"UploadStatus");`.catch(() => undefined);
    touch();
    const beat = setInterval(touch, 60_000);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      clearInterval(beat);
      if (--entry.holds === 0) working.delete(fileId);
    };
  }

  /** The person pressed Stop. `saved` is true when it came too late and the file is already stored. */
  static async stop(userId: string, fileId: string): Promise<{ saved: boolean }> {
    const [row] = await prisma.$queryRaw<Array<{ status: string }>>`
      SELECT upload_status::text AS status FROM files WHERE id = ${fileId}::uuid AND user_id = ${userId}::uuid AND is_deleted = false LIMIT 1;
    `;
    if (!row) return { saved: false };
    if (row.status === 'COMPLETED') return { saved: true };
    const entry = working.get(fileId);
    if (entry?.saving) return { saved: true }; // too late: it is being written down as saved right now
    if (entry) entry.stop = true; // noticed before the file counts as saved
    await this.cancelReservation(userId, fileId, 'Stopped by you');
    return { saved: false };
  }

  /** Gives back the space held for an upload that will not arrive. Does nothing once the file is being stored. */
  static async cancelReservation(userId: string, fileId: unknown, reason: string): Promise<void> {
    if (typeof fileId !== 'string') return;
    const [row] = await prisma.$queryRaw<Array<{ op: string; drive: string; size: string }>>`
      SELECT uo.id AS op, f.drive_account_id AS drive, f.size_bytes::text AS size
      FROM files f JOIN upload_operations uo ON uo.file_id = f.id
      WHERE f.id = ${fileId}::uuid AND f.user_id = ${userId}::uuid AND f.upload_status = 'PENDING'::"UploadStatus"
      LIMIT 1;
    `;
    if (!row) return;
    await AllocationService.releaseReservation({
      fileId, uploadOperationId: row.op, driveAccountId: row.drive, reservedBytesToRelease: BigInt(row.size), errorMessage: reason, errorCode: 'UPLOAD_CUT_OFF',
    });
  }

  /** Uploads a local file to the best Drive account and returns the new file id. */
  static async storeFromDisk(input: StoreFileInput): Promise<string> {
    const { userId, sizeBytes } = input;
    let fileId: string;
    let uploadOperationId: string;
    let driveAccountId: string;
    let reserved = sizeBytes;

    if (input.reservation) {
      const [row] = await prisma.$queryRaw<Array<{ drive_account_id: string; size_bytes: string }>>`
        SELECT f.drive_account_id, f.size_bytes::text
        FROM files f
        JOIN upload_operations uo ON uo.file_id = f.id
        WHERE f.id = ${input.reservation.fileId}::uuid
          AND uo.id = ${input.reservation.uploadOperationId}::uuid
          AND f.user_id = ${userId}::uuid
          AND f.upload_status = 'PENDING'::"UploadStatus"
        LIMIT 1;
      `;
      if (!row) throw new NotFoundError('Pending file reservation not found or expired');
      ({ fileId, uploadOperationId } = {
        fileId: input.reservation.fileId,
        uploadOperationId: input.reservation.uploadOperationId,
      });
      driveAccountId = row.drive_account_id;
      reserved = BigInt(row.size_bytes);
    } else {
      const alloc = await AllocationService.allocateStorage({
        userId,
        originalFilename: input.originalFilename,
        displayFilename: input.displayFilename,
        fileSizeBytes: sizeBytes,
        mimeType: input.mimeType,
        ...(input.driveAccountId ? { driveAccountId: input.driveAccountId } : {}),
      });
      ({ fileId, uploadOperationId, driveAccountId } = alloc);
    }

    const release = this.hold(fileId);
    const stopped = () => {
      if (working.get(fileId)?.stop) throw new AppError(409, 'STOPPED', 'You stopped this upload. Nothing was saved.');
    };

    // Outside the try: an upload that loses the claim must not release the winner's reservation.
    await AllocationService.markUploading(fileId, uploadOperationId).catch((error) => { release(); throw error; });

    let driveFileId: string | undefined;
    let refreshToken: string | undefined;
    try {
      // A reservation sized by the client must cover what was actually sent.
      if (sizeBytes > reserved) throw new AppError(413, 'SIZE_EXCEEDS_RESERVATION', 'Uploaded file is larger than the size reserved for it');

      const [account] = await prisma.$queryRaw<Array<{ encrypted_refresh_token: string }>>`
        SELECT encrypted_refresh_token FROM drive_accounts WHERE id = ${driveAccountId}::uuid LIMIT 1;
      `;
      if (!account) throw new NotFoundError('Target drive account');
      refreshToken = account.encrypted_refresh_token;

      // Fresh stream + hash per attempt so a retried upload still yields a correct checksum.
      let hash = crypto.createHash('sha256');
      const body = () => {
        hash = crypto.createHash('sha256');
        const current = hash;
        const hasher = new Transform({
          transform(chunk, _enc, cb) {
            current.update(chunk);
            cb(null, chunk);
          },
        });
        return pipeline(fs.createReadStream(input.filePath), hasher, () => undefined);
      };

      stopped();
      const startedAt = Date.now();
      ({ driveFileId } = await GoogleDriveService.uploadFile({
        encryptedRefreshToken: refreshToken,
        filename: input.originalFilename,
        mimeType: input.mimeType,
        body,
      }));

      stopped();
      const entry = working.get(fileId);
      if (entry) entry.saving = true; // no await between the check above and this, so Stop cannot slip in
      await AllocationService.commitUploadSuccess({
        fileId,
        uploadOperationId,
        driveAccountId,
        fileSizeBytes: sizeBytes,
        reservedBytesToRelease: reserved,
        googleDriveFileId: driveFileId,
        checksumSha256: hash.digest('hex'),
        durationMs: Date.now() - startedAt,
        userId,
      });
      return fileId;
    } catch (error) {
      if (driveFileId && refreshToken) await GoogleDriveService.deleteFile(refreshToken, driveFileId);
      if (isTokenRevokedError(error)) await AccountsService.markTokenExpired(userId, driveAccountId);
      // Our number was out of date; the fresh one makes the next try pick another drive.
      if (isDriveFullError(error)) await AccountsService.syncAccount(userId, driveAccountId).catch(() => undefined);
      try {
        await AllocationService.releaseReservation({
          fileId,
          uploadOperationId,
          driveAccountId,
          reservedBytesToRelease: reserved,
          errorMessage: error instanceof Error ? error.message : 'Upload failed',
        });
      } catch (releaseError) {
        logger.error({ releaseError, fileId }, 'Failed to release reservation; reconciler will recover it');
      }
      throw error;
    } finally {
      release();
    }
  }
}
