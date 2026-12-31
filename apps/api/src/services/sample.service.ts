// =============================================================================
// UCSS API — Sample mode: a throwaway user with pretend drives
// =============================================================================

import crypto from 'node:crypto';
import { prisma } from '@ucss/database';
import { env } from '../lib/env.js';
import { withLock } from '../lib/lock.js';
import { encryptToken } from '../lib/crypto.js';
import { AppError, ForbiddenError, NotFoundError } from '../lib/errors.js';
import { createSampleDrive, isSampleEmail, newSampleEmail, removeSampleDrive, sampleEmailPattern, setSampleDrivePlugged, wipeSampleFolder } from '../lib/sample-drive.js';
import { AuthService, type TokenPair, type UserProfile } from './auth.service.js';

const MB = 1024 * 1024;
const LIFETIME_HOURS = 6;
const MAX_LIVE_SAMPLES = 40;

/** Small on purpose: one upload visibly changes which drive has the most room. */
// Files "already there", with the same video saved three times so the duplicate finder has work to do.
const old = (name: string, mb: number, md5: string) => ({ name, size: Math.round(mb * MB), md5 });
const START_DRIVES = [
  { name: 'home@pretend.drive', limit: 30 * MB, otherUsed: 8 * MB, already: [old('beach-trip.mp4', 5, 'beach'), old('resume.pdf', 0.2, 'resume')] },
  { name: 'college@pretend.drive', limit: 30 * MB, otherUsed: 12 * MB, already: [old('lecture-recording.mp4', 7, 'lecture'), old('beach-trip.mp4', 5, 'beach')] },
  { name: 'old-phone@pretend.drive', limit: 30 * MB, otherUsed: 18 * MB, already: [old('beach-trip (1).mp4', 5, 'beach'), old('old-backup.zip', 6, 'backup'), old('IMG_2041.jpg', 3, 'photo'), old('IMG_2041 copy.jpg', 3, 'photo')] },
];
const EXTRA_DRIVES = ['family@pretend.drive', 'camera@pretend.drive', 'spare@pretend.drive'];

export class SampleService {
  static async start(): Promise<{ user: UserProfile; tokens: TokenPair }> {
    // One at a time, or a crowd all passes the count before anyone is added.
    return withLock('samples', () => this.create());
  }

  private static async create(): Promise<{ user: UserProfile; tokens: TokenPair }> {
    if (!env.SAMPLE_MODE) throw new ForbiddenError('Sample mode is turned off on this server');
    await this.purge(LIFETIME_HOURS);
    const [live] = await prisma.$queryRaw<Array<{ n: number }>>`SELECT COUNT(*)::int AS n FROM users WHERE email LIKE ${sampleEmailPattern}`;
    if ((live?.n ?? 0) >= MAX_LIVE_SAMPLES) throw new AppError(503, 'SAMPLE_BUSY', 'Many people are trying the sample right now. Please try again in a few minutes.');

    // '!' is not a bcrypt hash, so nobody can sign in to this user with a password.
    const [user] = await prisma.$queryRaw<UserProfile[]>`
      INSERT INTO users (id, email, password_hash, display_name, created_at, updated_at)
      VALUES (gen_random_uuid(), ${newSampleEmail()}, '!', 'Sample visitor', NOW(), NOW())
      RETURNING id, email, display_name AS "displayName", created_at AS "createdAt"`;
    for (const drive of START_DRIVES) await this.insertDrive(user!.id, drive);
    return { user: user!, tokens: AuthService.generateTokens(user!.id, user!.email) };
  }

  static async addDrive(user: { id: string; email: string }): Promise<void> {
    this.requireSample(user);
    await withLock(`drives:${user.id}`, () => this.addNextDrive(user.id));
  }

  private static async addNextDrive(userId: string): Promise<void> {
    const taken = await prisma.$queryRaw<Array<{ google_email: string }>>`SELECT google_email FROM drive_accounts WHERE user_id = ${userId}::uuid`;
    const name = EXTRA_DRIVES.find((n) => !taken.some((t) => t.google_email === n));
    if (!name) throw new AppError(409, 'SAMPLE_LIMIT', 'Six pretend drives is the most in sample mode. With real accounts there is no limit.');
    await this.insertDrive(userId, { name, limit: 30 * MB, otherUsed: 0 });
  }

  /** Unplugging makes the pretend drive answer like Google does after someone withdraws access. */
  static async setPlugged(user: { id: string; email: string }, driveId: string, plugged: boolean): Promise<void> {
    this.requireSample(user);
    const [row] = await prisma.$queryRaw<Array<{ google_account_id: string }>>`
      SELECT google_account_id FROM drive_accounts WHERE id = ${driveId}::uuid AND user_id = ${user.id}::uuid`;
    if (!row) throw new NotFoundError('Drive account');
    setSampleDrivePlugged(row.google_account_id, plugged);
    if (plugged) {
      await prisma.$executeRaw`UPDATE drive_accounts SET status = 'ACTIVE'::"AccountStatus", disconnected_at = NULL, updated_at = NOW() WHERE id = ${driveId}::uuid`;
    }
  }

  static async end(user: { id: string; email: string }): Promise<void> {
    this.requireSample(user);
    await this.remove([user.id]);
  }

  /** Removes samples older than this many hours; 0 removes all of them (used at startup). */
  static async purge(olderThanHours: number): Promise<void> {
    const old = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users WHERE email LIKE ${sampleEmailPattern} AND created_at <= NOW() - (${olderThanHours}::int || ' hours')::interval`;
    if (old.length > 0) await this.remove(old.map((u) => u.id));
    if (olderThanHours === 0) wipeSampleFolder();
  }

  private static requireSample(user: { email: string }): void {
    if (!isSampleEmail(user.email)) throw new ForbiddenError('This only works in sample mode');
  }

  private static async insertDrive(userId: string, drive: { name: string; limit: number; otherUsed: number; already?: ReturnType<typeof old>[] }): Promise<void> {
    const id = crypto.randomUUID();
    const token = createSampleDrive(id, drive.limit, drive.otherUsed, drive.already);
    await prisma.$executeRaw`
      INSERT INTO drive_accounts (id, user_id, google_email, google_account_id, encrypted_refresh_token, status,
        quota_limit_bytes, quota_used_bytes, reserved_bytes, quota_last_synced_at, connected_at, updated_at, last_verified_at, full_access)
      VALUES (gen_random_uuid(), ${userId}::uuid, ${drive.name}, ${id}, ${encryptToken(token)}, 'ACTIVE'::"AccountStatus",
        ${BigInt(drive.limit)}, ${BigInt(drive.otherUsed)}, 0::bigint, NOW(), clock_timestamp(), NOW(), NOW(), TRUE)`;
  }

  private static async remove(userIds: string[]): Promise<void> {
    const drives = await prisma.$queryRaw<Array<{ google_account_id: string }>>`SELECT google_account_id FROM drive_accounts WHERE user_id = ANY(${userIds}::uuid[])`;
    await prisma.$transaction([
      prisma.$executeRaw`DELETE FROM files WHERE user_id = ANY(${userIds}::uuid[])`, // files hold their drive in place (ON DELETE RESTRICT)
      prisma.$executeRaw`DELETE FROM audit_logs WHERE user_id = ANY(${userIds}::uuid[])`,
      prisma.$executeRaw`DELETE FROM users WHERE id = ANY(${userIds}::uuid[])`,
    ]);
    for (const d of drives) removeSampleDrive(d.google_account_id);
  }
}
