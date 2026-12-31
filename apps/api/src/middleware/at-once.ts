import type { Request, RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';

/**
 * Caps how many of one costly thing run at the same moment, so a crowd cannot fill the memory or the disk.
 * shortcut: counts this process only; share the counter if UCSS ever runs on several.
 */
export function atOnce(max: number, maxEach = max, who: (req: Request) => string = (req) => req.user?.id ?? req.ip ?? ''): RequestHandler {
  let running = 0;
  const each = new Map<string, number>();
  return (req, res, next) => {
    const key = who(req);
    if (running >= max || (each.get(key) ?? 0) >= maxEach) {
      res.setHeader('Retry-After', '5');
      return next(new AppError(503, 'BUSY', 'UCSS is busy. Please try again in a few seconds.'));
    }
    running++;
    each.set(key, (each.get(key) ?? 0) + 1);
    res.once('close', () => {
      running--;
      const left = each.get(key)! - 1;
      if (left) each.set(key, left); else each.delete(key);
    });
    next();
  };
}
