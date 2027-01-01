# Deploy Prepdeck for one GitHub account

A Cloudflare Worker can serve the entire app. To use a **GitHub Pages address**, deploy the same Worker first, then publish the Rust/WebAssembly frontend separately in step 4. Both addresses use the same private bank and D1 progress database. The local Windows app keeps a separate SQLite profile.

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

Check the account and Worker name in `wrangler.jsonc` before deploying. The default Worker and database are both named `quiz-study`. For a **new database only**, run `npx.cmd wrangler d1 create quiz-study --update-config=false`. Replace `REPLACE_WITH_D1_DATABASE_ID` in `wrangler.jsonc` with the database UUID. Keep the binding named `DB`.

For an existing installation, reuse its UUID and export a backup first. Apply [all pending migrations](https://developers.cloudflare.com/d1/reference/migrations/), including `0001.sql` for records and history, `0002.sql` for Pages sign-in tickets, `0003.sql` for conditional sync, `0004.sql` for administrator credentials and `0005.sql` for students. Confirm none remain before deploying.

```powershell
npx.cmd wrangler d1 migrations apply quiz-study --remote
npx.cmd wrangler d1 migrations list quiz-study --remote
npx.cmd wrangler deploy
```

Save the printed HTTPS origin, for example `https://quiz-study.example.workers.dev`. Replace all example addresses with your actual ones. The sign-in screen is public. The Worker blocks the bank and results until configured and authenticated.

## 3. Configure owner-only GitHub sign-in

[Register a dedicated GitHub OAuth app](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app). Use the Worker origin as the homepage and the Worker origin plus `/auth/callback` as the authorization callback, **even when you use Pages**. Generate a client secret. The Worker requests [no additional OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) and reads the public profile to verify your numeric ID. It needs no repository or email permissions.

Enter the client ID and secret at the corresponding [Wrangler prompts](https://developers.cloudflare.com/workers/wrangler/commands/workers/). For `GITHUB_OWNER_ID`, use the numeric `id` from `https://api.github.com/users/YOUR_LOGIN`. For `SESSION_SECRET`, generate 64 random hexadecimal characters using a password manager. For `APP_ORIGIN`, enter the Worker HTTPS origin without a trailing slash.

```powershell
npx.cmd wrangler secret put GITHUB_CLIENT_ID
npx.cmd wrangler secret put GITHUB_CLIENT_SECRET
npx.cmd wrangler secret put GITHUB_OWNER_ID
npx.cmd wrangler secret put SESSION_SECRET
npx.cmd wrangler secret put APP_ORIGIN
```

Open the Worker URL and sign in. For Worker-only hosting, leave `PAGES_URL` unset and continue to step 5.

### Optional admin password

Apply migration 0004 before deploying this version. The new table starts empty and stays outside the progress API and exports. The owner can add, rotate or disable a password in **Settings → Admin sign-in** within ten minutes of GitHub sign-in. There is no default password or public registration. The URL fragment `#admin` opens these settings.

The browser uses PBKDF2-HMAC-SHA256 with a random salt and 600,000 iterations. Treat the derived proof as a credential. Use HTTPS and keep request bodies out of logs. D1 stores a keyed verifier with a key derived from the Worker session secret. After rotating that secret, sign in with GitHub and set a new password. Password sessions last four hours and are checked against the current credential revision. Five failed attempts in a five-minute window pause password sign-in until the window ends. GitHub stays available.

### Student accounts

Apply migration 0005 after 0004. Run the private build to generate the diagram access index. Keep the entire bank, including that index, outside the Pages deployment. The administrator can create invitations from either site. Student sign-in and invitation redemption use the HTTPS Worker origin directly. Each link works once and expires in 48 hours. The database stores a digest of the link and a keyed password verifier. Keep request bodies and invite links out of logs. Changes to the session secret require password resets for the administrator and students.

Student accounts only have read access to assigned courses. Keep the owner's numeric GitHub ID stable. Changes to account access revoke existing sessions. The local launcher continues to use a single offline learner.

## 4. Publish the optional GitHub Pages frontend

**Trust the entire Pages origin.** The Worker redirects sign-ins to one exact URL, but browser storage and cross-origin permissions use the [origin](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy). For example, `https://OWNER.github.io/prepdeck/` and `https://OWNER.github.io/other/` share an origin. Scripts from another project there could access sensitive app data. Use a dedicated [verified custom domain](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/verifying-your-custom-domain-for-github-pages) or a host where you trust every project, script and publisher. Otherwise use the Worker directly.

1. Build the public client with the **Worker origin**. The builder accepts HTTPS without credentials, paths, queries or fragments.

   ```powershell
   npm.cmd run build:pages -- --api https://quiz-study.example.workers.dev
   Get-ChildItem -Force .local\pages
   ```

2. Check the public asset allowlist in `scripts/assets.mjs` and `scripts/build-pages.mjs`. It covers the HTML, CSS, manifest, fonts, four icons/illustrations, browser modules, `prepdeck.js`, `prepdeck_bg.wasm` and generated `client-config.js`. The generated file contains only the public Worker origin. There should be no subfolders, course JSON, secrets or SQLite files.
3. Copy **the contents of `.local/pages/`** into the root of the Pages repository. When keeping source in the same repository, keep the sanitized source tree in `app/`. Exclude private data, config values, secrets, local folders, build folders and dependencies from Git. Commit and push those files to `main`. In **Settings → Pages → Build and deployment**, choose [Deploy from a branch](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site), `main` and `/(root)`. Save and wait for the deployment. A private repository alone does not guarantee a private site.
4. In the original app folder, run `npx.cmd wrangler secret put PAGES_URL`. Enter the exact final HTTPS app URL, including the project path and trailing slash, for example `https://OWNER.github.io/prepdeck/`. Use a different origin from the Worker. Leave `APP_ORIGIN` and the OAuth callback pointing to the Worker.

Sign in from the Pages URL in a single tab. After GitHub verifies the owner, the Worker sends a single-use ticket to that exact URL. The initiating tab has 90 seconds to redeem it. The app keeps a four-hour session token in [tab storage](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage). The direct Worker site uses a separate seven-day cookie. Signing out of Pages clears the current tab's token.

For a **local path check only**, run `npm.cmd run build:pages -- --demo` and then `node --no-warnings scripts/local.mjs --pages-preview --port 18848`. Visit `http://127.0.0.1:18848/prepdeck/` and press Ctrl+C in the terminal to stop. This uses the local SQLite profile. Rebuild with `--api` before publishing.

## 5. Verify deployment and transfer progress

- In a signed-out private window, open the Worker’s `/bank/catalog.json` and `/api/state` directly. Both should return HTTP 401. A wrong GitHub account must be denied.
- On Pages, confirm `prepdeck_bg.wasm` loads as `application/wasm`, no bank files are hosted there, and the login returns to the correct project directory. If sign-in loops, check `PAGES_URL`, the generated Worker address, the callback and pending migrations.
- To transfer local work, use **Settings → Export progress** locally, then **Settings → Restore progress** once on the hosted app using the same bank. Existing records are kept. Check skipped records. The local profile remains separate.
- Complete a quiz, bookmark a question and reopen its explanation and diagram. Wait for **Synced**, then sign in on a second device and verify the score in **History**. Test resuming a timed mock before its deadline.

## Backups and updates

Keep the original bank and a private progress export. The app's 128 MiB backup limit includes uploaded images. For a complete D1 backup, use [Wrangler's D1 export](https://developers.cloudflare.com/workers/wrangler/commands/d1/) with a new private destination outside the repository.

```powershell
$Backup = Join-Path $env:LOCALAPPDATA "Prepdeck-$(Get-Date -Format yyyyMMdd-HHmmss).sql"
npx.cmd wrangler d1 export quiz-study --remote --output "$Backup"
```

On updates, repeat the build, migration and deployment checks with the same D1 UUID. Republish the Pages output if the frontend or Worker origin changed. Monitor [Worker requests](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) as usage grows.

