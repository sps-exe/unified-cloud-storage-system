# UCSS: many drives, one place

**Try it live: https://ucss-api-gcou.onrender.com** (press "Try it with pretend drives". It runs on a free host, so the first visit can take a minute to wake.)

UCSS (Unified Cloud Storage System) joins the free space of several Google Drive accounts into one place for your files. You add a file, and UCSS puts it on the drive with the most room. One search box finds it again, whichever account it is on.

![The UCSS dashboard. Files are containers, drives are ships, and a crane has just put a container on one of them.](docs/ucss.png)

The harbour on the page is not decoration. The crane goes where the server decided, and a sentence under it says which drive and why. Each file is a container in the colour of its kind, brown containers are everything else on the drive, striped ones are space being held, the dashed line is the part kept empty, and the red flag marks the drive that gets the next file.

## What it does

- **Picks the drive for you.** The one with the most room gets the file. You can also choose one yourself.
- **Searches, sorts and filters every drive at once.** By name, kind, drive, date or size.
- **Shows files without downloading them.** Images, PDF, text, and video or audio you can jump around in.
- **Opens as a folder on your computer** (WebDAV), in Finder, File Explorer or Linux.
- **Locks private files in your browser** with a passphrase, before they are uploaded.
- **Lets you stop an upload.** Stop means nothing is kept; if it was too late, it says so.
- **Repairs itself.** Space held by an upload that broke is found and given back.
- **Works for several people.** Everyone has their own drives and files.
- **Shares a file by link.** Anyone with the link can download it, for 7 days (1 hour in sample mode). Stop sharing switches it off.
- **Folders and selecting.** Uploaded folders open as folders, and several files can be downloaded or deleted at once.
- **Explains itself.** After every action: what happened, why, and what you would face without it.

[How it works, in plain language](docs/HOW-IT-WORKS.md)

## Try it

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
| `TRUST_PROXY` | How many proxies stand in front of the server: `1` for nginx or Railway, `3` on Render. Too low and all visitors share one rate limit, too high and a visitor can fake their address. |
| `MAX_UPLOAD_BYTES` | The biggest single file. 2 GB by default. |
| `RECONCILE_INTERVAL_MINUTES` | How often the repair runs. 10 by default. |

## Good to know

- **A file is never cut into pieces.** It has to fit on one drive. In return it stays a normal file in your own Google Drive, in a folder called `_UCSS_ROOT_`.
- **It is not a backup.** Each file is stored once.
- **Deleting is final.** Files skip the Google bin, because the bin still uses space.
- **Clean up** lists what you already own in each drive, biggest first, finds duplicates across drives, and moves what you pick to Google's Trash. UCSS only ever asks for `drive.file`: the files it creates, plus older ones you choose in Google's own window with **Pick old files**. It never gets your whole Drive.
- The folder on your computer has no sub-folders: a file from a folder upload shows as `photos∕cat.png` (a look-alike slash). Windows only accepts the folder over https.
- Signing out ends your sessions on every device.
- Updating an older install runs one small database change (`pnpm db:deploy`; Docker does it by itself).
- A lost passphrase cannot be recovered by anyone.

## Built with

React, TypeScript and Tailwind for the page. Express and PostgreSQL, mostly plain SQL, for the server.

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

[Report a security problem](SECURITY.md) · [Contribute](CONTRIBUTING.md) · MIT © Shaurya Pratap Singh
