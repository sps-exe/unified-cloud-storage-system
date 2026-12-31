# Security Policy — Unified Cloud Storage System (UCSS)

Security and zero-leakage token hygiene are core architectural pillars of the Unified Cloud Storage System.

---

## 🔒 Security Architecture Highlights

### Sessions
- Signing out revokes every refresh token of the account (a version number checked on each refresh). Access tokens already handed out last at most 15 minutes.

### 1. Zero-Plaintext OAuth Tokens (AES-256-GCM)
- All Google OAuth 2.0 refresh tokens stored in the `drive_accounts` table are encrypted at rest using **AES-256-GCM**.
- Each encryption operation generates a cryptographically random **12-byte initialization vector (IV)** and computes a **16-byte authentication tag**.
- The encrypted payload format is stored as:
  ```
  iv:authTag:ciphertext (hex-encoded)
  ```
- Plaintext refresh tokens are deciphered strictly in-memory during transient Google Drive API calls and are permanently redacted from application logs via Pino redact filters:
  Login headers, cookies, link tokens and share-link addresses are left out of the logs.

### 2. OAuth 2.0 Scope
- Connecting asks only for `drive.file`: the files UCSS itself creates.
- Older files are reached only if the person picks them in Google's own window (**Pick old files**). They can be moved to Trash, never permanently deleted. Full `drive` access is not asked for, so a stolen key cannot reach the rest of a Drive.
- Disconnecting revokes the grant at Google and erases the stored token.

### 3. Google connection tied to one browser
- Starting a connection sets a random one-time value in an HttpOnly cookie. The same value travels, encrypted together with the user's ID and the time, in the OAuth `state`.
- `/api/oauth/google/callback` only goes on when both match and the state is under 10 minutes old. A connect link opened in someone else's browser is refused, so nobody can be tricked into adding their Drive to another person's pool.

### 4. Row-Level Tenant Isolation & Advisory Locks
- Every database query enforces strict tenant isolation:
  ```sql
  WHERE user_id = ${userId}::uuid
  ```
- Storage allocations acquire transaction-scoped advisory locks:
  ```sql
  SELECT pg_advisory_xact_lock(hashtext('alloc_' || account_id::text));
  ```
- Two uploads at the same moment can never be promised the same space.

### 5. Uploaded files cannot run scripts
- File contents are served with `Content-Security-Policy: sandbox` and `nosniff`, so an uploaded web page opened by its link cannot use the viewer's login.

### 6. Limits against flooding
- Sign-in: 30 wrong tries per 15 minutes per visitor. Mounted drive: 300 wrong passwords per 15 minutes.
- At one moment: 40 sign-ins, 20 uploads (6 per person) and 20 folder listings. More get "busy, try again".
- Failed uploads are forgotten after a day, log lines after 90 days. Set `TRUST_PROXY` to the real number of proxies, or the limits count the proxy instead of the visitor.
- No upload is accepted before a drive is connected, and an upload form may carry only a few small fields.

### 7. Sample mode
- Off unless `SAMPLE_MODE=true`. Sample users have no password, cannot connect a real Google account, may upload 25 MB per file, and are deleted after 6 hours or at a restart. At most 40 exist at once, and their files together stay under 500 MB.

---

## 🧭 If someone has read all the code

This repository is public, so assume an attacker knows every line. Nothing here is protected by being hidden. What protects a running server is what is **not** in the code:

| Secret | Where it lives | If it leaks |
| :--- | :--- | :--- |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | server environment | Anyone can sign in as anyone. Set new values: every session and share link dies. |
| `TOKEN_ENCRYPTION_KEY` | server environment | Opens the stored Drive keys, if the database leaked too. Set a new one: everyone connects their drives again. |
| `GOOGLE_CLIENT_SECRET` | server environment | Reset it in Google Cloud Console. |
| `DATABASE_URL` | server environment | Shows emails and file names; passwords are bcrypt hashes and Drive keys are encrypted. Reset the database password. |

**The real targets are the accounts that hold these:** the hosting dashboard, GitHub, Google and the database host. Turn on two-step sign-in on all four. Anyone inside the hosting account has every secret at once.

**If you think you were broken into**
1. Suspend the service.
2. At [myaccount.google.com/permissions](https://myaccount.google.com/permissions), remove UCSS for every connected Google account. This ends its Drive access even if the keys were copied.
3. Set new values for all the secrets above, then deploy.

**If UCSS itself dies, your files do not.** They are ordinary files in the `_UCSS_ROOT_` folder of each Google Drive.

**Known limits:** share links work for anyone who has them until they expire or you stop sharing. Anyone can try sample mode. With `ALLOW_REGISTRATION=true` strangers can create logins; set it to `false` once yours exists. Sign-in limits are per visitor, not per account, so a guesser with many addresses is slowed only by the password rules.

---

## 🛡️ Supported Versions

| Version | Supported          |
| :---    | :---               |
| 1.0.x   | :white_check_mark: |
| < 1.0   | :x:                |

---

## 🚨 Reporting a Vulnerability

If you discover a security vulnerability within UCSS, **do not open a public GitHub issue**.

Report it through GitHub: the repository's **Security** tab, then **Report a vulnerability**.

### What to Include in Your Report
1. Description of the vulnerability and its potential impact.
2. Step-by-step reproduction instructions or proof-of-concept script.
3. Affected components, routes, or files.

### Response Commitment
- **Initial Response:** Within 48 hours of report receipt.
- **Triage & Patch:** We commit to releasing a patched version within 7 business days for verified high-severity issues.
