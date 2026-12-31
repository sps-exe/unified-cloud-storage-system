// =============================================================================
// UCSS API — Google Drive & OAuth Service
// =============================================================================
// Lightweight, ultra-fast Google Drive API interactions (v3) and OAuth 2.0.
// Powered by modular @googleapis/drive and google-auth-library (boots in ~50ms).
// 
// SECURITY PRINCIPLES:
//   - Scope: 'drive.file' only: what UCSS creates, plus older files the person picks in Google's own window.
//     Full 'drive' is no longer asked for (Google caps unreviewed apps at 100 such users). Old grants still work.
//   - Refresh tokens are encrypted with AES-256-GCM before database insertion.
//   - State parameter is encrypted and carries a nonce that must match a cookie in the browser that started
//     the connection, so nobody can be tricked into adding their Drive to someone else's pool.
//   - Automatic recovery: marks account TOKEN_EXPIRED if refresh token is revoked.
// =============================================================================

import { drive, type drive_v3 } from '@googleapis/drive';
import { OAuth2Client } from 'google-auth-library';
import { env } from '../lib/env.js';
import { encryptToken, decryptToken } from '../lib/crypto.js';
import { AppError, UnauthorizedError, ExternalServiceError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { sampleDriveClient } from '../lib/sample-drive.js';
import crypto from 'crypto';
import stream from 'node:stream';

const FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FULL_SCOPE = 'https://www.googleapis.com/auth/drive';

export const DRIVE_SCOPES = [
  FILE_SCOPE,
  'https://www.googleapis.com/auth/userinfo.email',
  'openid',
];

// Google omits `limit` for unlimited Workspace plans; assume the free-tier size so allocation stays conservative.
const DEFAULT_QUOTA_BYTES = BigInt(15 * 1024 * 1024 * 1024);

export const ROOT_FOLDER_NAME = '_UCSS_ROOT_';

export function isDriveFullError(error: unknown): boolean {
  return /storage ?quota/i.test(error instanceof Error ? error.message : '');
}

export function isTokenRevokedError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof AppError && error.code === 'TOKEN_EXPIRED') return true;
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return msg.includes('invalid_grant') || msg.includes('token has been expired or revoked');
}

/** Maps a raw Google error to TOKEN_EXPIRED (so callers can flag the account) or a generic 502. */
export function driveError(error: unknown, fallback: string): AppError {
  if (isTokenRevokedError(error)) {
    // Not 401: that would tell the browser or a mounted drive that the *UCSS* login is wrong.
    return new AppError(409, 'TOKEN_EXPIRED', 'Google Drive access was revoked or expired. Reconnect the account.');
  }
  const reason = error instanceof Error ? error.message.replace(/\s+/g, ' ').slice(0, 200) : '';
  return new ExternalServiceError('Google Drive', reason ? `${fallback} (${reason})` : fallback);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Google throttles bursts (esp. many small uploads); these are worth retrying with backoff. */
function isTransientDriveError(error: unknown): boolean {
  const code = Number((error as { code?: number | string })?.code);
  const msg = (error instanceof Error ? error.message : '').toLowerCase();
  return [429, 500, 502, 503, 504].includes(code) || msg.includes('rate limit') || msg.includes('econnreset') || msg.includes('socket hang up');
}

const rootFolderCache = new Map<string, string>();
const rootFolderInflight = new Map<string, Promise<string>>();
const oauthClientCache = new Map<string, OAuth2Client>();

export interface OAuthCallbackResult {
  googleEmail: string;
  googleAccountId: string;
  encryptedRefreshToken: string;
  quotaLimitBytes: bigint;
  quotaUsedBytes: bigint;
  rootFolderId: string;
  fullAccess: boolean;
}

export class GoogleDriveService {
  /**
   * Creates an OAuth2 client configured with application credentials.
   */
  static getOAuth2Client(): OAuth2Client {
    if (!env.googleConfigured) {
      throw new AppError(503, 'GOOGLE_NOT_CONFIGURED', 'Google OAuth is not configured on this server. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.');
    }
    return new OAuth2Client(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      env.GOOGLE_REDIRECT_URI,
    );
  }

  /**
   * Generates a tamper-proof state parameter encoding userId, timestamp, and the browser's nonce.
   */
  static generateState(userId: string, nonce: string): string {
    const timestamp = Date.now();
    const payload = JSON.stringify({ userId, timestamp, nonce });
    return encryptToken(payload);
  }

  /**
   * Decrypts the OAuth state parameter and checks its age (10 minutes) and that this browser started it.
   */
  static verifyState(state: string, browserNonce: unknown): { userId: string } {
    try {
      const decrypted = decryptToken(state);
      const data = JSON.parse(decrypted) as { userId: string; timestamp: number; nonce: string };

      // State expires after 10 minutes
      if (Date.now() - data.timestamp > 10 * 60 * 1000) {
        throw new UnauthorizedError('OAuth state has expired. Please initiate connection again.');
      }

      if (!data.nonce || browserNonce !== data.nonce) {
        throw new UnauthorizedError(`This connection was started in a different browser. Open ${env.APP_URL} and press Connect again.`);
      }

      return { userId: data.userId };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new UnauthorizedError('Invalid OAuth state parameter');
    }
  }

  /**
   * Generates the Google authorization URL for connecting a Drive account.
   */
  static getAuthorizationUrl(userId: string, nonce: string, options: { pick?: boolean; email?: string } = {}): string {
    const oauth2Client = this.getOAuth2Client();
    const state = this.generateState(userId, nonce);

    const url = new URL(oauth2Client.generateAuthUrl({
      access_type: 'offline', // CRITICAL: required to receive a refresh_token
      prompt: 'consent',     // CRITICAL: forces Google to issue a refresh_token even if previously granted
      // Google only shows its file window when drive.file is the sole permission asked for.
      scope: options.pick ? [FILE_SCOPE] : DRIVE_SCOPES,
      login_hint: options.email,
      state,
      include_granted_scopes: false,
    }));
    if (options.pick) {
      url.searchParams.set('trigger_onepick', 'true');
      url.searchParams.set('allow_multiple', 'true');
    }
    return url.toString();
  }

  /**
   * Exchanges authorization code for tokens, retrieves user profile and quota.
   */
  static async handleOAuthCallback(code: string): Promise<OAuthCallbackResult> {
    const oauth2Client = this.getOAuth2Client();

    try {
      const { tokens } = await oauth2Client.getToken(code);
      if (!tokens.refresh_token) {
        throw new ExternalServiceError(
          'Google OAuth',
          'No refresh token returned by Google. Ensure prompt=consent was used.',
        );
      }

      // People can untick boxes on Google's screen, so ask what was really granted.
      const granted = (tokens.scope ?? '').split(' ');
      const fullAccess = granted.includes(FULL_SCOPE);
      if (!fullAccess && !granted.includes(FILE_SCOPE)) {
        throw new AppError(400, 'SCOPE_MISSING', 'Google was not allowed to share Drive access. Connect again and tick the Drive box.');
      }

      oauth2Client.setCredentials(tokens);

      // Query Drive quota and user identity via drive.about.get
      const driveClient = drive({ version: 'v3', auth: oauth2Client });
      const about = await driveClient.about.get({
        fields: 'storageQuota,user',
      });

      const user = about.data.user;
      const googleEmail = user?.emailAddress;
      const googleAccountId = user?.permissionId;

      if (!googleEmail || !googleAccountId) {
        throw new ExternalServiceError('Google OAuth', 'Unable to retrieve user identity from Google');
      }

      const quota = about.data.storageQuota;
      const quotaLimitBytes = quota?.limit ? BigInt(quota.limit) : DEFAULT_QUOTA_BYTES;
      const quotaUsedBytes = quota?.usage ? BigInt(quota.usage) : BigInt(0);

      // Ensure root folder '_UCSS_ROOT_' exists
      const rootFolderId = await this.ensureRootFolder(driveClient);

      return {
        googleEmail,
        googleAccountId,
        encryptedRefreshToken: encryptToken(tokens.refresh_token),
        quotaLimitBytes,
        quotaUsedBytes,
        rootFolderId,
        fullAccess,
      };
    } catch (error) {
      logger.error({ error }, 'Failed to exchange Google OAuth code');
      if (error instanceof AppError) throw error;
      throw new ExternalServiceError('Google OAuth', 'Failed to complete Google OAuth exchange');
    }
  }

  /**
   * Instantiates an authenticated Google Drive client for an account.
   */
  static getAuthenticatedClient(encryptedRefreshToken: string): drive_v3.Drive {
    // Disconnecting erases the key, so there is nothing to sign in with.
    if (!encryptedRefreshToken) throw new AppError(409, 'TOKEN_EXPIRED', 'This drive is disconnected. Connect it again to reach its files.');
    const token = decryptToken(encryptedRefreshToken);
    const sample = sampleDriveClient(token);
    if (sample) return sample;
    // Reuse one client per account so its access token (~1h) is not re-minted on every call.
    let oauth2Client = oauthClientCache.get(encryptedRefreshToken);
    if (!oauth2Client) {
      oauth2Client = this.getOAuth2Client();
      oauth2Client.setCredentials({ refresh_token: token });
      if (oauthClientCache.size >= 200) oauthClientCache.delete(oauthClientCache.keys().next().value!);
      oauthClientCache.set(encryptedRefreshToken, oauth2Client);
    }
    return drive({ version: 'v3', auth: oauth2Client });
  }

  /**
   * Queries Google Drive storage quota via drive.about.get.
   */
  static async fetchStorageQuota(encryptedRefreshToken: string): Promise<{
    quotaLimitBytes: bigint;
    quotaUsedBytes: bigint;
    usageInDrive: bigint;
    usageInTrash: bigint;
  }> {
    try {
      const driveClient = this.getAuthenticatedClient(encryptedRefreshToken);
      const about = await driveClient.about.get({
        fields: 'storageQuota',
      });

      const q = about.data.storageQuota;
      return {
        quotaLimitBytes: q?.limit ? BigInt(q.limit) : DEFAULT_QUOTA_BYTES,
        quotaUsedBytes: q?.usage ? BigInt(q.usage) : BigInt(0),
        usageInDrive: q?.usageInDrive ? BigInt(q.usageInDrive) : BigInt(0),
        usageInTrash: q?.usageInDriveTrash ? BigInt(q.usageInDriveTrash) : BigInt(0),
      };
    } catch (error) {
      logger.error({ error }, 'Failed to fetch storage quota from Google Drive');
      throw driveError(error, 'Failed to fetch storage quota');
    }
  }

  /**
   * Finds or creates the dedicated UCSS root folder in the user's Drive.
   */
  private static ensureRootFolder(driveClient: drive_v3.Drive, cacheKey?: string): Promise<string> {
    if (!cacheKey) return this.findOrCreateRootFolder(driveClient);
    const cached = rootFolderCache.get(cacheKey);
    if (cached) return Promise.resolve(cached);
    // Concurrent first uploads share one lookup so only one _UCSS_ROOT_ folder is ever created.
    let pending = rootFolderInflight.get(cacheKey);
    if (!pending) {
      pending = this.findOrCreateRootFolder(driveClient)
        .then((id) => {
          rootFolderCache.set(cacheKey, id);
          return id;
        })
        .finally(() => rootFolderInflight.delete(cacheKey));
      rootFolderInflight.set(cacheKey, pending);
    }
    return pending;
  }

  private static async findOrCreateRootFolder(driveClient: drive_v3.Drive): Promise<string> {
    try {
      const searchRes = await driveClient.files.list({
        q: `name = '${ROOT_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
        fields: 'files(id, name)',
        spaces: 'drive',
      });

      if (searchRes.data.files && searchRes.data.files.length > 0) {
return searchRes.data.files[0]!.id!;
      }

      const createRes = await driveClient.files.create({
        requestBody: {
          name: ROOT_FOLDER_NAME,
          mimeType: 'application/vnd.google-apps.folder',
          description: 'Unified Cloud Storage System Root Folder. Do not delete.',
        },
        fields: 'id',
      });

      if (!createRes.data.id) {
        throw new Error('Google Drive failed to create root folder');
      }

      return createRes.data.id;
    } catch (error) {
      logger.error({ error }, 'Failed to ensure root folder');
      throw driveError(error, 'Failed to initialize root storage folder');
    }
  }

  /**
   * Uploads a file stream directly to the target Google Drive account inside _UCSS_ROOT_.
   * Returns the created Google Drive File ID.
   */
  static async uploadFile(params: {
    encryptedRefreshToken: string;
    rootFolderId?: string;
    filename: string;
    mimeType: string;
    /** A factory lets a failed attempt be retried with a fresh stream. */
    body: stream.Readable | Buffer | (() => stream.Readable);
  }): Promise<{ driveFileId: string }> {
    const MAX_ATTEMPTS = 4;
    // Every attempt carries this tag, so a retry can first check whether an earlier attempt
    // actually landed (e.g. the connection dropped after Drive stored the file).
    const uploadTag = crypto.randomUUID();
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.uploadOnce(params, uploadTag);
      } catch (error) {
        const retryable = typeof params.body === 'function' && attempt < MAX_ATTEMPTS && isTransientDriveError((error as { cause?: unknown }).cause ?? error);
        const landed = await this.findTaggedFile(params.encryptedRefreshToken, uploadTag);
        if (landed.length > 0) {
          // The file made it despite the error; keep one copy, drop any extras.
          await Promise.all(landed.slice(1).map((id) => this.deleteFile(params.encryptedRefreshToken, id)));
          return { driveFileId: landed[0]! };
        }
        if (!retryable) throw error;
        logger.warn({ attempt, filename: params.filename }, 'Transient Drive error; retrying upload');
        await sleep(1000 * 2 ** (attempt - 1));
      }
    }
  }

  /** Ids of files this server created for one upload attempt group; best effort (empty on lookup failure). */
  private static async findTaggedFile(encryptedRefreshToken: string, uploadTag: string): Promise<string[]> {
    try {
      const res = await this.getAuthenticatedClient(encryptedRefreshToken).files.list({
        q: `appProperties has { key='ucssUploadId' and value='${uploadTag}' } and trashed = false`,
        fields: 'files(id)',
        spaces: 'drive',
      });
      return (res.data.files ?? []).flatMap((f) => (f.id ? [f.id] : []));
    } catch {
      return [];
    }
  }

  private static async uploadOnce(params: {
    encryptedRefreshToken: string;
    rootFolderId?: string;
    filename: string;
    mimeType: string;
    body: stream.Readable | Buffer | (() => stream.Readable);
  }, uploadTag: string): Promise<{ driveFileId: string }> {
    try {
      const driveClient = this.getAuthenticatedClient(params.encryptedRefreshToken);
      const rootFolderId = params.rootFolderId || (await this.ensureRootFolder(driveClient, params.encryptedRefreshToken));
      const res = await driveClient.files.create({
        requestBody: {
          name: params.filename,
          parents: [rootFolderId],
          appProperties: { ucssUploadId: uploadTag },
        },
        media: {
          mimeType: params.mimeType,
          body: typeof params.body === 'function' ? params.body() : Buffer.isBuffer(params.body) ? stream.Readable.from(params.body) : params.body,
        },
        fields: 'id, name, size',
      });

      if (!res.data.id) {
        throw new Error('Google Drive did not return file ID on creation');
      }

      return { driveFileId: res.data.id };
    } catch (error) {
      logger.error({ error, filename: params.filename }, 'Google Drive file upload failed');
      rootFolderCache.delete(params.encryptedRefreshToken); // folder may have been deleted by the user
      const mapped = driveError(error, 'Failed to upload file to Google Drive');
      (mapped as { cause?: unknown }).cause = error; // lets the retry loop inspect the raw Google error
      throw mapped;
    }
  }

  /**
   * Streams a file from Google Drive for client download with optional byte range.
   */
  static async downloadFileStream(params: {
    encryptedRefreshToken: string;
    driveFileId: string;
    range?: string;
  }): Promise<stream.Readable> {
    try {
      const driveClient = this.getAuthenticatedClient(params.encryptedRefreshToken);
      const headers: Record<string, string> = {};
      if (params.range) {
        headers['Range'] = params.range;
      }
      const res = await driveClient.files.get(
        { fileId: params.driveFileId, alt: 'media' },
        { responseType: 'stream', headers },
      );
      return res.data as stream.Readable;
    } catch (error) {
      logger.error({ error, driveFileId: params.driveFileId }, 'Google Drive file download failed');
      throw driveError(error, 'Failed to stream file from Google Drive');
    }
  }

  /** Tells Google to forget a key. Best effort: the key is erased from our database either way. */
  static async revokeAccess(encryptedRefreshToken: string): Promise<void> {
    try {
      oauthClientCache.delete(encryptedRefreshToken);
      await this.getOAuth2Client().revokeToken(decryptToken(encryptedRefreshToken));
    } catch (error) {
      logger.warn({ error }, 'Google did not confirm that it cancelled the key');
    }
  }

  /**
   * The files in one drive, biggest first. With full access only the person's own, or every file ever shared with
   * them would come along; without it Google returns just UCSS uploads and picked files, so all of those are wanted.
   * shortcut: stops after 5,000 per drive; page on demand if anyone has more.
   */
  static async listOwnFiles(encryptedRefreshToken: string, ownedOnly: boolean): Promise<drive_v3.Schema$File[]> {
    try {
      const driveClient = this.getAuthenticatedClient(encryptedRefreshToken);
      const files: drive_v3.Schema$File[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < 5; page++) {
        const res = await driveClient.files.list({
          q: `trashed = false and ${ownedOnly ? "'me' in owners and " : ''}mimeType != 'application/vnd.google-apps.folder'`,
          orderBy: 'quotaBytesUsed desc',
          pageSize: 1000,
          pageToken,
          fields: 'nextPageToken,files(id,name,quotaBytesUsed,modifiedTime,webViewLink,md5Checksum,ownedByMe)',
          spaces: 'drive',
        });
        files.push(...(res.data.files ?? []));
        pageToken = res.data.nextPageToken ?? undefined;
        if (!pageToken) break;
      }
      return files;
    } catch (error) {
      throw driveError(error, 'Failed to list files in Google Drive');
    }
  }

  /** Moves a file to Google's Trash, where it can be restored for 30 days. */
  static async trashFile(encryptedRefreshToken: string, driveFileId: string): Promise<void> {
    try {
      await this.getAuthenticatedClient(encryptedRefreshToken).files.update({ fileId: driveFileId, requestBody: { trashed: true } });
    } catch (error) {
      throw driveError(error, 'Google did not move this file to Trash');
    }
  }

  /**
   * Permanently deletes a file from Google Drive (frees quota immediately; trash would not).
   * Returns false instead of throwing so callers can finish their DB bookkeeping.
   */
  static async deleteFile(encryptedRefreshToken: string, driveFileId: string): Promise<boolean | 'revoked'> {
    try {
      const driveClient = this.getAuthenticatedClient(encryptedRefreshToken);
      await driveClient.files.delete({ fileId: driveFileId });
      logger.info({ driveFileId }, 'Deleted file from Google Drive');
      return true;
    } catch (error) {
      if ((error as { code?: number }).code === 404) return true;
      logger.warn({ error, driveFileId }, 'Failed to delete file from Google Drive');
      return isTokenRevokedError(error) ? 'revoked' : false;
    }
  }
}
