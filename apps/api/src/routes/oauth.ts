// =============================================================================
// UCSS API — OAuth Routes
// =============================================================================

import crypto from 'node:crypto';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { GoogleDriveService } from '../services/google-drive.service.js';
import { AccountsService } from '../services/accounts.service.js';
import { requireAuth } from '../middleware/index.js';
import { AppError, ForbiddenError, UnauthorizedError, ValidationError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { env } from '../lib/env.js';
import { isSampleEmail } from '../lib/sample-drive.js';
import type { ApiResponse } from '@ucss/shared';

export const oauthRouter = Router();

const NONCE_COOKIE = 'ucss_oauth_nonce';
const https = env.APP_URL.startsWith('https:');
const nonceCookie = {
  httpOnly: true,
  secure: https,
  // Only ever compared with the encrypted state, so sending it along is harmless; "none" lets the UI live on another host.
  sameSite: https ? 'none' : 'lax',
  path: '/api/oauth',
} as const;

// ─── GET /api/oauth/google/connect ───────────────────────────────────────────
// Generates the Google OAuth authorization URL containing an encrypted state parameter
oauthRouter.get(
  '/google/connect',
  requireAuth,
  (req: Request, res: Response) => {
    if (isSampleEmail(req.user!.email)) throw new ForbiddenError('Create an account first. A sample is thrown away, so it must not hold a real Google Drive.');
    const userId = req.user!.id;
    const nonce = crypto.randomBytes(16).toString('hex');
    const email = typeof req.query['email'] === 'string' ? req.query['email'].slice(0, 255) : undefined;
    const url = GoogleDriveService.getAuthorizationUrl(userId, nonce, { pick: req.query['pick'] === '1', email });
    res.cookie(NONCE_COOKIE, nonce, { ...nonceCookie, maxAge: 10 * 60 * 1000 });

    const response: ApiResponse<{ url: string; authUrl: string }> = {
      ok: true,
      data: { url, authUrl: url },
    };

    res.status(200).json(response);
  },
);

// ─── GET /api/oauth/google/callback ──────────────────────────────────────────
// Handles Google redirect back with auth code & state parameter
oauthRouter.get(
  '/google/callback',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const code = req.query['code'];
      const state = req.query['state'];
      const wantsJson = Boolean(req.headers.accept?.includes('application/json'));
      const toApp = (qs: string) => res.redirect(`${env.APP_URL.replace(/\/$/, '')}/?${qs}`);

      // User clicked "Cancel" on Google's consent screen
      if (typeof req.query['error'] === 'string' && !wantsJson) {
        return toApp('connect_error=cancelled');
      }

      if (typeof code !== 'string' || typeof state !== 'string') {
        throw new ValidationError('Missing authorization code or state parameter');
      }

      const { userId } = GoogleDriveService.verifyState(state, req.cookies?.[NONCE_COOKIE]);
      res.clearCookie(NONCE_COOKIE, nonceCookie); // one use

      // Exchange code and upsert drive account
      const account = await AccountsService.connectAccount(userId, code);

      // If client prefers JSON (e.g., API test), return JSON
      if (wantsJson) {
        const response: ApiResponse<typeof account> = {
          ok: true,
          data: account,
        };
        res.status(200).json(response);
        return;
      }

      // Otherwise redirect back to the app (APP_URL, never the Host header, to avoid open redirects)
      toApp(`connected=true&email=${encodeURIComponent(account.googleEmail)}`);
    } catch (error) {
      // Browser flow: land on the dashboard instead of a raw JSON error page. Only a code goes in the
      // address, so a crafted link cannot put its own words on the screen.
      if (!req.headers.accept?.includes('application/json')) {
        logger.warn({ error }, 'Google connection failed');
        const why = error instanceof UnauthorizedError ? 'expired' : error instanceof AppError && error.code === 'SCOPE_MISSING' ? 'scope' : 'failed';
        return res.redirect(`${env.APP_URL.replace(/\/$/, '')}/?connect_error=${why}`);
      }
      next(error);
    }
  },
);
