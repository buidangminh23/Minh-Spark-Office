# Security principles: Office 23

Access rules live in `firestore.rules`; web headers and CSP in `vercel.json` and `src-tauri/tauri.conf.json`. Read them instead of relying on this summary.

## Data handled

- User documents, their version history and account profile from Google sign-in (README).
- Signed-in data is kept in IndexedDB per user ID and in owner-only Firestore records, with an outbox and conflict copies (README).
- Local data is not encrypted against other users of the same operating system profile; export a backup before clearing it (README).

## Secrets, by name only

- Public client configuration: the four `VITE_FIREBASE_*` variables (README).
- Never put a Google client secret or a Firebase Admin key in a `VITE_*` variable (README).
- Worker secrets: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_PROJECT_ID`, `RESEND_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` (README).
- The updater private key is kept outside the repository. Never commit or print it (README).
- `.env*` files stay out of git, except `.env.example` (.gitignore).

## Auth and permissions

- Google sign-in requests standard identity scopes only (README).
- Desktop sign-in uses the system browser, an expiring one-time loopback callback, origin and host checks, POST-only credentials and a six-digit pairing code (README, CHANGELOG).
- Firestore rules require the signed-in UID to match and reject public or cross-account access (README, firestore.rules).
- Desktop login records expire within 15 minutes and cannot be listed or updated; invites last at most 7 days and an inviter cannot grant a role at or above their own (firestore.rules).
- The native queue accepts only paths provided by the operating system and bounds file sizes (README).
- Desktop windows keep the narrow Tauri capability set in `src-tauri/capabilities/`.
- Server side: secrets stay on the server, access is checked on the server, login and AI calls are rate limited with a spending cap, inputs and uploads are validated, logs hold no personal data.
- Strict CSP, avoiding `unsafe-eval` and `unsafe-inline` where possible; no secrets in the bundle; no high or critical findings in `npm audit` or `cargo audit`.

## Backup and restore

- Backups include file content and history. Import validates before writing and preserves IDs (README).
- A tested restore is part of the pre-launch checklist.
- The native import only reads IndexedDB and never changes or deletes it; a failed import keeps the app working as before (docs/native-home/contract.md, feature branch).

## Release signing

- Update packages are signed and verified before install; versions are bound into the signed payload (README).
- Use the existing updater key. Never generate a replacement, because installed apps would stop accepting updates.
- Publish SHA-256 sums with downloads, and verify the live files and signatures after deploy.
- The macOS installer verifies checksum, bundle identifier, version and code signature and rolls back on failure (README).
- Windows publisher signing needs a certificate that the project may not have; update signatures do not replace it (README).
- On a failed update, keep the old version.

## What an agent must never do

- Commit, print or replace signing keys.
- Deploy from a working directory holding unfinished changes; deploy a clean, tested commit (README).
- Use `git add -A`; stage exact paths.
- Copy anything other than the `VITE_FIREBASE_*` lines from a local env file into a new worktree.
- Build a desktop release without the four `VITE_FIREBASE_*` values, which would ship without sign-in.
- Kill processes by name during install tests; only stop a process the agent itself started.
