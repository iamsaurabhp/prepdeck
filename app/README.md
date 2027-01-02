# Prepdeck

Prepdeck is an invite-only study app. The cloud version uses Cloudflare D1, a single owner and separate accounts for invited users. The Windows version runs offline and shares one local SQLite profile between browsers on the same PC.

## Open the app

Double-click **Start Quiz.cmd**. It opens [Prepdeck on this computer](http://127.0.0.1:8773/). Use **Stop Quiz.cmd** to shut down the local server. These commands need Node.js 24 or later. The local version uses only built-in Node features.

The installed copy uses the folder recorded in `.local/bank-path.txt`. Keep the original **Mock Test Bank** folder intact. For a portable copy, extract both archives so that the folders **Prepdeck** and **Mock Test Bank** are siblings. The app expects `catalog.json`, `questions`, `solutions` and `images` inside the bank. The PDFs and bank.sqlite are separate resources.

## Online sign-in

Bookmark the Cloudflare Worker address on each device. The owner opens `/#owner` on that address and signs in with the configured GitHub account. Invited users follow their private invitation once, then return to `/#student`. Sessions last up to four hours. Sign out before leaving a shared computer. If sign-out is interrupted, reconnect and retry.

To add a password for the owner, open **Settings → Owner sign-in → Set up password**. Verify with GitHub if prompted. Pick a username and a unique password of at least 15 characters. **Change password** and **Disable password** both end existing password sessions. GitHub and password sign-in open the same owner history. The local Windows copy opens offline without a login.

## Users and access

The cloud owner signs in with **Owner**. Everyone invited, including Admins and Editors, signs in with **User**. The owner appears first in their own user list as **Owner (You)**. This protected entry counts as an active account. It has no controls for changing roles, resetting the password, suspending access or removing the account. Use **Settings → Owner sign-in** to manage your own sign-in.

| Role | Default access |
| --- | --- |
| User | Study assigned courses, review answers and keep personal progress. |
| Editor | Study and edit the entire shared library, including tests, questions, images and explanations. |
| Admin | Editor access plus invitations, course assignments, sign-in resets, suspension and results for regular users. |
| Owner | All controls, including role changes, individual permissions, elevated accounts and owner sign-in. |

1. In **Users → Invite user**, enter a unique username. Select a role and any courses to share. A new User starts with no courses. **Select matches** and **Clear matches** only affect the filtered list.
2. Send the private link directly to the intended person. It works once and expires in 48 hours. They choose a password of at least 15 characters on the private site.
3. Open **Users → Access** next to a person to change courses or roles. Only the owner can assign roles or change **Permissions**. Pick the role first. Choosing a different role resets its three permissions to the defaults. Save changes and ask the person to sign in again.
4. **Save & issue invite** replaces a pending invitation or a login set up by a delegated manager when granting elevated access. Send the replacement privately. **Suspend** blocks sign-in and cancels pending invitations. A password reset preserves study history.

**Edit courses** covers all existing and future courses. Removing this permission restores saved course assignments. Course changes are shared, while course ordering, answers, settings and bookmarks belong to the signed-in profile. Only share material you have permission to share.

**Manage users** is a trusted permission that includes password resets. Delegated managers can manage only regular users. Without **Edit courses**, they can assign only their own courses and manage only people whose assignments fit within that set. **View results** shows aggregate scores and the ten most recent completed sessions. Only the owner can see results for elevated accounts.

The server checks new scores against the questions and answers. The library includes solutions for self-study. Users can save content they have already viewed.

## Study

- **Focus mode** hides the sidebars in practice, mock exams and answer review. Select the question counter to jump to any question. **Exit focus** or **Esc** restores the normal view. The exam timer keeps running.

- **Typography** in Settings lets each reader choose Bricolage Grotesque with Figtree or DM Sans. Choose Large for larger questions, answers and explanations. Webfonts ship with this project under the licenses in FONT-LICENSE.txt.
- **Overview** starts a shuffled warm-up of up to 10 questions, or resumes your most recent unfinished attempt. Choose **History** to reopen another session.
- **Practice** lets you pick a course, topic, question pool and length. Check an answer to reveal the key and explanation. Checking locks that answer for the session. Your original option order is preserved.
- **Mock exams** supports full tests, the diagnostic and custom sets. Choose **Custom mock** in the test menu to mix questions from the course. Change the minutes or use 0 for untimed. The defaults of 90 minutes and 75% are personal study settings.
- **Scoring** gives one point for exactly the correct choices. Skipped questions count toward the total. Accuracy considers answered questions only. Your practice target is independent of any certification authority's scoring system.
- **Timers** keep running after you leave if pauses are disabled. Enable **Allow pauses** before starting to pause a mock exam. **Submit automatically** grades saved answers at expiry or when you reopen the app. Choose **Ask to continue in extra time** to decide at zero whether to submit or keep answering.
- **Flags** mark questions within one attempt. **Bookmarks** remain available from the main menu.
- **Analytics** shows coverage and topic scores. Practice filters include missed, saved, unanswered and due questions. Missed answers return after one day. Consecutive correct answers increase the interval to 3, 7, 14 and 30 days.
- **Course manager** creates, edits, reorders and archives courses. Open **Tests**, then **Questions**, to edit a question, attach images or restore a version. Images you add can be PNG, JPEG, WebP or GIF up to 900 KB each. Edits go to the progress database. Old attempts retain the versions used at start. Keep the underlying question bank unchanged.

## Protect your progress

The local launcher restricts connections to this computer. Anyone using the same PC with access to the local address can see or change the local profile while the app is running. The app stores progress in `.local/results.sqlite`. The browser temporarily queues pending writes and retries when connected. Wait for **Saved on this PC** or **Synced** before switching devices. A simultaneous conflicting attempt is saved as a recovered copy in History. For conflicting edits to a course or another record, the server keeps the first save. Use **Settings → Download drafts** on the second browser to compare your rejected edits manually. These drafts are local to your browser.

Once per local day, starting the app with an existing database saves a verified SQLite snapshot to `.local/backups`. The folder includes restore instructions. Snapshots are not deleted automatically. Store periodic copies on another drive to protect against loss of the PC.

Use **Settings → Export progress** for a portable JSON backup. **Restore progress** adds missing records and skips conflicting existing records. Use a backup only from your own copy. A restore can stop partway through. Retry in the same browser and profile with the same backup. If the server lost contact during a write, the importer may leave that revision in place to protect existing edits. Keep the backup and check the reported totals and any skipped records. Progress files do not contain the full course bank. Keep a separate copy of that bank and use the same bank on the destination.

To include earlier reviews, select **Settings → Restore progress** and choose the separate **Prior reviews.json** file. The six saved reviews preserve the original outcomes and flags. Their timestamps are unknown, so they are labeled as imported and do not start a new review timer.

## Hosting

For cross-device access, follow the [deployment guide](DEPLOY.md). One Cloudflare Worker serves the interface, private bank and API. Cloudflare D1 stores hosted progress, accounts and course edits. GitHub verifies the owner's identity. Keep the private bank, builds, secrets and backups out of public repositories.

After setting up the cloud app, transfer any local history once with **Export progress** and **Restore progress**. From then on, use the same hosted address on each device. The local installation remains a separate profile.

## Configuration

The Windows launcher works with its current bank location and needs no cloud credentials. For a custom setup, copy [env.example](env.example) to `.local/.env` and fill in only the settings you need. The deployment guide explains [which values stay private](DEPLOY.md#2-set-up-cloudflare-and-d1). The same source template works on multiple machines.

## Development

The compiled app is included. Rust and Leptos handle the application shell, navigation display, dashboard, course filtering and grading. JavaScript handles quiz screens, editing, history, sync, and the browser APIs. Charts and editors load on demand. While the tab is active, the app checks for changes about every 30 seconds using an ETag. Unchanged history returns an empty response. The upload and course data are private in the hosted setup.

The main implementation paths are grouped by responsibility.

| Change | Start here |
| --- | --- |
| Course search and pagination | `rust-ui/src/dashboard.rs` indexes each snapshot once. Components share the immutable index. |
| Quiz timing and scoring | `web/engine.js` handles attempt state. `src/grading.js` verifies invited users’ submissions. |
| Roles and access | `web/roles.js` defines role defaults and UI permissions. `src/auth.js` validates stored policy. The Worker checks permissions on each request. |
| Course files | `src/bank-paths.js` defines allowed bank paths. `src/sharing.js` limits users to assigned content. |
| Local and hosted builds | `scripts/config.mjs` reads machine settings. `scripts/assets.mjs` lists browser files. `scripts/configure-cloud.mjs` prepares the deployment binding. |

To rebuild the Rust module, install stable Rust and run the following in the app folder.

```powershell
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.132 --locked
npm.cmd run build:rust
npm.cmd test
```

The build accepts an absolute CLI path in `WASM_BINDGEN`. Keep the generated `web/prepdeck.js` and `web/prepdeck_bg.wasm` together and rebuild after changes in `rust-ui/src`. Cargo.lock pins the dependencies. No Rust toolchain or internet connection is needed to run the installed app on this PC.

## Verification

Run `npm.cmd test` in the app folder with Node.js 24. Run `npm.cmd run verify:bank` to check every question and answer combination against the compiled scorer, confirm that all diagram hashes match and detect remote URLs. The test suite does not require a GitHub or Cloudflare login. It covers scoring, time limits, question revisions, synchronization and conflicts, API access, simulated OAuth, daily snapshots and SQLite recovery.

