# How UCSS works

## The problem

A free Google account has 15 GB. Many people have three or four accounts, so they have space, but it is split up. They have to remember which account holds which file, search each one separately, and check by hand which one still has room.

UCSS keeps **one list** of all files and lets a small program make the boring choice: which drive takes the next file.

## The parts

```
Your browser ───────┐
Finder / Explorer ──┤──►  UCSS server  ──►  PostgreSQL   (the list, the numbers)
(WebDAV)            ┘          │
                               └──────────►  Google Drive (the files themselves)
```

- **The page** shows the list and the harbour. In the harbour each drive is a ship, each file a container in the colour of its kind, and one crane carries a file while a sentence says where it goes and why.
- **The server** makes every decision.
- **PostgreSQL** remembers who owns what, how full each drive is and which space is being held. No file contents are stored there.
- **Google Drive** holds the files, as normal files, in a folder called `_UCSS_ROOT_`.

## What happens to one file

Say you add `video.mp4`, 2 GB.

**1. Compare.** For every connected drive the server works out:

```
room = size of the drive − used − held for other uploads − kept empty
```

*Kept empty* is 500 MB (or a tenth of a very small drive), because Gmail on that account stops working when the drive is completely full. The drive with the most room wins. If none can take 2 GB, you are told right away, before anything is sent.

**2. Hold the space.** The server adds 2 GB to that drive's *held* number. This happens in one database transaction with the drive's row locked.

*Without it:* two uploads at the same moment both see "3 GB free", both start, and one fails after an hour.

**3. Carry it.** The browser sends the file to the server, which saves it to a temporary file on disk, not in memory. Then it streams it to Google. While it passes, the server computes a SHA-256 fingerprint. When Google is busy, it waits and tries again, four tries in all. Each try carries a hidden tag, so if the file did arrive and only the answer got lost, it is not stored twice.

**4. Confirm.** Google answers with the ID of the new file. In one transaction the server turns *held* into *used* and marks the file as saved. Until that moment the file is not in your list.

**If anything fails**, the held space is given back and a half-finished copy on Google is deleted.

**While bytes are still arriving**, the server keeps the reservation alive, so the repair never takes a slow upload for an abandoned one.

**If you press Stop**, the browser tells the server that you meant it. The server throws the file away even if all of it had arrived, or answers that it was already saved. A connection that merely breaks does not count as Stop.

### Why files are not cut into pieces

UCSS could cut a 20 GB file into three parts on three drives. It does not, on purpose:

- One lost Google account would destroy every file that had a part there.
- The files would be useless without UCSS. Now you can open Google Drive and they are simply there.
- Playing a video from the middle would need several drives at once.

The price is that a file must fit on one drive.

## Finding duplicates

**Clean up** asks every drive for its files. Google gives a fingerprint (checksum) for each, so two files with the same fingerprint are identical, whatever their names or accounts. The oldest is kept and the rest are offered for Google's Trash, where they stay for 30 days.

UCSS only has the `drive.file` permission, so by itself it sees just the files it uploaded. For older ones you press **Pick old files** and choose them in Google's own window. A file someone else shared with you is listed but cannot be binned: only its owner can.

## When many people arrive at once

- Checking a password is slow on purpose, so it runs on a separate thread and the server keeps answering everyone else.
- Only so many sign-ins, uploads and folder listings run at the same moment. The next one is told "busy, try again in a few seconds".
- Uploads are written to disk, never held whole in memory.

## The repair

A laptop closes in the middle of an upload. The server was holding 2 GB and nobody will ever finish. Every 10 minutes (or when you press **Check and repair**) the server:

1. finds uploads that stopped moving and gives their space back,
2. adds up the space that running uploads really need and corrects the *held* number,
3. asks Google how full every drive is, because new emails and photos use the same space.

It uses `FOR UPDATE SKIP LOCKED`: when two repairs run at once, each takes rows the other is not working on, so neither waits.

## Connecting a Google account safely

UCSS never sees your Google password. You sign in at Google, and Google gives the server a **refresh token**, a key to that account's Drive (needed to list and bin files you already had). It is encrypted with AES-256-GCM before it goes into the database.

One attack had to be stopped. An attacker starts "Connect Google Drive" in their own account, copies the Google link and sends it to you. You click, Google asks, you agree, and now **your** Drive is in **their** pool.

So when you press Connect, the server puts a random number in a cookie in your browser and the same number, encrypted, in the link. When Google sends you back, both must match. A stolen link opened in another browser has no cookie, so it is refused.

## Signing in and out

Signing in gives the page a short-lived access token (15 minutes) and a longer refresh token. The refresh token carries a number that is also stored with your account. Signing out raises the number, so every refresh token made before stops working, on all your devices.

## Locked files

With **Lock before it leaves this computer**, the browser turns your passphrase into a key (PBKDF2, 600,000 rounds, which makes guessing slow) and scrambles the file with AES-256-GCM. The server and Google only get scrambled bytes. To open it, the browser fetches them and unlocks them in memory. The passphrase is never sent, so nobody can reset it.

## The folder on your computer

Finder and File Explorer speak **WebDAV**, which is HTTP with a few extra commands: `PROPFIND` lists files, `PUT` saves one, `MOVE` renames one. UCSS answers these, and `PUT` uses the same steps 1 to 4. Saving over a file stores the new copy first and deletes the old one after, so a broken save never costs you the old version.

The folder is flat. A name such as `photos/cat.png` from a folder upload is shown with a look-alike slash, and turned back when it is saved. Two files may share a name on the web; the folder shows the newest. When you delete that one there, the older one is renamed to `name (2)`, so it neither disappears nor seems to come back.

## Sample mode

The sample gives you a throwaway user and three pretend drives of 30 MB. A small stand-in answers the few questions UCSS asks Google, using a folder on the server. Everything above it is the same code as for real drives. That is why you can fill a drive, break it on purpose, leave an upload hanging and watch UCSS deal with it.

## Where to look in the code

| Question | File |
|---|---|
| How is a drive chosen and its space held? | `apps/api/src/services/allocation.service.ts` |
| What are the steps of an upload? | `apps/api/src/services/upload.service.ts` |
| How does it talk to Google and retry? | `apps/api/src/services/google-drive.service.ts` |
| How does the repair work? | `apps/api/src/services/reconciliation.service.ts` |
| How does the network folder work? | `apps/api/src/routes/webdav.ts` |
| What are the pretend drives? | `apps/api/src/lib/sample-drive.ts` |
| How does the crane move? | `apps/web/src/components/Harbour.tsx` |
| Which bugs were found and proven? | `apps/api/src/__tests__/hardening.test.ts`, `bughunt.test.ts` |

## Questions you may get in an interview

**What was the hardest part?**
Keeping the numbers right when things happen at the same time or stop halfway. That is why space is held first, one transaction confirms it, and a repair fixes what a crash left behind.

**How do you stop two uploads from taking the same space?**
The query that picks a drive locks its row (`SELECT … FOR UPDATE`). A second upload waits, sees the new numbers and picks again. A test starts two at once and checks that they end up on different drives.

**Why hold space instead of just checking the free space?**
Checking and using are two moments. Something can change in between. Holding makes them one.

**What if the server crashes after Google has the file but before the database knows?**
The file is not in your list, and the repair gives the held space back after 30 minutes. The copy on Google stays behind as an orphan. UCSS does not hunt for orphans yet. With the hidden tag on every upload it could.

**What if Google says the drive is full although UCSS thought it was not?**
The upload fails with a clear message, the held space is freed and UCSS asks Google for the real number, so the next try picks another drive.

**How does jumping to the middle of a video work?**
The browser asks for a range of bytes. UCSS passes that range on to Google and answers with `206 Partial Content`. Nothing before that point is fetched.

**Why does a video link have its own token?**
A `<video>` tag cannot send a login header, so the token has to be in the address, and addresses end up in logs and history. That token opens one file only and runs out after 6 hours.

**How do you keep users apart?**
Every query includes the user's ID. A test signs up two people and lets one try to read, rename, delete and link the files of the other. Every answer is "not found", so you cannot even learn that a file exists.

**Can somebody upload a web page that attacks others?**
Uploaded files are sent with `Content-Security-Policy: sandbox`, so a page opened from its link cannot run scripts or read anyone's login.

**Why plain SQL and not only an ORM?**
Row locks, `SKIP LOCKED` and counting the total in the same query as the page of results are easier to write, read and check in SQL.

**What would you improve next?**
Resumable uploads, so a broken 2 GB upload continues instead of starting again. Then real sub-folders, moving a file between drives, and finding orphans.
