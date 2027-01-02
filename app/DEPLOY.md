# Deploy Prepdeck for an owner and invited users

The Cloudflare Worker hosts sign-in, study data, grading and the Rust/WebAssembly interface on one dedicated origin. GitHub Pages can link to that origin. The Windows copy uses its own local SQLite profile.

| Destination | What belongs there |
| --- | --- |
| Cloudflare Worker | `src/worker.js` and the private `dist/` build, including questions, answers and diagrams |
| Cloudflare D1 | Attempts, scores, preferences, bookmarks, edits, uploaded images and temporary sign-in records |
| GitHub Pages (optional) | Only the contents of `.local/pages/`, including the public Worker address |

**Deploying the Worker uploads the course materials to Cloudflare.** Confirm you can host them there. Keep the bank, PDFs, `dist/`, the rest of `.local/`, secrets, progress files and database backups out of public Git history. Leave `assets.run_worker_first` enabled in `wrangler.jsonc` so [private asset requests pass through authentication](https://developers.cloudflare.com/workers/static-assets/binding/).

## 1. Prepare the app

Use PowerShell in the folder containing `package.json`, with Node.js 24 or later. Keep **Mock Test Bank** beside the app folder, or set `.local/bank-path.txt` to its absolute path. The bank needs `catalog.json`, `questions/`, `solutions/` and `images/`.

**Skip the Rust rebuild for the prebuilt app.** It includes `web/prepdeck.js` and `web/prepdeck_bg.wasm`. To rebuild from source, install Rust, run `rustup target add wasm32-unknown-unknown`, and install the matching CLI with `cargo install wasm-bindgen-cli --version 0.2.132 --locked`. Put `wasm-bindgen` on PATH or set `$env:WASM_BINDGEN` to the executable, then run `npm.cmd run build:rust`.

Run these checks for both deployment options.

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run build
```

Stop on any failure. The last command creates the Worker build in `dist/`. Never publish this folder to Pages.

## 2. Set up Cloudflare and D1

```powershell
npx.cmd wrangler login
npx.cmd wrangler whoami
```

Check the account and Worker name before deploying. The default Worker and database are both named `quiz-study`. For a **new database only**, run `npx.cmd wrangler d1 create quiz-study --update-config=false`. Find the UUID of an existing database with `npx.cmd wrangler d1 list`.

Keep `wrangler.jsonc` as the shareable template. On a new installation create the local settings file once.

```powershell
New-Item -ItemType Directory -Path .local -Force | Out-Null
if (-not (Test-Path -LiteralPath .local/.env)) {
  Copy-Item -LiteralPath env.example -Destination .local/.env
}
```

Edit `.local/.env` on this machine. A matching environment variable overrides the file. A command-line `--api` or `--bank` overrides the corresponding setting. `--demo` always runs a local preview.

| Setting | Purpose |
| --- | --- |
| `PREPDECK_D1_ID` | UUID of the existing D1 database. Required for the cloud deployment. |
| `PREPDECK_PUBLIC_ORIGIN` | Public HTTPS Worker origin with no path, credentials or query string. The Pages launcher publishes this address. |
| `PREPDECK_BANK_DIR` | Optional absolute path to the private question bank. Leave blank to use `.local/bank-path.txt` or the adjacent bank folder. |

`npm.cmd run config:cloud` validates the UUID and creates `.local/cloud/wrangler.jsonc`. It leaves the source template unchanged. Keep the entire `.local` folder private, including this file, local settings, study data and backups. Regenerate the config before using Wrangler after a settings change. Run `npm.cmd run check:cloud` after building to check the Worker bundle without publishing it.

For an existing installation, reuse its UUID and export a backup first. Apply [all pending migrations](https://developers.cloudflare.com/d1/reference/migrations/), including `0006.sql` for session revocation and `0007.sql` for roles. Deploy the new Worker after migration. Migration 0007 adds two fields without rewriting an existing login, invitation, assignment or score. Existing invited accounts remain regular users.

```powershell
npm.cmd run check:cloud
npx.cmd wrangler d1 migrations apply quiz-study --remote --config .local/cloud/wrangler.jsonc
npx.cmd wrangler d1 migrations list quiz-study --remote --config .local/cloud/wrangler.jsonc
npm.cmd run deploy
```

Save the printed HTTPS origin, for example `https://quiz-study.example.workers.dev`. Replace all example addresses with your actual ones. The sign-in screen is public. The Worker blocks the bank and results until configured and authenticated.

## 3. Configure owner-only GitHub sign-in

[Register a dedicated GitHub OAuth app](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app). Use the Worker origin as the homepage and the Worker origin plus `/auth/callback` as the authorization callback, **even when you use Pages**. Generate a client secret. The Worker requests [no additional OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) and reads the public profile to verify your numeric ID. It needs no repository or email permissions.

For local Worker experiments, copy `.dev.vars.example` to `.dev.vars` beside the source template and use separate test credentials. Keep production credentials in [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/). The project’s `.local/.env` supplies build settings only. No signing key, OAuth client secret or owner credential belongs there.

Enter the client ID and secret at the corresponding [Wrangler prompts](https://developers.cloudflare.com/workers/wrangler/commands/workers/). For `GITHUB_OWNER_ID`, use the numeric `id` from `https://api.github.com/users/YOUR_LOGIN`. For `SESSION_SECRET`, generate 64 random hexadecimal characters using a password manager. For `APP_ORIGIN`, enter the Worker HTTPS origin without a trailing slash.

```powershell
npx.cmd wrangler secret put GITHUB_CLIENT_ID
npx.cmd wrangler secret put GITHUB_CLIENT_SECRET
npx.cmd wrangler secret put GITHUB_OWNER_ID
npx.cmd wrangler secret put SESSION_SECRET
npx.cmd wrangler secret put APP_ORIGIN
```

Open the Worker URL with `#owner` to sign in as the owner. Leave `PAGES_URL` unset. Keep `PREPDECK_DIRECT_ONLY` set to the string `true` in the Worker configuration. This also disables access from a previously configured separate frontend.

### Sessions

All sign-in methods use a secure HTTP-only cookie with a four-hour lifetime on the Worker. D1 stores only a session digest and its expiry for revocation. The app locks the display on expiry and before attempting to sign out. If a network failure interrupts sign-out, reconnect and retry before leaving a shared device. Unsynced drafts are specific to the account and browser profile. Use a private browser profile for study.

### Optional owner password

Apply migration 0004 before deploying this version. The new table starts empty and stays outside the progress API and exports. The owner can add, rotate or disable a password in **Settings → Owner sign-in** within ten minutes of GitHub sign-in. There is no default password or public registration. The URL fragment `#admin` opens these settings.

The browser uses PBKDF2-HMAC-SHA256 with a random salt and 600,000 iterations. Treat the derived proof as a credential. Use HTTPS and keep request bodies out of logs. D1 stores a keyed verifier with a key derived from the Worker session secret. After rotating that secret, sign in with GitHub and set a new password. Password sessions last four hours and are checked against the current credential revision. Five failed attempts in a five-minute window pause password sign-in until the window ends. GitHub stays available.

### Invited accounts

The private build generates the diagram access index and grading data under `dist/bank/`. Keep them under Worker control. Each invitation works once and expires in 48 hours. Keep request bodies and links out of logs. Changing the session secret also requires resetting passwords.

Keep the owner's numeric GitHub ID stable. The owner controls roles in **Users → Access**. Review the [permissions and their scope](README.md#users-and-access) before delegating account resets or full-library editing. A change of access invalidates the affected person's sessions. The Worker checks course membership and verifies submitted scores. The Windows launcher continues to use one offline profile.

## 4. Publish the optional GitHub Pages launcher

1. Run `npm.cmd run build:pages` after setting `PREPDECK_PUBLIC_ORIGIN`, or supply the address with `npm.cmd run build:pages -- --api https://quiz-study.example.workers.dev`. HTTPS is required. Keep the OAuth callback and `APP_ORIGIN` on the Worker.
2. Inspect `.local/pages/` before publication. Only public assets and the launcher belong there. Keep the private bank, database, grading keys, secrets, exports, dependencies and build directories out of Git.
3. Copy the contents of `.local/pages/` to the Pages repository root. Keep sanitized source under `app/` and exclude it in `_config.yml`. In GitHub Pages settings, select deployment from `main` and `/(root)`.
4. The launcher opens the configured Worker for sign-in and does not accept a custom destination. It forwards only the owner, user, directory and owner preferences screens. It discards incoming query parameters and removes the old tab's sign-in credentials. Do not forward invitation links through Pages.

For a **local path check only**, run `npm.cmd run build:pages -- --demo` and then `node --no-warnings scripts/local.mjs --pages-preview --port 18848`. Visit `http://127.0.0.1:18848/prepdeck/` and press Ctrl+C in the terminal to stop. This uses the local SQLite profile. Rebuild with `--api` before publishing.

## 5. Verify deployment and transfer progress

- In a signed-out private window, open the Worker’s `/bank/catalog.json` and `/api/state` directly. Both should return HTTP 401. A wrong GitHub account must be denied.
- Check the Pages link opens the Worker origin before sign-in. Sign out from a test account and confirm the protected screens disappear. Verify the Worker serves `prepdeck_bg.wasm` as `application/wasm`.
- To transfer local work, use **Settings → Export progress** locally, then **Settings → Restore progress** once on the hosted app using the same bank. Existing records are kept. Check skipped records. The local profile remains separate.
- Complete a quiz, bookmark a question and reopen its explanation and diagram. Wait for **Synced**, then sign in on a second device and verify the score in **History**. Test resuming a timed mock before its deadline.

## Backups and updates

Keep the original bank and a private progress export. The app's 128 MiB backup limit includes uploaded images. For a complete D1 backup, use [Wrangler's D1 export](https://developers.cloudflare.com/workers/wrangler/commands/d1/) with a new private destination outside the repository.

```powershell
$Backup = Join-Path $env:LOCALAPPDATA "Prepdeck-$(Get-Date -Format yyyyMMdd-HHmmss).sql"
npm.cmd run config:cloud
npx.cmd wrangler d1 export quiz-study --remote --config .local/cloud/wrangler.jsonc --output "$Backup"
```

On updates, repeat the build, migration and deployment checks with the same D1 UUID. Republish the Pages output if the frontend or Worker origin changed. Monitor [Worker requests](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) as usage grows.

