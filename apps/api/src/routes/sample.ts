// =============================================================================
// UCSS API — Sample mode routes (try UCSS with pretend drives, no Google account)
// =============================================================================

import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/index.js';
import { NotFoundError } from '../lib/errors.js';
import { SampleService } from '../services/sample.service.js';

export const sampleRouter = Router();

sampleRouter.param('id', (_req, _res, next, id: string) => {
  next(z.string().uuid().safeParse(id).success ? undefined : new NotFoundError('Drive account'));
});

const run = (action: (req: Request) => Promise<unknown>, status = 200) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(status).json({ ok: true, data: (await action(req)) ?? {} });
  } catch (error) {
    next(error);
  }
};

// No refresh cookie: a sample must never replace the login of someone who already uses this server.
sampleRouter.post('/', run(async () => {
  const { user, tokens } = await SampleService.start();
  return { user, ...tokens };
}, 201));
sampleRouter.delete('/', requireAuth, run((req) => SampleService.end(req.user!)));
sampleRouter.post('/drives', requireAuth, run((req) => SampleService.addDrive(req.user!), 201));
sampleRouter.post('/drives/:id/unplug', requireAuth, run((req) => SampleService.setPlugged(req.user!, String(req.params['id']), false)));
sampleRouter.post('/drives/:id/plug', requireAuth, run((req) => SampleService.setPlugged(req.user!, String(req.params['id']), true)));
