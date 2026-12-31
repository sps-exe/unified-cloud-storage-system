# Contributing

## Run it for development

You need Node 22+, pnpm 11+ and Docker (or your own PostgreSQL 14+).

```bash
pnpm install
node scripts/setup.mjs          # writes .env with new secrets
docker compose up -d postgres
pnpm db:deploy
pnpm dev                        # page on :5173, server on :4000
```

## Before a pull request

Tests need an empty database, never one with real data. Google Drive is faked.

```bash
DATABASE_URL=postgresql://user:password@localhost:5432/ucss_test pnpm db:deploy
DATABASE_URL=postgresql://user:password@localhost:5432/ucss_test pnpm --filter @ucss/api test
pnpm build
```

## Rules that keep it safe

- Every input is checked with Zod.
- Every query is limited to the signed-in user.
- Space is held and confirmed inside database transactions; keep the row locks.
- Google keys are only stored through `encryptToken()` and are never logged.
