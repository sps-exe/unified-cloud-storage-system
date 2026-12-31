/**
 * One at a time per key, for "look, then change" steps that two requests must not run together.
 * shortcut: in memory, so one server process only; use a database lock if UCSS ever runs on several.
 */
const tails = new Map<string, Promise<unknown>>();

export function withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (tails.get(key) ?? Promise.resolve()).then(work);
  const tail: Promise<unknown> = run.catch(() => undefined).then(() => { if (tails.get(key) === tail) tails.delete(key); });
  tails.set(key, tail);
  return run;
}
