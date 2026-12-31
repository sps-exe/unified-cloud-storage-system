/**
 * Password hashing on its own thread. bcryptjs is slow on purpose, and on the main thread a crowd
 * signing in would freeze every other request.
 * shortcut: one thread, so sign-ins queue behind each other; add more if the server gets more cores.
 */
import { Worker } from 'node:worker_threads';
import { createRequire as requireFrom } from 'node:module'; // the built file already has a createRequire of its own

const WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const bcrypt = require(workerData);
parentPort.on('message', ({ id, op, args }) => {
  try { parentPort.postMessage({ id, value: bcrypt[op](...args) }); }
  catch (error) { parentPort.postMessage({ id, error: String(error) }); }
});`;

type Waiting = { resolve: (value: unknown) => void; reject: (error: Error) => void };
const waiting = new Map<number, Waiting>();
let worker: Worker | undefined;
let nextId = 0;

function start(): Worker {
  const w = new Worker(WORKER, { eval: true, workerData: requireFrom(import.meta.url).resolve('bcryptjs') });
  w.on('message', ({ id, value, error }: { id: number; value?: unknown; error?: string }) => {
    const job = waiting.get(id);
    waiting.delete(id);
    if (error) job?.reject(new Error(error)); else job?.resolve(value);
    if (waiting.size === 0) w.unref(); // an idle thread must not keep the process running
  });
  w.on('error', (error) => {
    worker = undefined;
    for (const job of waiting.values()) job.reject(error);
    waiting.clear();
  });
  return w;
}

function run<T>(op: 'hashSync' | 'compareSync', args: unknown[]): Promise<T> {
  worker ??= start();
  worker.ref();
  const id = ++nextId;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
    worker!.postMessage({ id, op, args });
  });
}

export const hashPassword = (password: string, rounds: number) => run<string>('hashSync', [password, rounds]);
export const passwordMatches = (password: string, hash: string) => run<boolean>('compareSync', [password, hash]);
