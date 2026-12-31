// =============================================================================
// UCSS API — Accounts Routes
// =============================================================================

import { Router, type Request, type Response, type NextFunction } from 'express';
import { AccountsService } from '../services/accounts.service.js';
import { DriveBrowseService } from '../services/drive-browse.service.js';
import { requireAuth } from '../middleware/index.js';
import { NotFoundError } from '../lib/errors.js';
import type { ApiResponse } from '@ucss/shared';

export const accountsRouter = Router();

// Protect all account routes with JWT authentication
accountsRouter.use(requireAuth);

// Malformed ids would otherwise blow up in the SQL ::uuid cast as a 500.
accountsRouter.param('id', (_req, _res, next, id: string) => {
  next(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? undefined : new NotFoundError('Drive account'));
});

// ─── GET /api/accounts ────────────────────────────────────────────────────────
// Lists all connected Google Drive accounts with available storage and file counts
accountsRouter.get(
  '/',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user!.id;
      const accounts = await AccountsService.listAccounts(userId);

      const response: ApiResponse<typeof accounts> = {
        ok: true,
        data: accounts,
      };

      res.status(200).json(response);
    } catch (error) {
      next(error);
    }
  },
);

// ─── GET /api/accounts/files ──────────────────────────────────────────────────
// What is already in every connected drive, biggest first
accountsRouter.get('/files', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const search = String(req.query['q'] ?? '').slice(0, 100);
    res.status(200).json({ ok: true, data: await DriveBrowseService.list(req.user!.id, search) });
  } catch (error) {
    next(error);
  }
});

// ─── POST /api/accounts/:id/trash ─────────────────────────────────────────────
accountsRouter.post('/:id/trash', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await DriveBrowseService.trash(req.user!.id, String(req.params['id']), String(req.body?.fileId ?? ''));
    res.status(200).json({ ok: true, data: { trashed: true } });
  } catch (error) {
    next(error);
  }
});

// ─── POST /api/accounts/:id/sync ──────────────────────────────────────────────
// Forces an immediate quota sync with Google Drive API and takes a snapshot
accountsRouter.post(
  '/:id/sync',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user!.id;
      const accountId = String(req.params['id'] || '');

      const updated = await AccountsService.syncAccount(userId, accountId);

      const response: ApiResponse<typeof updated> = {
        ok: true,
        data: updated,
      };

      res.status(200).json(response);
    } catch (error) {
      next(error);
    }
  },
);

// ─── DELETE /api/accounts/:id ─────────────────────────────────────────────────
// Disconnects an account (marks status DISCONNECTED, preserves active files)
accountsRouter.delete(
  '/:id',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user!.id;
      const accountId = String(req.params['id'] || '');

      const result = await AccountsService.disconnectAccount(userId, accountId);

      const response: ApiResponse<typeof result> = {
        ok: true,
        data: result,
      };

      res.status(200).json(response);
    } catch (error) {
      next(error);
    }
  },
);
