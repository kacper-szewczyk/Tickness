# Tickness

**English** | [Español](README.es.md) | [Polski](README.pl.md)

**Open-source time tracking for small teams, running in a Firebase project you own.**

[![Licence: MIT](https://img.shields.io/github/license/kacper-szewczyk/Tickness)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/kacper-szewczyk/Tickness)](https://github.com/kacper-szewczyk/Tickness/releases/latest)
[![Quality checks](https://github.com/kacper-szewczyk/Tickness/actions/workflows/quality-checks.yml/badge.svg?branch=main)](https://github.com/kacper-szewczyk/Tickness/actions/workflows/quality-checks.yml)
[![Live demo](https://img.shields.io/badge/demo-ticknest--pi.vercel.app-2ea44f)](https://ticknest-pi.vercel.app)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/en/timesheet-dark.png">
  <img src="docs/screenshots/en/timesheet-light.png" alt="The Tickness Timesheet with a running timer and a week of time entries grouped by day">
</picture>

| Track time                                                                   | Report and export                                                                    | Manage the team                                                                                    |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| ![Starting and stopping a timer on a project](docs/screenshots/en/timer.gif) | ![The Reports page with totals by project and user](docs/screenshots/en/reports.png) | ![The workspace members page with roles and a pending invitation](docs/screenshots/en/members.png) |
| ![The Timesheet on a phone](docs/screenshots/en/mobile.png)                  | ![The first page of a report exported as PDF](docs/screenshots/en/pdf-export.png)    |                                                                                                    |

Screenshots in Polish are in [docs/screenshots/pl](docs/screenshots/pl). All of them show the demo data, regenerated with `npm run screenshots`.

**[Try the live demo](https://ticknest-pi.vercel.app)** with one of the sample accounts on the sign-in screen. Demo data resets every 24 hours.

New here? The **[landing page](https://ticknest-landing.vercel.app/?utm_source=github&utm_medium=readme)** sums up what Tickness does and how it compares with other time trackers.

## Features

- **Timer** always visible in the header. Start it with or without a description, pick a project and task from one search box, and running timers stop on their own at midnight.
- **Timesheet** grouped by day, with daily totals and a dialog for adding or editing entries after the fact.
- **Clients, projects and tasks** in a searchable catalog, with project colours, estimates in hours and tasks grouped by project.
- **Reports** grouped by day, client, project, task or user, with detailed entries on demand and export to **CSV** or **PDF** (generated in the browser).
- **Teams**: invite people by link, and give them the Owner, Manager or Member role. Managers see everyone's entries and reports; members see their own.
- **Budgets** (optional) for projects and people, with progress for members and a team overview for managers.
- **Attendance** (optional): clock in and out from any page, by scanning a printed QR code, or with a PIN or changing QR code on a shared tablet, separately from project timers, with everyone's hours by week for owners and managers, who can correct a shift with a recorded reason.
- **Workspaces** with their own name and week start, and a setup wizard for the first client, project and task.
- **AI agents** (optional): connect Claude, ChatGPT, Claude Code or Cursor through the built-in MCP server to ask about your hours, log time and run the timer in plain words. See [Connect an AI agent](#connect-an-ai-agent).
- **Import from Clockify**: bring your history over from a Clockify Detailed report CSV, with a preview of who gets which entries and what will be created.
- **Interface in English, Spanish and Polish**, light and dark colour palettes, and a layout that works on phones.
- **Installable app**: install Tickness from Chrome or Edge ("Install app" in the account menu at the bottom of the sidebar, or the address bar) or, on iPhone and iPad, with Share › Add to Home Screen. It opens in its own window, loads its shell offline, and asks before switching to a new version.

## Why not Clockify?

Tickness covers the core of a hosted time tracker, with different trade-offs:

- **You own the data.** Everything lives in your own Firebase project. The maintainers run no backend and never see your entries. The optional Google Calendar suggestions read events straight from Google into the user's browser and store none of them.
- **No seat fees.** There are no per-user plans. You pay only Firebase's usage-based charges.
- **No monitoring.** No screenshots, activity tracking, keystroke or app logging, and no analytics or telemetry in the app. It records the time people enter, nothing else.
- **Open source** under the MIT licence, so you can read, change and audit all of it.

## What does it cost?

For a team of 5 to 25 people tracking time every workday, **usually $0 a month**: the measured usage stays within Firebase's no-cost quotas (5 people use about 6% of the daily Firestore reads, 25 people about 37%). Firebase still needs the Blaze plan and a billing account for Cloud Functions, so [set a budget alert](docs/operations.md#set-a-budget-alert). The [measured estimate](docs/operations.md#what-does-it-cost) gives the assumptions, prices for europe-west1 and us-central1, and the date it was measured. It is an estimate, not a guarantee.

## Connect an AI agent

Tickness includes an optional MCP server, so people can work with their time from an AI app: "How many billable hours did I log for Maple last month?", "Log 9:00 to 11:30 yesterday on the Portal project" or "Stop my timer". The agent acts as the person who connected it, with their role in each workspace, so it sees and changes exactly what they can in the app.

1. Turn it on for your deployment: set `ENABLE_MCP=true` and a few params, then deploy Functions and the web app. [Turn on the MCP server](docs/operations.md#mcp-server-for-ai-agents-optional) lists the steps.
2. Each person copies the server URL from **Settings → Integrations → Connected apps** in Tickness.
3. They add it as a custom connector in their AI app (Claude.ai and Claude Desktop: Settings → Connectors; Claude Code: `claude mcp add --transport http tickness <server URL>`; Cursor: `mcp.json`; ChatGPT: a connector in developer mode), then sign in to Tickness and select **Allow**. [Connect an AI app](docs/operations.md#connect-an-ai-app) has the steps for each.

Connected apps can be disconnected at any time under **Settings → Integrations → Connected apps**.

## What Tickness doesn't do (yet)

- No integrations with issue trackers or other calendars. The only ones are optional read-only [Google Calendar suggestions](docs/operations.md#google-calendar-suggestions-optional) and the experimental Fakturownia, inFakt and iFirma invoicing below. No Outlook or CalDAV calendars.
- No public REST API. AI agents can use the optional [MCP server](#connect-an-ai-agent) instead.
- No mobile app or browser extension. The web app works in mobile browsers.
- No invoicing of its own. Hourly rates, billable amounts, a billable summary CSV per client and invoices created in Fakturownia, inFakt or iFirma are experimental, behind the [`VITE_FEATURE_INVOICING_ENABLED` flag](docs/operations.md#billable-rates-optional).

## Deploy

The shortest path to your own instance: host the web app on Vercel and keep the backend in Firebase.

1. Create a Firebase project on the Blaze plan, register a Web app, and enable Email/Password and Google sign-in.
2. Deploy the Firestore rules, indexes and Functions from a clone of this repository:

   ```sh
   npm install
   npm --prefix functions install
   npx firebase login
   npx firebase use --add
   npx firebase deploy --only firestore:rules,firestore:indexes,functions
   ```

3. Import the repository into [Vercel](https://vercel.com/new), add the `VITE_FIREBASE_*` values from your Web app as environment variables, and deploy.
4. Add the Vercel domain to the authorised domains under Authentication → Settings in the Firebase console.

**With an AI agent:** in [Claude Code](https://claude.com/claude-code), add this repository as a plugin marketplace, install the `tickness` plugin and run `/deploy-tickness` from any folder. The skill offers to clone the repository first. Then it follows [DEPLOY.md](DEPLOY.md), deploys to Firebase Hosting and stops for the steps only you can do, such as signing in and turning on billing. It asks before anything that costs money or can't be undone. Add a project ID, a region or `vercel` to answer those questions up front, for example `/deploy-tickness europe-west1`.

```sh
claude plugin marketplace add kacper-szewczyk/Tickness
claude plugin install tickness@tickness
claude "/deploy-tickness"
```

Inside a Claude Code session, the same two steps are `/plugin marketplace add kacper-szewczyk/Tickness` and `/plugin install tickness@tickness`. If `/deploy-tickness` clashes with another skill, use `/tickness:deploy-tickness`. If you already have a clone, you don't need the plugin. The skill also ships in the repository (`.claude/skills/deploy-tickness`), so `/deploy-tickness` works in a clone with nothing to install.

With Cursor, Codex or another agent, ask it to "deploy Tickness" in the clone. It finds [DEPLOY.md](DEPLOY.md) through `AGENTS.md`.

The **[full setup guide](docs/operations.md)** covers each step in detail, plus deploying entirely to Firebase Hosting, deploying from GitHub Actions, demo mode, App Check, security headers, backups and teardown.

## Quick start

Run Tickness locally against the Firebase emulators.

Requirements: Node.js 22.12+, 24.x, or 26.x, npm, and Java JDK 11+ for the Firebase emulators.

```sh
npm install
cp .env.example .env.local
npm --prefix functions install
npm run emulators
```

In another terminal, run `npm run dev` and open <http://127.0.0.1:5173>.

## Support and contact

**Questions, ideas or something to show?** Join [GitHub Discussions](https://github.com/kacper-szewczyk/Tickness/discussions): ask in [Q&A](https://github.com/kacper-szewczyk/Tickness/discussions/categories/q-a), suggest features in [Ideas](https://github.com/kacper-szewczyk/Tickness/discussions/categories/ideas), or share your setup in [Show and tell](https://github.com/kacper-szewczyk/Tickness/discussions/categories/show-and-tell). Found a bug? [Open an issue](https://github.com/kacper-szewczyk/Tickness/issues/new/choose). Contributions are welcome: issues labelled [good first issue](https://github.com/kacper-szewczyk/Tickness/labels/good%20first%20issue) and [help wanted](https://github.com/kacper-szewczyk/Tickness/labels/help%20wanted) are a good place to start, and [CONTRIBUTING.md](CONTRIBUTING.md) explains how.

> [!TIP]
> **Enjoying Tickness?** Buying me a coffee helps keep the project maintained and the public demo online.
>
> [![Buy me a coffee](https://img.shields.io/badge/Buy_me_a_coffee-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/kszewczyk)

**Need help with setup or a custom feature?** Get in touch:

[![Email](https://img.shields.io/badge/tickness.opensource%40gmail.com-D14836?style=for-the-badge&logo=maildotru&logoColor=white)](mailto:tickness.opensource@gmail.com)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-0A66C2?style=for-the-badge&logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PHBhdGggZmlsbD0id2hpdGUiIGQ9Ik0yMC40NDcgMjAuNDUyaC0zLjU1NHYtNS41NjljMC0xLjMyOC0uMDI3LTMuMDM3LTEuODUyLTMuMDM3LTEuODUzIDAtMi4xMzYgMS40NDUtMi4xMzYgMi45Mzl2NS42NjdIOS4zNTFWOWgzLjQxNHYxLjU2MWguMDQ2Yy40NzctLjkzNyAxLjYzNy0xLjkzMSAzLjM3LTEuOTMxIDMuNjAxIDAgNC4yNjcgMi4zNyA0LjI2NyA0Ljl2NC45MXpNNS4zMzcgNy40MzNhMi4wNjQgMi4wNjQgMCAxIDEgMC00LjEyOCAyLjA2NCAyLjA2NCAwIDAgMSAwIDQuMTI4em0xLjc4MiAxMy4wMTlIMy41NTVWOWgzLjU2NHYxMS40NTJ6TTIyLjIyNSAwSDEuNzcxQy43OTIgMCAwIC43NzQgMCAxLjcyOXYyMC41NDJDMCAyMy4yMjcuNzkyIDI0IDEuNzcxIDI0aDIwLjQ1MUMyMy4yIDI0IDI0IDIzLjIyNyAyNCAyMi4yNzFWMS43MjlDMjQgLjc3NCAyMy4yIDAgMjIuMjIyIDB6Ii8+PC9zdmc+)](https://www.linkedin.com/in/kacperszewczyk)

## Documentation

- [Full setup guide: self-hosting, deployment, privacy, costs, backups, and teardown](docs/operations.md)
- [Running a public demo](docs/operations.md#demo-mode-optional)
- [Contributing](CONTRIBUTING.md)
- [Security policy and reporting vulnerabilities](SECURITY.md)
- [Coding standards](CODING_STANDARDS.md)
- [Firestore data model](docs/firestore-data-model.md)
- [Firestore rules test matrix](docs/firestore-rules-test-matrix.md)
- [Launch kit: accounts, bios and launch-day posts](docs/launch/README.md)

## License

Tickness is distributed under the [MIT License](LICENSE).
