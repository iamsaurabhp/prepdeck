# Deploy Prepdeck on Cloudflare

One Cloudflare Worker serves the interface, sign-in, grading API and private bank at one HTTPS address. D1 stores accounts, attempts, scores, settings, bookmarks, edits and uploaded images. GitHub OAuth verifies the owner. The Windows copy has its own SQLite profile.

**Deploying uploads the bank to Cloudflare.** Confirm you have permission to host it. Keep the bank, PDFs, `dist/`, `.local/`, credentials, exports and database backups out of public Git history. Keep [`assets.run_worker_first` enabled](https://developers.cloudflare.com/workers/static-assets/binding/) for private asset checks, preview URLs disabled and `PREPDECK_DIRECT_ONLY` set to the string `"true"` for same-origin sign-in.

## 1. Prepare the app

Use PowerShell in the folder containing `package.json` with Node.js 24 or later. Put **Mock Test Bank** beside the app folder, or put its absolute path in `.local/bank-path.txt`. The bank needs `catalog.json`, `questions/`, `solutions/` and `images/`.

The compiled Rust interface ships with the app. If you changed the Rust source, follow the [Rust rebuild instructions](README.md#development) first.

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run build
```

Stop if a check fails. The build validates the private bank and writes the Worker assets to `dist/`.

## 2. Set up Cloudflare and D1

```powershell
npx.cmd wrangler login
npx.cmd wrangler whoami
npx.cmd wrangler d1 list
```

Confirm the account and stay on the free plans. The default Worker and database are both named `quiz-study`. Reuse the existing database UUID. **Only for a new database**, run `npx.cmd wrangler d1 create quiz-study --update-config=false` and save its UUID.

Keep `wrangler.jsonc` as the shareable template. Create the machine settings file once.

```powershell
New-Item -ItemType Directory -Path .local -Force | Out-Null
if (-not (Test-Path -LiteralPath .local/.env)) {
  Copy-Item -LiteralPath env.example -Destination .local/.env
}
```

Edit `.local/.env`. Shell environment variables take precedence.

| Setting | Purpose |
| --- | --- |
| `PREPDECK_D1_ID` | Required UUID of the Cloudflare D1 database. |
| `PREPDECK_BANK_DIR` | Optional absolute bank path. Leave blank to use `.local/bank-path.txt` or the adjacent bank folder. |

Run `npm.cmd run check:cloud` after the build. It generates the private configuration at `.local/cloud/wrangler.jsonc` and checks the Worker bundle without publishing. Regenerate the file with `npm.cmd run config:cloud` after changing settings. Use this generated configuration for commands that need the database binding.

**Before an update**, [export the current database](#backups-and-updates). Apply [pending migrations](https://developers.cloudflare.com/d1/reference/migrations/) before deploying. Migration 0006 enables session revocation. Migration 0007 adds roles and preserves existing users, invitations, assignments and scores.

```powershell
npx.cmd wrangler d1 migrations list quiz-study --remote --config .local/cloud/wrangler.jsonc
npx.cmd wrangler d1 migrations apply quiz-study --remote --config .local/cloud/wrangler.jsonc
npx.cmd wrangler d1 migrations list quiz-study --remote --config .local/cloud/wrangler.jsonc
```

Confirm there are no pending migrations, then run `npm.cmd run deploy`. Save the printed HTTPS address. The sign-in screen is public. Private requests require authentication.

## 3. Configure GitHub sign-in for the owner

For a new installation, [register a dedicated GitHub OAuth app](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app). Set the homepage to the Worker origin and the authorization callback to that origin followed by `/auth/callback`. Generate a client secret. The Worker requests [no additional OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) and verifies the owner's numeric GitHub ID. Keep the existing registration and owner ID on updates.

Store production credentials in [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/). For local Worker testing, copy `.dev.vars.example` to `.dev.vars` and use separate test credentials. Reserve `.local/.env` for the two build settings above.

Enter each value at the [Wrangler prompt](https://developers.cloudflare.com/workers/wrangler/commands/workers/). Use the client ID and secret from GitHub. For `GITHUB_OWNER_ID`, use the numeric `id` from `https://api.github.com/users/YOUR_LOGIN`. Generate 64 random hexadecimal characters for `SESSION_SECRET` with a password manager. Set `APP_ORIGIN` to the Worker HTTPS origin without a path or trailing slash.

```powershell
npx.cmd wrangler secret put GITHUB_CLIENT_ID --config .local/cloud/wrangler.jsonc
npx.cmd wrangler secret put GITHUB_CLIENT_SECRET --config .local/cloud/wrangler.jsonc
npx.cmd wrangler secret put GITHUB_OWNER_ID --config .local/cloud/wrangler.jsonc
npx.cmd wrangler secret put SESSION_SECRET --config .local/cloud/wrangler.jsonc
npx.cmd wrangler secret put APP_ORIGIN --config .local/cloud/wrangler.jsonc
```

Open `/#owner` on the Worker and sign in with GitHub. For an optional owner password, open **Settings → Owner sign-in** within ten minutes of GitHub sign-in. The `/#admin` link opens these settings. Rotating `SESSION_SECRET` requires a fresh GitHub sign-in and resetting passwords for the owner and invited accounts.

### Sessions and invited accounts

Sessions use a secure HTTP-only cookie on the Worker and expire after four hours. If sign-out fails, reconnect and retry before leaving a shared device. Unsynced drafts stay in the account's browser profile.

Review [roles and permissions](README.md#users-and-access) before granting access under **Users**. Invitations expire after 48 hours and work once. Send each link privately. Keep invitation links and request bodies out of logs. Returning invitees use `/#student`. Access changes invalidate the affected user's sessions.

## 4. Verify deployment and transfer progress

- Open `/bank/catalog.json` and `/api/state` on the Worker in a signed-out private window. Both should return HTTP 401. A different GitHub account should be denied owner access.
- Check that `/prepdeck_bg.wasm` loads as `application/wasm`. Sign out and check that protected screens disappear.
- To transfer local work, use **Settings → Export progress** locally, then **Settings → Restore progress** on the hosted app with the same bank. Review skipped records. The local profile remains separate.
- Complete a quiz and reopen its explanation and diagram. Wait for **Synced**, sign in on a second device and verify the score in **History**. Resume an unfinished mock before its deadline.

## Backups and updates

Keep the original bank and a private progress export. The 128 MiB progress backup limit includes uploaded images. For a complete database backup, use [D1 export](https://developers.cloudflare.com/workers/wrangler/commands/d1/) with a fresh destination outside the repository.

```powershell
$Backup = Join-Path $env:LOCALAPPDATA "Prepdeck-$(Get-Date -Format yyyyMMdd-HHmmss).sql"
npm.cmd run config:cloud
npx.cmd wrangler d1 export quiz-study --remote --config .local/cloud/wrangler.jsonc --output "$Backup"
```

For updates, reuse the same D1 UUID, repeat the build and migration checks, deploy the Worker and verify it. If the Worker address changes, update the GitHub homepage, OAuth callback and `APP_ORIGIN`. Share the new address with users. Monitor [Worker requests](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/).

