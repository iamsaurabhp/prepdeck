# Prepdeck

[Open Prepdeck](https://iamsaurabhp.github.io/prepdeck/) · [User sign-in](https://quiz-study.iamsaurabhp-work.workers.dev/#student)

Prepdeck combines timed mock exams, focused practice, answer reviews and topic analytics. The owner can invite users, assign courses and grant permission to manage users, edit courses or view results. Sign in with **Owner** for the original account or **User** for any invited account, including Admins and Editors.

## Project layout

The GitHub Pages link opens the dedicated Cloudflare Worker. Authentication, private study material and score verification stay on the Worker. Four-hour sessions can be revoked on sign-out. The [app](app/) directory contains the editable project, including the Rust and Leptos interface, JavaScript modules, Cloudflare Worker, D1 migrations, local SQLite launcher, tests and build scripts. Start with the [app guide](app/README.md) or [deployment guide](app/DEPLOY.md).

The private course bank, user records, account configuration and credentials are excluded. You need your own compatible study material and Cloudflare configuration to run an independent installation.

## Local development

Run `npm ci` and `npm test` in `app/` with Node.js 24 or later. Build the public launcher with `npm run build:pages -- --api https://YOUR-WORKER.workers.dev` and copy the generated files from `app/.local/pages/` to the repository root. The private Worker build in `app/dist/` must stay out of Git.

The interface bundles [Bricolage Grotesque](https://github.com/ateliertriay/bricolage), [Figtree](https://github.com/erikdkennedy/figtree) and DM Sans. See [font licenses](app/FONT-LICENSE.txt).
