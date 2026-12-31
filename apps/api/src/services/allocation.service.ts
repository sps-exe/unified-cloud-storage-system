// =============================================================================
// UCSS API — Storage Allocation Engine
// =============================================================================
// Implements intelligent account selection, atomic byte reservation, and
// release lifecycles using PostgreSQL transaction-level advisory locks.
//
// RAW SQL USAGE:
// Uses prisma.$queryRaw for pg_advisory_xact_lock, atomic CTEs, and BigInt math.
// =============================================================================

import { prisma } from '@ucss/database';
import { env } from '../lib/env.js';
import { QuotaExceededError, NotFoundError, AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

export interface AllocationResult {
  fileId: string;
  uploadOperationId: string;
  driveAccountId: string;
  googleEmail: string;
  fileSizeBytes: bigint;
}

export class AllocationService {
  /** Asked before a single byte is received: without a drive, an upload would only fill this server's disk. */
  static async requireDrive(userId: string): Promise<void> {
    if ((await prisma.driveAccount.count({ where: { userId, status: 'ACTIVE' } })) === 0) {
      throw new AppError(409, 'NO_DRIVE_ACCOUNT', 'No Google Drive account is connected yet. Open Drives and connect one first.');
    }
  }

  /**
   * Allocates storage on the best available Google Drive account for a file upload.
   *
   * ATOMICITY GUARANTEE:
   * 1. Evaluates eligible active accounts sorted by most available space descending.
   * 2. Acquires pg_advisory_xact_lock on the selected account's ID hash.
   * 3. Re-verifies capacity inside the transaction lock.
   * 4. Increments reserved_bytes atomically.
   * 5. Creates File (PENDING) and UploadOperation (PENDING) records.
   */
  static async allocateStorage(input: {
    userId: string;
    originalFilename: string;
    displayFilename?: string;
    fileSizeBytes: bigint;
    mimeType?: string;
    driveAccountId?: string;
  }): Promise<AllocationResult> {
    const { userId, originalFilename, fileSizeBytes, driveAccountId } = input;
    const displayFilename = input.displayFilename?.trim() || originalFilename;
    const mimeType = input.mimeType || 'application/octet-stream';
    const safetyMargin = env.QUOTA_SAFETY_MARGIN_BYTES;
    const mb = (bytes: bigint) => `${(Number(bytes) / 1024 ** 2).toFixed(1)} MB`;

    return await prisma.$transaction(async (tx) => {
      // 1. Select the account with the most available headroom that can fit this file, or the requested specific account
      interface EligibleAccount {
        id: string;
        google_email: string;
        quota_limit_bytes: string;
        quota_used_bytes: string;
        reserved_bytes: string;
        effective_available: string;
      }

      let bestAccount: EligibleAccount | undefined;

      if (driveAccountId) {
        const specific = await tx.$queryRaw<Array<EligibleAccount>>`
          SELECT 
            da.id,
            da.google_email,
            da.quota_limit_bytes::text,
            da.quota_used_bytes::text,
            da.reserved_bytes::text,
            (da.quota_limit_bytes - da.quota_used_bytes - da.reserved_bytes - LEAST(${safetyMargin}::bigint, da.quota_limit_bytes / 10))::text AS effective_available
          FROM drive_accounts da
          WHERE 
            da.id = ${driveAccountId}::uuid
            AND da.user_id = ${userId}::uuid
            AND da.status = 'ACTIVE'
            AND (da.quota_limit_bytes - da.quota_used_bytes - da.reserved_bytes - LEAST(${safetyMargin}::bigint, da.quota_limit_bytes / 10)) >= ${fileSizeBytes}::bigint
          LIMIT 1
          FOR UPDATE;
        `;
        bestAccount = specific[0];
        if (!bestAccount) {
          throw new QuotaExceededError(
            `The drive you picked has no room for this file (${mb(fileSizeBytes)}). Choose "Automatic" and UCSS will look for one that has.`,
          );
        }
      } else {
        const eligible = await tx.$queryRaw<Array<EligibleAccount>>`
          SELECT 
            da.id,
            da.google_email,
            da.quota_limit_bytes::text,
            da.quota_used_bytes::text,
            da.reserved_bytes::text,
            (da.quota_limit_bytes - da.quota_used_bytes - da.reserved_bytes - LEAST(${safetyMargin}::bigint, da.quota_limit_bytes / 10))::text AS effective_available
          FROM drive_accounts da
          WHERE 
            da.user_id = ${userId}::uuid
            AND da.status = 'ACTIVE'
            AND (da.quota_limit_bytes - da.quota_used_bytes - da.reserved_bytes - LEAST(${safetyMargin}::bigint, da.quota_limit_bytes / 10)) >= ${fileSizeBytes}::bigint
          ORDER BY 
            (da.quota_limit_bytes - da.quota_used_bytes - da.reserved_bytes - LEAST(${safetyMargin}::bigint, da.quota_limit_bytes / 10)) DESC,
            da.quota_last_synced_at ASC NULLS LAST
          LIMIT 1
          FOR UPDATE;
        `;
        bestAccount = eligible[0];
        if (!bestAccount) {
          const [{ most } = { most: null }] = await tx.$queryRaw<Array<{ most: string | null }>>`
            SELECT MAX((da.quota_limit_bytes - da.quota_used_bytes - da.reserved_bytes - LEAST(${safetyMargin}::bigint, da.quota_limit_bytes / 10)))::text AS most
            FROM drive_accounts da WHERE da.user_id = ${userId}::uuid AND da.status = 'ACTIVE';
          `;
          if (most === null) {
            throw new AppError(409, 'NO_DRIVE_ACCOUNT', 'No Google Drive account is connected yet. Open Drives and connect one first.');
          }
          logger.warn(
            { userId, fileSize: fileSizeBytes.toString() },
            'Storage allocation failed: insufficient capacity across all connected accounts',
          );
          throw new QuotaExceededError(
            `This file is ${mb(fileSizeBytes)}, but the drive with the most room can take ${mb(BigInt(most) > 0n ? BigInt(most) : 0n)}. UCSS never cuts a file into pieces, so one drive has to fit all of it.`,
          );
        }
      }

      // 2. Acquire transaction-level advisory lock on this account ID hash
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext('alloc_' || ${bestAccount.id}::text));
      `;

      // 3. Atomically increment reserved_bytes on the drive account
      const [updatedAccount] = await tx.$queryRaw<Array<{ id: string; reserved_bytes: string }>>`
        UPDATE drive_accounts
        SET 
          reserved_bytes = reserved_bytes + ${fileSizeBytes}::bigint,
          updated_at = NOW()
        WHERE id = ${bestAccount.id}::uuid
        RETURNING id, reserved_bytes::text;
      `;

      if (!updatedAccount) {
        throw new AppError(500, 'ALLOCATION_UPDATE_FAILED', 'Failed to reserve bytes on target account');
      }

      // 4. Create the File record in PENDING state
      const [file] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO files (
          id,
          user_id,
          drive_account_id,
          original_filename,
          display_filename,
          mime_type,
          size_bytes,
          upload_status,
          is_deleted,
          created_at,
          updated_at
        )
        VALUES (
          gen_random_uuid(),
          ${userId}::uuid,
          ${bestAccount.id}::uuid,
          ${originalFilename},
          ${displayFilename},
          ${mimeType},
          ${fileSizeBytes}::bigint,
          'PENDING'::"UploadStatus",
          FALSE,
          NOW(),
          NOW()
        )
        RETURNING id;
      `;

      if (!file) {
        throw new AppError(500, 'FILE_RECORD_FAILED', 'Failed to create file tracking record');
      }

      // 5. Create the UploadOperation record in PENDING state
      const [operation] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO upload_operations (
          id,
          file_id,
          drive_account_id,
          status,
          retry_count,
          max_retries,
          started_at,
          updated_at
        )
        VALUES (
          gen_random_uuid(),
          ${file.id}::uuid,
          ${bestAccount.id}::uuid,
          'PENDING'::"UploadStatus",
          0,
          3,
          NOW(),
          NOW()
        )
        RETURNING id;
      `;

      logger.info(
        {
          fileId: file.id,
          uploadOpId: operation!.id,
          accountId: bestAccount.id,
          googleEmail: bestAccount.google_email,
          bytes: fileSizeBytes.toString(),
        },
        'Storage allocated and bytes reserved',
      );

      return {
        fileId: file.id,
        uploadOperationId: operation!.id,
        driveAccountId: bestAccount.id,
        googleEmail: bestAccount.google_email,
        fileSizeBytes,
      };
    });
  }

  /**
   * Claims a PENDING reservation for one upload; a second upload using the same reservation gets a 409.
   * It also stops the reconciler (5 min PENDING threshold) from aborting it while bytes are still streaming.
   */
  static async markUploading(fileId: string, uploadOperationId: string): Promise<void> {
    const [claimed] = await prisma.$transaction([
      prisma.$executeRaw`UPDATE files SET upload_status = 'UPLOADING'::"UploadStatus", updated_at = NOW() WHERE id = ${fileId}::uuid AND upload_status = 'PENDING'::"UploadStatus";`,
      prisma.$executeRaw`UPDATE upload_operations SET status = 'UPLOADING'::"UploadStatus", updated_at = NOW() WHERE id = ${uploadOperationId}::uuid AND status = 'PENDING'::"UploadStatus";`,
    ]);
    if (claimed === 0) throw new AppError(409, 'RESERVATION_USED', 'This upload reservation was already used or has expired');
  }

  /**
   * Commits successful upload completion:
   *   - Shifts reserved_bytes -> quota_used_bytes
   *   - Updates File to COMPLETED with googleDriveFileId, final verified size, & checksum
   *   - Updates UploadOperation to COMPLETED
   */
  static async commitUploadSuccess(params: {
    fileId: string;
    uploadOperationId: string;
    driveAccountId: string;
    fileSizeBytes: bigint;
    reservedBytesToRelease?: bigint;
    googleDriveFileId: string;
    checksumSha256: string;
    durationMs: number;
    userId: string;
  }): Promise<void> {
    const {
      fileId,
      uploadOperationId,
      driveAccountId,
      fileSizeBytes,
      reservedBytesToRelease = params.fileSizeBytes,
      googleDriveFileId,
      checksumSha256,
      durationMs,
      userId,
    } = params;

    await prisma.$transaction(async (tx) => {
      // 1. Update File record with final confirmed size (only if the reconciler has not given up on it)
      const committed = await tx.$executeRaw`
        UPDATE files
        SET 
          upload_status = 'COMPLETED'::"UploadStatus",
          size_bytes = ${fileSizeBytes}::bigint,
          drive_file_id = ${googleDriveFileId},
          checksum_sha256 = ${checksumSha256},
          updated_at = NOW()
        WHERE id = ${fileId}::uuid AND upload_status = 'UPLOADING'::"UploadStatus";
      `;
      if (committed === 0) throw new AppError(409, 'UPLOAD_ABORTED', 'This upload was already finished or timed out');

      // 2. Update UploadOperation record
      await tx.$executeRaw`
        UPDATE upload_operations
        SET 
          status = 'COMPLETED'::"UploadStatus",
          completed_at = NOW(),
          duration_ms = ${durationMs},
          updated_at = NOW()
        WHERE id = ${uploadOperationId}::uuid;
      `;

      // 3. Shift bytes: decrement reserved_bytes, increment quota_used_bytes
      await tx.$executeRaw`
        UPDATE drive_accounts
        SET 
          reserved_bytes = GREATEST(0::bigint, reserved_bytes - ${reservedBytesToRelease}::bigint),
          quota_used_bytes = quota_used_bytes + ${fileSizeBytes}::bigint,
          updated_at = NOW()
        WHERE id = ${driveAccountId}::uuid;
      `;

      // 4. Record audit log
      await tx.$executeRaw`
        INSERT INTO audit_logs (
          id,
          user_id,
          action,
          resource_type,
          resource_id,
          metadata,
          created_at
        )
        VALUES (
          gen_random_uuid(),
          ${userId}::uuid,
          'FILE_UPLOADED',
          'FILE',
          ${fileId}::uuid,
          ${JSON.stringify({
            googleDriveFileId,
            sizeBytes: fileSizeBytes.toString(),
            durationMs,
          })}::json,
          NOW()
        );
      `;
    });

    logger.info({ fileId, googleDriveFileId }, 'Upload committed successfully');
  }

  /**
   * Releases byte reservation on upload failure or cancellation.
   */
  static async releaseReservation(params: {
    fileId: string;
    uploadOperationId: string;
    driveAccountId: string;
    reservedBytesToRelease: bigint;
    errorMessage: string;
    errorCode?: string;
  }): Promise<void> {
    const {
      fileId,
      uploadOperationId,
      driveAccountId,
      reservedBytesToRelease,
      errorMessage,
      errorCode,
    } = params;

    const released = await prisma.$transaction(async (tx) => {
      // 1. Update File status to FAILED; if it is no longer in flight, its bytes were already released or committed
      const failed = await tx.$executeRaw`
        UPDATE files
        SET 
          upload_status = 'FAILED'::"UploadStatus",
          updated_at = NOW()
        WHERE id = ${fileId}::uuid AND upload_status IN ('PENDING'::"UploadStatus", 'UPLOADING'::"UploadStatus");
      `;
      if (failed === 0) return false;

      // 2. Update UploadOperation
      await tx.$executeRaw`
        UPDATE upload_operations
        SET 
          status = 'FAILED'::"UploadStatus",
          error_message = ${errorMessage},
          error_code = ${errorCode || 'UPLOAD_FAILED'},
          updated_at = NOW()
        WHERE id = ${uploadOperationId}::uuid;
      `;

      // 3. Release reserved bytes
      await tx.$executeRaw`
        UPDATE drive_accounts
        SET 
          reserved_bytes = GREATEST(0::bigint, reserved_bytes - ${reservedBytesToRelease}::bigint),
          updated_at = NOW()
        WHERE id = ${driveAccountId}::uuid;
      `;
      return true;
    });

    if (released) logger.warn({ fileId, error: errorMessage }, 'Upload failed — reservation released');
  }
}
