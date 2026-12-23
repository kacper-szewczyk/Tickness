# Contributing to Tickness

Thanks for helping improve Tickness. Keep changes focused and follow the [coding standards](CODING_STANDARDS.md).

## Set up the project

Use Node.js 22.12+, 24.x, or 26.x and npm. Java JDK 11+ is required to run the Firebase emulators. Follow the [local development instructions](README.md#quick-start) and [Firebase setup guide](docs/operations.md#configure-your-firebase-project). Use the demo project and local emulators for development; do not connect development work to real user data.

## Run the tests

Tests live in `tests/`: `tests/unit` covers pure domain helpers and component behavior (Testing Library on jsdom, opted in per file with `// @vitest-environment jsdom`), and `tests/emulator` covers the Firestore rules and the callable Functions.

```sh
npm test
npm run test:emulators
```

`npm test` needs no emulators. `npm run test:emulators` builds the Functions, starts the Auth, Firestore, and Functions emulators, runs the emulator tests (including `functions/test`), and stops the emulators. It needs Java and free ports from `firebase.json`, so stop `npm run emulators` first. Both run on every pull request. When you change `firestore.rules` or a callable, add or update a test and keep [the rules test matrix](docs/firestore-rules-test-matrix.md) in step.

Code that both the web app and the Functions use, such as report totals, lives in `shared/`. Keep it pure (no Firebase, i18n or browser APIs), because the Functions compile it as CommonJS. The Functions build puts it in `functions/lib/shared/` and the Functions themselves in `functions/lib/functions/src/`.

### End-to-end tests

`tests/e2e` holds a small [Playwright](https://playwright.dev) suite that drives the real app in Chromium against the emulators, signing in with the demo account buttons. Install the browser once, then run the suite:

```sh
npx playwright install chromium
npm run test:e2e
```

`npm run test:e2e` builds the Functions, starts the Auth, Firestore, and Functions emulators, and runs Playwright, which starts its own Vite dev servers with emulator and demo mode settings and every feature flag pinned (your `.env.local` does not apply): port 5174 with budgets and time off on and MCP and invoicing off, and port 5176 with invoicing on too. Only `tests/e2e/invoicing-on.spec.ts` runs against the invoicing server, in the `invoicing` project; `tests/e2e/invoicing-off.spec.ts` checks that nothing changes with the flag off. Each spec file wipes and reseeds the emulators with the demo data first, so do not point it at emulators holding data you want to keep. Like `npm run test:emulators`, it needs Java and the emulator ports free. Specs tagged `@mobile` also run on a phone-sized viewport.

The specs find elements by `data-testid`, never by their text (see "Test ids" in [CODING_STANDARDS.md](CODING_STANDARDS.md)), so the suite passes in any interface language. The browser locale is `en-GB` unless `E2E_LOCALE` sets another; CI runs the suite in English and in Polish:

```sh
E2E_LOCALE=pl-PL npm run test:e2e
```

`tests/e2e/language.spec.ts` is the only spec that checks translated text: switching between English, Spanish and Polish on the sign-in screen, in the sidebar and in Settings, the browser-language default, and the choice persisting across reloads and devices.

To debug, keep the emulators running in one terminal with `npm run emulators`, then in another run:

```sh
npx playwright test --ui
npx playwright test --headed --project chromium
```

On CI, a failing run uploads the HTML report and traces as the `playwright-report-<locale>` artifact. Open a downloaded trace with `npx playwright show-trace <path>/trace.zip`.

### Accessibility checks

`npm run test:e2e` also runs two accessibility specs, so they run on every pull request:

- `tests/e2e/a11y.spec.ts` scans pages with [axe](https://github.com/dequelabs/axe-core) for WCAG 2.2 A and AA violations: the sign-in, sign-up and onboarding screens, the setup wizard, every main view, the Timesheet with a running timer, the entry, catalog and budget editors, and the leave request dialog. The main views and dialogs are scanned in the `forest` (light) and `forest-night` (dark) palettes, because contrast differs per palette. A `@mobile` test also scans the small-screen layout and the navigation drawer.
- `tests/e2e/keyboard.spec.ts` starts and stops a timer and adds a manual entry using only the keyboard.

To run just these against the emulators:

```sh
npm --prefix functions run build
npx firebase emulators:exec --only auth,firestore,functions --project demo-ticknest "npx playwright test a11y keyboard"
```

A failure lists each violation with its rule, the elements it found and a link to the rule's documentation. Fix it rather than silencing it. If it can't be fixed in the same pull request, open an issue and add an entry for it to `KNOWN_VIOLATIONS` in `tests/e2e/axe.ts`, with the rule, a CSS selector that is as narrow as possible, and the issue link. Remove the entry when the fix lands. Don't disable a rule for the whole suite.

### Screenshots

The README and launch screenshots in `docs/screenshots/<language>/` are generated from the demo data, so no real personal data appears in them. Regenerate them after a visible UI change:

```sh
npm run screenshots
```

It works like `npm run test:e2e` (same emulators, ports, demo reseed and Vite server) but runs `tests/screenshots` with `playwright.screenshots.config.ts`. For English and Polish it saves the Timesheet with a running timer in the light and dark palettes, Reports, the members page, the Timesheet on a phone, the first page of an exported PDF, and a looping GIF of starting and stopping a timer. The PDF page needs Poppler's `pdftoppm` and the GIF needs `ffmpeg` (`brew install poppler ffmpeg`, or your package manager); without them those two files are skipped with a warning. Check the images before committing them, since the demo data and today's date change what they show.

### Demo video

The launch demo video is recorded from the demo data too, against the same emulators and Vite server as the screenshots:

```sh
npm run demo-video
```

It runs `tests/demo-video` with `playwright.demo-video.config.ts`. It signs in as the demo owner and records the same 60–90 second walkthrough twice at 1920×1080: starting and stopping a timer, the Timesheet, Reports, a PDF export and inviting a teammate. Into `demo-video/` (gitignored) it writes a clean `tickness-demo-en.mp4`, English and Polish `.srt` caption files timed against it, and `tickness-demo-en-captioned.mp4` with the English captions drawn on screen. The caption text is in `tests/demo-video/captions.ts`, one line per step; the timings follow the steps, so you can reword a caption without retiming anything. Set `DEMO_VIDEO_LANGUAGE=pl` to record the Polish UI instead. The MP4 files need `ffmpeg` (`brew install ffmpeg`); without it they are skipped with a warning. Watch the result before uploading it; [docs/launch](docs/launch/README.md#demo-video) says where each file goes.

### Cost measurement

`npm run measure:costs` measures the Firestore operations of a workday in the real app against the emulators and prints the estimate in [docs/operations.md](docs/operations.md#what-does-it-cost). It uses its own Playwright config (`playwright.costs.config.ts`, port 5175) and reseeds the emulators like the e2e suite. Re-run it when a change adds or widens listeners or queries, commit the updated `docs/costs/firestore-usage.json`, and update the tables and date in the docs. `npm run cost:estimate` re-prints the tables from the committed measurement.

### Social preview image

`docs/social-preview.png` is the 1280×640 image GitHub shows when the repository is shared. It combines the logo, the tagline and the English Timesheet screenshot. Regenerate it after updating the screenshots or the tagline in `scripts/social-preview.mjs`:

```sh
npm run social-preview
```

It only needs Playwright's Chromium (`npx playwright install chromium`), not the emulators. GitHub has no API for the social preview, so upload the new PNG by hand under **Settings → General → Social preview**.

### Home-screen icons

`public/apple-touch-icon.png` (iOS) and the `icon-*.png` files listed in `public/manifest.webmanifest` (Android and other browsers that install web apps) are rendered from `public/favicon.svg`. Regenerate them after changing the favicon:

```sh
npm run app-icons
```

Like the social preview, it only needs Playwright's Chromium. The apple-touch icon and the maskable icon fill the whole square, because the operating system rounds the corners itself.

## Propose a change

1. Check existing issues and pull requests, then open an issue for a substantial feature or bug that has not been discussed. The issue templates ask for what we need. Questions and open-ended ideas go to [GitHub Discussions](https://github.com/kacper-szewczyk/Tickness/discussions). Looking for something to pick up? Try issues labelled `good first issue` or `help wanted`.
2. Create a focused branch from `main` and make the smallest coherent change.
3. Update documentation when behavior, configuration, or data handling changes.
4. Run `npm run format`, then `npm run lint`, `npm run typecheck`, `npm run lint:functions`, `npm run typecheck:functions`, `npm test`, and `npm run test:emulators`. CI fails if `npm run format:check` finds unformatted files, or if `npm run check:bundle-size` (run after `npm run build`) finds the initial load or a chunk over its budget in `scripts/check-bundle-size.mjs`.
5. Open a pull request describing the problem, the change, any security or data implications, and the checks you ran. Include screenshots for meaningful UI changes.

For bug reports, include clear reproduction steps, expected and actual behavior, browser and Node.js versions where relevant, and sanitized error output. Remove names, email addresses, workspace data, invite links, tokens, and credentials from screenshots, logs, and example data.

## Commit messages and releases

Releases are automated with [release-please](https://github.com/googleapis/release-please), so commit messages must follow [Conventional Commits](https://www.conventionalcommits.org/):

- `fix: …` publishes a patch release.
- `feat: …` publishes a minor release.
- `feat!: …` or a `BREAKING CHANGE:` footer publishes a major release.
- `docs:`, `chore:`, `ci:`, `refactor:`, `test:` and similar do not trigger a release on their own.

Pull requests are squash-merged, so the PR title becomes the commit on `main`; a check enforces that it is a valid Conventional Commit.

Each merge to `main` opens or updates a release pull request that bumps the version in `package.json`, updates `CHANGELOG.md`, and tags a `vX.Y.Z` GitHub release. The release workflow runs the quality checks against that pull request itself and merges it once they pass. The current version appears in the app footer.

## Security and privacy

Never commit secrets, service-account keys, real Firebase project identifiers where they expose private environments, or personal/workspace data. Do not add analytics or telemetry without an explicit product decision and user disclosure. Report a suspected vulnerability privately as described in [SECURITY.md](SECURITY.md) rather than opening a public issue.
