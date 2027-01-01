# Prepdeck

Prepdeck is an invite-only study app for an administrator and their students. The Windows version runs offline and uses one local SQLite database for every browser on this PC. The cloud build uses the same interface with Cloudflare D1 and supports GitHub or an optional password for the administrator and separate passwords for invited students.

## Open the app

Double-click **Start Quiz.cmd**. It opens [Prepdeck on this computer](http://127.0.0.1:8773/). Use **Stop Quiz.cmd** to shut down the local server. These commands need Node.js 24 or later. The local version uses only built-in Node features.

The installed copy uses the folder recorded in `.local/bank-path.txt`. Keep the original **Mock Test Bank** folder intact. For a portable copy, extract both archives so that the folders **Prepdeck** and **Mock Test Bank** are siblings. The app expects `catalog.json`, `questions`, `solutions` and `images` inside the bank. The PDFs and bank.sqlite are separate resources.

## Online sign-in

Use the Pages link or append `#owner` to the Worker address and sign in with the configured GitHub account. Sessions last up to four hours. Sign out before leaving the computer and retry if the screen reports that sign-out was interrupted. In **Settings → Admin sign-in**, choose **Set up password**. Verify with GitHub first if prompted. Pick a username and a unique password of at least 15 characters. Use **Change password** to reset it or **Disable password** to return to GitHub only. Either action ends existing password sessions. Both sign-in methods use the same study history. The local Windows copy remains offline and opens without a login.

## Invite students

1. Sign in as the administrator and select **Students → Invite student**. Choose a unique username and select only courses you have permission to share. New accounts start without course access. **Select all** grants all listed courses when you submit. With a search active, **Select matches** and **Clear matches** affect only the visible courses.
2. Copy the private link and send it individually. Each one-time invitation expires after 48 hours. The student opens it on the private Worker and chooses a password of at least 15 characters. If another account is signed in on the Worker, sign out there first.
3. The student can return via **Student** on the login page. Each profile has its own practice history, bookmarks, settings and analytics. The administrator can see aggregate scores and the ten most recent results under **Students → Results**. The server verifies new student scores against the assigned questions and their answer keys. Students receive study material with solutions, so these results are for self-study.
4. **Courses** changes access and ends the previous session. **Suspend** blocks the account and cancels an outstanding invitation. **Restore** re-enables an enrolled account. **Reset password** replaces the previous login with a new one-time link and preserves history. Nobody can recover a password from the admin screen.

Course edits appear on the student’s next page load. A student can only review questions while the associated course is available. Sharing grants access to that course’s questions and solutions. A student can save content they have already seen. Export progress and the offline database refer to the owner's own profile, separate from student accounts.

## Study

- **Focus mode** hides the sidebars in practice, mock exams and answer review. Select the question counter to jump to any question. **Exit focus** or **Esc** restores the normal view. The exam timer keeps running.

- **Typography** in Settings lets each reader choose Bricolage Grotesque with Figtree or DM Sans. Choose Large for larger questions, answers and explanations. Webfonts ship with this project under the licenses in FONT-LICENSE.txt.
- **Overview** starts a shuffled warm-up of up to 10 questions, or resumes your most recent unfinished attempt. Choose **History** to reopen another session.
- **Practice** lets you pick a course, topic, question pool and length. Check an answer to reveal the key and explanation. Checking locks that answer for the session. Your original option order is preserved.
- **Mock exams** supports full tests, the diagnostic and custom sets. Choose **Custom mock** in the test menu to mix questions from the course. Change the minutes or use 0 for untimed. The defaults of 90 minutes and 75% are personal study settings.
- **Scoring** gives one point for exactly the correct choices. Skipped questions count toward the total. Accuracy considers answered questions only. Your practice target is independent of any certification authority's scoring system.
- **Timers** run from an absolute deadline even if the window closes. If the app is closed at expiry, it grades the saved answers the next time it opens. A flag belongs to an attempt. A bookmark is available from the main menu.
- **Analytics** shows coverage and topic scores. Practice filters include missed, saved, unanswered and due questions. Missed answers return after one day. Consecutive correct answers increase the interval to 3, 7, 14 and 30 days.
- **Course manager** creates, edits, reorders and archives courses. Open **Tests**, then **Questions**, to edit a question, attach images or restore a version. Images you add can be PNG, JPEG, WebP or GIF up to 900 KB each. Edits go to the progress database. Old attempts retain the versions used at start. Keep the underlying question bank unchanged.

## Protect your progress

The local launcher restricts connections to this computer. Anyone using the same PC with access to the local address can see or change the local profile while the app is running. The app stores progress in `.local/results.sqlite`. The browser temporarily queues pending writes and retries when connected. Wait for **Saved on this PC** or **Synced** before switching devices. A simultaneous conflicting attempt is saved as a recovered copy in History. For conflicting edits to a course or another record, the server keeps the first save. Use **Settings → Download drafts** on the second browser to compare your rejected edits manually. These drafts are local to your browser.

Once per local day, starting the app with an existing database saves a verified SQLite snapshot to `.local/backups`. The folder includes restore instructions. Snapshots are not deleted automatically. Store periodic copies on another drive to protect against loss of the PC.

Use **Settings → Export progress** for a portable JSON backup. **Restore progress** adds missing records and skips conflicting existing records. Use a backup only from your own copy. A restore can stop partway through. Retry in the same browser and profile with the same backup. If the server lost contact during a write, the importer may leave that revision in place to protect existing edits. Keep the backup and check the reported totals and any skipped records. Progress files do not contain the full course bank. Keep a separate copy of that bank and use the same bank on the destination.

To include earlier reviews, select **Settings → Restore progress** and choose the separate **Prior reviews.json** file. The six saved reviews preserve the original outcomes and flags. Their timestamps are unknown, so they are labeled as imported and do not start a new review timer.

## Hosting

The local version does not publish data. For cross-device access, follow [DEPLOY.md](DEPLOY.md). A single Cloudflare Worker serves the private bank, web interface and API together. GitHub is used for owner identification. GitHub Pages can host a public launcher that opens the private Worker. Sign-in and course data stay on the Worker address. Keep the private bank, builds, secrets and backups out of public repositories and public Pages deployments.

After setting up the cloud app, transfer any local history once with **Export progress** and **Restore progress**. From then on, use the same hosted address on each device. The local installation remains a separate profile.

## Development

The compiled app is included. Rust and Leptos handle the application shell, navigation display, dashboard, course filtering and grading. JavaScript handles quiz screens, editing, history, sync, and the browser APIs. Charts and editors load on demand. While the tab is active, the app checks for changes about every 30 seconds using an ETag. Unchanged history returns an empty response. The upload and course data are private in the hosted setup.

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

