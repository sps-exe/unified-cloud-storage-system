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
  ```typescript
  redact: ['req.headers.authorization', 'req.headers.cookie']
  ```

### 2. OAuth 2.0 Scope
- Connecting asks only for `drive.file`: the files UCSS itself creates.
- Full `drive` access is asked for one account at a time, when the person presses **Show my old files**. It is needed to list what was already there and move chosen files to Trash (never permanent delete). For those accounts, a stolen database plus encryption key would reach the whole Drive.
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

### 6. Sample mode
- Off unless `SAMPLE_MODE=true`. Sample users have no password, cannot connect a real Google account, may upload 25 MB per file, and are deleted after 6 hours or at a restart. At most 40 exist at once.

---

## 🛡️ Supported Versions

| Version | Supported          |
| :---    | :---               |
| 1.0.x   | :white_check_mark: |
| < 1.0   | :x:                |

---

## 🚨 Reporting a Vulnerability

If you discover a security vulnerability within UCSS, **do not open a public GitHub issue**.

Please report security vulnerabilities directly to:
**shaurya@ucss.dev** (or via private GitHub Vulnerability Reporting)

### What to Include in Your Report
1. Description of the vulnerability and its potential impact.
2. Step-by-step reproduction instructions or proof-of-concept script.
3. Affected components, routes, or files.

### Response Commitment
- **Initial Response:** Within 48 hours of report receipt.
- **Triage & Patch:** We commit to releasing a patched version within 7 business days for verified high-severity issues.
