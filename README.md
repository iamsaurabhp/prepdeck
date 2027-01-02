# Prepdeck

[Open Prepdeck](https://quiz-study.iamsaurabhp-work.workers.dev/) · [User sign-in](https://quiz-study.iamsaurabhp-work.workers.dev/#student) · [Owner sign-in](https://quiz-study.iamsaurabhp-work.workers.dev/#owner)

Prepdeck combines timed mock exams, focused practice, answer reviews and topic analytics. The owner can invite users, assign courses and grant permission to manage users, edit courses or view results. Sign in with **Owner** for the original account or **User** for any invited account, including Admins and Editors.

## Project layout

One Cloudflare Worker serves the interface, authentication, private study materials and grading at the same address. D1 stores accounts and study progress. The Windows app runs locally with its own SQLite profile.

All source lives in [app/](app/). The [app guide](app/README.md) covers local use, and the [deployment guide](app/DEPLOY.md) describes the Cloudflare setup. The Rust and Leptos interface, browser modules, Worker, D1 migrations and tests share one release.

The private course bank, user records, account configuration and credentials are excluded. You need your own compatible study material and Cloudflare configuration to run an independent installation.

## Local development

Run `npm ci` and `npm test` in `app/` with Node.js 24 or later. The tests use isolated fixtures. Keep private settings in `app/.local/` and generated Worker assets in `app/dist/`. Both directories are excluded from Git.

The interface bundles [Bricolage Grotesque](https://github.com/ateliertriay/bricolage), [Figtree](https://github.com/erikdkennedy/figtree) and DM Sans. See [font licenses](app/FONT-LICENSE.txt).
