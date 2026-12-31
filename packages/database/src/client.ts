// =============================================================================
// UCSS — Prisma Client Singleton
// =============================================================================
// Using a singleton prevents connection pool exhaustion in development
// where hot-reloading would otherwise create new PrismaClient instances.

import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    // In a burst, wait for a free connection instead of failing after 2 seconds.
    transactionOptions: { maxWait: 15_000, timeout: 15_000 },
    log:
      process.env['NODE_ENV'] === 'development'
        ? ['query', 'error', 'warn']
        : ['error'],
  });

if (process.env['NODE_ENV'] !== 'production') {
  globalForPrisma.prisma = prisma;
}
