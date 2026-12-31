# UCSS: many drives, one place

[![CI](https://github.com/sps-exe/unified-cloud-storage-system/actions/workflows/ci.yml/badge.svg)](https://github.com/sps-exe/unified-cloud-storage-system/actions/workflows/ci.yml)

**Three Google accounts, three half-full drives, and no idea where that file went.** UCSS (Unified Cloud Storage System) joins them into one. You add a file, it goes on the drive with the most room, and one search box finds it again.

### [▶ Try it live](https://ucss-api-gcou.onrender.com)

Press **Try it with pretend drives**: no sign-up, no Google account. It runs on a free host, so the first visit can take a minute to wake.

![The UCSS dashboard. Drives are ships, files are containers, and a sentence below says which drive got the file.](docs/ucss.png)

Each drive is a ship and each file a container. A crane carries your file to the ship the server chose, and a sentence says which one and why.

## What it does

| You want to | UCSS does this |
|---|---|
| Add a file without checking which account has space | Puts it on the drive with the most room, or one you choose |
| Find a file | Searches, sorts and filters all drives at once |
| Get space back | **Clean up** finds duplicates across drives and moves the spare copies to Trash |
| Look before downloading | Previews images, PDF, text, video and audio |
| Use it like a normal folder | Opens in Finder or File Explorer (WebDAV) |
| Keep something private | Locks the file in your browser with a passphrase before it is uploaded |
| Send it to someone | A link that works for 7 days and can be switched off |

![Clean up: spare copies found across three drives and ticked, with the oldest of each kept.](docs/clean-up.png)

## How it works

```mermaid
flowchart LR
  B[Your browser] --> S[UCSS server]
  F[Finder / Explorer] -- WebDAV --> S
  S --> P[(PostgreSQL: the list and the numbers)]
  S --> G[Google Drive: the files]
```

For every upload the server **compares** the free room, **holds** the space, **sends** the file and only then **confirms** it. If anything breaks halfway, the space is given back.

[The full story, in plain language](docs/HOW-IT-WORKS.md)

## The engineering behind it

- **No double booking.** Choosing a drive locks its row (`SELECT … FOR UPDATE`), so two uploads at the same moment cannot claim the same space.
- **Self-repair.** A background job finds uploads that stopped, frees their space and recounts every drive (`FOR UPDATE SKIP LOCKED`).
- **Holds up in a crowd.** Passwords are hashed off the main thread, and uploads, sign-ins and folder listings are capped, so a rush gets "busy, try again" and not a frozen site.
- **Least access.** It asks Google only for `drive.file`: files it creates, plus older ones you pick yourself. Keys are stored encrypted (AES-256-GCM).
- **Tested against a real database**, including the races and a second user trying to reach the first one's files.

## Run it yourself

You need [Docker](https://www.docker.com/) and Node 22 or newer.

```bash
git clone https://github.com/sps-exe/unified-cloud-storage-system.git
cd unified-cloud-storage-system
node scripts/setup.mjs            # writes .env with new secrets
docker compose up -d --build
```

Open <http://localhost:4000> and press **Try it with pretend drives**. This sample mode needs no sign-up and no Google account. Only the drives are pretend: choosing, holding space, checking and repairing are the real code.

To use your own drives, create an account and follow the one-time [Google setup](docs/google-oauth-setup.md) (about 5 minutes).

> Keep a copy of `TOKEN_ENCRYPTION_KEY` from `.env`. Without it, every drive must be connected again.

<details>
<summary>Without Docker</summary>

You need Node 22+, pnpm 11+ and PostgreSQL 14+.

```bash
pnpm install
node scripts/setup.mjs            # then set DATABASE_URL in .env to your Postgres
pnpm db:deploy                    # creates the tables
pnpm build && pnpm start          # http://localhost:4000
```

`pnpm dev` runs the web page on port 5173 with live reload. A database made earlier with `prisma db push` needs `pnpm --filter @ucss/database exec prisma migrate resolve --applied 0_init` once.
</details>

## Settings

| In `.env` | What it does |
|---|---|
| `APP_URL` | The public address of your server. Use https for anything that is not your own computer. |
| `SAMPLE_MODE` | `true` lets visitors try pretend drives. Their files are limited to 25 MB each and deleted after 6 hours or a restart. |
| `ALLOW_REGISTRATION` | `false` closes sign-up after you have your account. |
| `TRUST_PROXY` | How many proxies stand in front of the server: `1` for nginx, `3` on Render. Too low and all visitors share one rate limit, too high and a visitor can fake their address. |
| `MAX_UPLOAD_BYTES` | The biggest single file. 2 GB by default. |
| `RECONCILE_INTERVAL_MINUTES` | How often the repair runs. 10 by default. |

## Good to know

- **A file is never cut into pieces.** It has to fit on one drive. In return it stays a normal file in your own Google Drive, in a folder called `_UCSS_ROOT_`.
- **It is not a backup.** Each file is stored once.
- **Deleting is final.** Files skip the Google bin, because the bin still uses space.
- **Clean up** only sees what UCSS created, plus older files you choose in Google's own window with **Pick old files**. It never gets your whole Drive.
- The folder on your computer has no sub-folders: a file from a folder upload shows as `photos∕cat.png` (a look-alike slash). Windows only accepts the folder over https.
- Signing out ends your sessions on every device.
- Updating an older install runs one small database change (`pnpm db:deploy`; Docker does it by itself).
- A lost passphrase cannot be recovered by anyone.

## Built with

React, TypeScript and Tailwind for the page. Express, Prisma and PostgreSQL (plain SQL where locking matters) for the server. Docker for deployment, GitHub Actions for checks.

```
apps/web            the page
apps/api            the server: choosing drives, uploads, WebDAV, repair
packages/database   tables and migrations
packages/shared     types used by both
```

The tests run against a real PostgreSQL. Use an empty database, never one with your data:

```bash
DATABASE_URL=postgresql://user:password@localhost:5432/ucss_test pnpm db:deploy
DATABASE_URL=postgresql://user:password@localhost:5432/ucss_test pnpm --filter @ucss/api test
```

[Report a security problem](SECURITY.md) · [Contribute](CONTRIBUTING.md) · [Contact](mailto:spswork01@gmail.com) · MIT © Shaurya Pratap Singh
