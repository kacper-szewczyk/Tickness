# Self-hosting and operations

Tickness is software you deploy and operate in your own Firebase project. The repository maintainers do not receive application data through a Tickness-operated backend. When you self-host, your Firebase project, Google Cloud configuration, domains, and notices to your users are your responsibility.

## Guided setup

**Before you start:** Tickness needs the Firebase **Blaze (pay-as-you-go) plan** with a Cloud Billing account, because Cloud Functions do not deploy on the free Spark plan. A small team usually stays within the no-cost quotas, but usage beyond them is billed (see [Costs](#costs)).

You need Node.js 22.12+, 24 or 26 and a Google account. The [gcloud CLI](https://cloud.google.com/sdk/docs/install) is optional; with it, the script can link the billing account for you. From a clone of the repository, run:

```sh
npm run setup
```

The script walks you through each step and prints a console link wherever you have to act in the browser:

1. **Prerequisites.** Checks the Node.js version, installs dependencies if needed, and signs you in to the Firebase CLI.
2. **Project.** Lists your Firebase projects. Pick one or enter a new ID to create it. `.firebaserc` then selects it.
3. **Billing.** With gcloud signed in (`gcloud auth login`), you choose a billing account and the script links it. Without gcloud, it opens the step in the Firebase console and waits.
4. **Region and database.** Asks for one region for Cloud Functions and the Firestore database. It suggests `europe-central2` (Warsaw) for Polish and EU users. The database location can't be changed later. If the database already exists, its location is kept.
5. **Sign-in providers.** Waits while you enable Email/Password (required) and Google (optional) in the console. The Firebase CLI can't do this step.
6. **Configuration.** Creates the Firebase web app if there is none. It writes its public config to `.env.production.local` and the region to `functions/.env`. Production builds use `.env.production.local`, so `npm run dev` keeps using the emulators through `.env.local`.
7. **Deploy.** Asks whether Firebase Hosting serves the web app (answer no for [Vercel](#hosting-the-web-app-on-vercel-optional)). Then it shows the project and targets, and deploys only after you answer yes.

Re-running the script is safe. It reuses the existing project, web app and database. It shows any existing value it would change in `.firebaserc`, `.env.production.local` or `functions/.env` and asks first. If you decline, the file keeps its value. It never deploys without a confirmation.

When it finishes, it prints the site URL and the remaining steps: set a [budget alert](https://console.cloud.google.com/billing/budgets) (it notifies you but does not cap spending), and add your domain to the authorized domains if you host elsewhere. The sections below describe the same setup by hand and the optional features.

To let an AI coding agent do the setup, ask it to deploy Tickness from a clone of the repository. [DEPLOY.md](../DEPLOY.md) gives it the same steps as non-interactive commands and tells it where to stop for you. When you change the steps in `scripts/setup.mjs` or this guide, update `DEPLOY.md` too.

## Configure your Firebase project

To set up by hand instead of with `npm run setup`:

1. Create a Firebase project and register a Web app in the [Firebase console](https://console.firebase.google.com/).
2. Enable Email/Password and Google sign-in providers under Authentication. Configure authorized domains and production email templates. Google sign-in may also require configuring the OAuth consent screen in Google Cloud.
3. Copy `.env.example` to `.env.local` (or `.env.production.local`, which only production builds read) and set `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, and `VITE_FIREBASE_APP_ID` to the Web app values. Set `VITE_USE_FIREBASE_EMULATORS=false` for a production build. `VITE_*` values are bundled into browser assets and are public; never put service-account credentials or Firebase Admin keys in them.
4. Install and authenticate the Firebase CLI with `npx firebase login`, then run `npx firebase use --add` and select the project. `.firebaserc` is local and ignored by Git. Check the selected project before deploying.
5. Link a Cloud Billing account and use the Blaze plan. Cloud Functions deployment requires Blaze even when usage is within its no-cost quota.
6. Install dependencies, build, and deploy:

   ```sh
   npm install
   npm --prefix functions install
   npm run build
   npm run deploy:firebase
   ```

Hosting serves the `dist/` build, while deployment also publishes Firestore rules, indexes, and callable Functions. Functions run in `europe-west1` by default (see [Functions region](#functions-region)). Use HTTPS and review Firebase rules before exposing a project to users.

To deploy automatically on every merge instead, see [Deploy from GitHub Actions](#deploy-from-github-actions-optional).

### Deploy from GitHub Actions (optional)

The repository includes two workflows that deploy to your Firebase project from GitHub Actions. Both authenticate with [Workload Identity Federation](https://github.com/google-github-actions/auth#workload-identity-federation-through-a-service-account), so no service-account key is stored in GitHub. They do nothing until you set the `FIREBASE_PROJECT_ID` repository variable, so a fork or a repository that deploys by hand is unaffected.

- **`deploy.yml`** deploys `main` once the quality checks for a push pass, and the release commit after the release workflow merges it (the release workflow starts it as a separate run, so a deploy waiting for approval does not block later releases). It runs `firebase deploy` for Hosting, Firestore rules and indexes, and Functions, in the `production` GitHub environment. You can also run it by hand from the Actions tab. When it deploys Hosting, a smoke check (`scripts/smoke-check.mjs`) then fetches the live site and fails the run unless it returns HTTP 200, its `<meta name="ticknest-version">` tag shows the version in `package.json`, and its entry script loads. It retries for about a minute while Hosting starts serving the new release. Each run's summary lists the deployed commit, version, targets, and URL.
- **`preview.yml`** builds each pull request and deploys it to a Firebase Hosting [preview channel](https://firebase.google.com/docs/hosting/test-preview-deploy) named `pr-<number>`, runs the same smoke check against the channel, then comments the URL on the pull request. The channel expires 7 days after the last push and is deleted when the pull request closes. It runs in the `preview` GitHub environment. Pull requests from forks and Dependabot get no preview, because GitHub does not give them the OIDC token that Workload Identity Federation needs.

> ⚠️ **A preview channel only deploys Hosting.** The preview connects to the Firestore data, rules, and Functions of the project it is built for. If that is your production project, anyone who opens a preview can sign in and change real data, and a pull request that changes the rules or Functions is previewed against the deployed ones. Point previews at a separate project, as described below, unless that is acceptable.

Before you start, decide two things, because they change which steps below you need:

- **Where the web app is hosted.** On Firebase Hosting, the deploy builds and publishes it. On Vercel, set `FIREBASE_DEPLOY_ONLY` and `FIREBASE_PREVIEW_CHANNELS` as described in [Configure GitHub](#configure-github), and skip the `VITE_*` build variables.
- **Whether you want preview channels.** If you only have one project, consider turning them off with `FIREBASE_PREVIEW_CHANNELS=false`, for the reason in the warning above. Then you can skip the preview service account and the `preview` environment.

#### Set up Google Cloud

Run these commands with the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install), signed in as an owner of the project. Replace the values in the first two lines.

```sh
PROJECT_ID=your-firebase-project-id
REPO=your-github-user/your-repository
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')

gcloud services enable iamcredentials.googleapis.com sts.googleapis.com --project="$PROJECT_ID"

# A pool and provider that trust GitHub's OIDC tokens from this repository only.
gcloud iam workload-identity-pools create github --project="$PROJECT_ID" --location=global
gcloud iam workload-identity-pools providers create-oidc ticknest --project="$PROJECT_ID" \
  --location=global --workload-identity-pool=github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping=google.subject=assertion.sub,attribute.repository=assertion.repository \
  --attribute-condition="assertion.repository == '$REPO'"

# The service account that production deploys run as.
gcloud iam service-accounts create ticknest-deploy --project="$PROJECT_ID"
DEPLOY_SA="ticknest-deploy@$PROJECT_ID.iam.gserviceaccount.com"
for role in roles/firebase.admin roles/iam.serviceAccountUser; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$DEPLOY_SA" --role="$role"
done

# Only jobs in the production environment may act as it.
gcloud iam service-accounts add-iam-policy-binding "$DEPLOY_SA" --project="$PROJECT_ID" \
  --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/subject/repo:${REPO}:environment:production"
```

The member must match the `sub` claim of GitHub's OIDC token exactly. If the repository uses [immutable subject claims](https://docs.github.com/en/actions/reference/security/oidc), the claim has the form `repo:<owner>@<owner-id>/<repo>@<repo-id>:environment:production` instead. Check with `gh api repos/$REPO/actions/oidc/customization/sub`: when `use_immutable_subject` is `true`, use its `sub_claim_prefix` in place of `repo:${REPO}` in the binding above (and in the preview one below). A mismatched member makes the deploy fail with `Failed to authenticate, have you run firebase login?`, because the Firebase CLI reports the failed impersonation that way.

**If you rename the repository**, deploys stop working until Google Cloud trusts the new name. A run then fails with `The given credential is rejected by the attribute condition`. Set `PROJECT_ID`, `PROJECT_NUMBER`, `REPO`, and `DEPLOY_SA` as above, using the new name, then:

1. Update the provider's condition:

   ```sh
   gcloud iam workload-identity-pools providers update-oidc ticknest --project="$PROJECT_ID" \
     --location=global --workload-identity-pool=github \
     --attribute-condition="assertion.repository == '$REPO'"
   ```

2. Run the `add-iam-policy-binding` command for `$DEPLOY_SA` again, so its member has the new name. Do the same for the preview service account if you use one.
3. Wait about 10 minutes for the change to take effect, then run the workflow by hand. If it still fails with `Failed to authenticate`, check that the member matches the `sub` claim.
4. When the deploy succeeds, remove the member with the old name with `remove-iam-policy-binding`.

`roles/firebase.admin` covers Hosting, Firestore rules and indexes, and Functions. `roles/iam.serviceAccountUser` lets the deploy attach the runtime service account to the Functions. If a deploy fails with a permission error, the Firebase CLI names the missing permission; grant a role that includes it.

For previews, unless you turned them off, create a second service account with only what a preview channel needs. Firebase Authentication Admin lets the CLI add each channel's domain to the authorized domains, so Google sign-in works on the preview. If previews use a separate project, run the pool, provider, and service-account commands in that project instead.

```sh
gcloud iam service-accounts create ticknest-preview --project="$PROJECT_ID"
PREVIEW_SA="ticknest-preview@$PROJECT_ID.iam.gserviceaccount.com"
for role in roles/firebasehosting.admin roles/firebaseauth.admin; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$PREVIEW_SA" --role="$role"
done
gcloud iam service-accounts add-iam-policy-binding "$PREVIEW_SA" --project="$PROJECT_ID" \
  --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/subject/repo:${REPO}:environment:preview"
```

The project must be on the Blaze plan, as for a manual deploy.

#### Configure GitHub

1. Under **Settings → Environments**, create the `production` and `preview` environments. To approve each production deploy before it runs, add required reviewers to `production`. Restrict `production` to the `main` branch under **Deployment branches and tags**.
2. Under **Settings → Secrets and variables → Actions → Variables**, add the variables below. None of them are secret. Set `FIREBASE_PROJECT_ID`, `FIREBASE_DEPLOY_ONLY`, and `FIREBASE_PREVIEW_CHANNELS` as repository variables, because GitHub reads them before it loads an environment. Set the others on the repository, or on an environment to give production and previews different values.

| Variable                                                                      | Value                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `FIREBASE_PROJECT_ID`                                                         | The Firebase project ID, also used as `VITE_FIREBASE_PROJECT_ID`. Setting it turns the workflows on. Also set it on the `preview` environment to build previews for a separate project.                                                          |
| `GCP_WORKLOAD_IDENTITY_PROVIDER`                                              | `projects/<project-number>/locations/global/workloadIdentityPools/github/providers/ticknest`                                                                                                                                                     |
| `GCP_SERVICE_ACCOUNT`                                                         | The deploy service account on `production`, and the preview service account on `preview`.                                                                                                                                                        |
| `VITE_FIREBASE_API_KEY`                                                       | The Web app values, as in step 3 of [Configure your Firebase project](#configure-your-firebase-project).                                                                                                                                         |
| `VITE_FIREBASE_AUTH_DOMAIN`                                                   |                                                                                                                                                                                                                                                  |
| `VITE_FIREBASE_APP_ID`                                                        |                                                                                                                                                                                                                                                  |
| `FUNCTIONS_REGION`                                                            | Optional. The [Functions region](#functions-region), used for both the Functions and the web app.                                                                                                                                                |
| `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`                                          | Optional. See [App Check](#app-check-optional).                                                                                                                                                                                                  |
| `ENFORCE_APP_CHECK`                                                           | Optional. `true` to enforce App Check on the callable Functions.                                                                                                                                                                                 |
| `ENABLE_MCP`, `APP_URL`                                                       | Optional. `true` turns on the [MCP server](#mcp-server-for-ai-agents-optional) and its Connected apps card. `APP_URL` defaults to `FIREBASE_SITE_URL`.                                                                                           |
| `VITE_DEMO_MODE`, `VITE_DEMO_PAUSED`, `DEMO_MODE`, `DEMO_PROJECT_ID`          | Optional. See [Demo mode](#demo-mode-optional).                                                                                                                                                                                                  |
| `VITE_FEATURE_BUDGETS_ENABLED`                                                | Optional. See [Feature flags](#feature-flags-optional).                                                                                                                                                                                          |
| `VITE_FEATURE_ATTENDANCE_ENABLED`                                             | Optional. `true` turns on [attendance](#attendance-optional), both its Functions and its screens.                                                                                                                                                |
| `VITE_GOOGLE_CALENDAR_CLIENT_ID`, `VITE_FEATURE_CALENDAR_SUGGESTIONS_ENABLED` | Optional. See [Google Calendar suggestions](#google-calendar-suggestions-optional).                                                                                                                                                              |
| `FIREBASE_DEPLOY_ONLY`                                                        | Optional. What `deploy.yml` deploys; defaults to `hosting,firestore:rules,firestore:indexes,functions`. Set it to `firestore:rules,firestore:indexes,functions` when the web app is [hosted on Vercel](#hosting-the-web-app-on-vercel-optional). |
| `FIREBASE_PREVIEW_CHANNELS`                                                   | Optional. `false` turns off preview channels, for example when Vercel already builds a preview for each pull request.                                                                                                                            |
| `FIREBASE_SITE_URL`                                                           | Optional. The production URL the smoke check fetches, such as a custom domain; defaults to `https://<FIREBASE_PROJECT_ID>.web.app`.                                                                                                              |

`functions/.env` is ignored by Git, so the deploy workflow writes it from `FUNCTIONS_REGION`, `ENFORCE_APP_CHECK`, `DEMO_MODE`, and `DEMO_PROJECT_ID`. Params you leave unset keep their defaults.

The deploy runs `firebase deploy --force`, so the CLI deletes Functions that are no longer in the source without asking, including the ones left behind when you change `FUNCTIONS_REGION`.

#### Run the first deploy

If you deployed by hand before, compare your local `functions/.env` with the variables you set. The workflow writes only the params it has variables for, so a param you set by hand but have no variable for goes back to its default on the first deploy.

> ⚠️ **Check demo mode before you deploy.** Set `DEMO_MODE=true` and `DEMO_PROJECT_ID` only on a project dedicated to a public demo. Every night, the reset deletes all Auth users and Firestore data in that project and seeds sample data. On a project with real data, leave both unset. `VITE_DEMO_MODE` only changes the web app, but keep it in line with the Functions params so the banner matches what the project does.

Then run the workflow by hand: on the **Actions** tab, open **Deploy** and choose **Run workflow** on `main`. If you added required reviewers to `production`, approve the run. When it succeeds, the run summary shows the deployed version and URL, and the Firebase console shows the new deploy under Functions, and under Hosting if you deploy it. If only the smoke check fails, the deploy itself went through: open the site and the step's log, which names what did not match. From then on, every push to `main` deploys on its own once its quality checks pass.

If the run shows as **skipped**, GitHub cannot see `FIREBASE_PROJECT_ID`. Check that you set it as a repository variable, not only on an environment.

### Hosting the web app on Vercel (optional)

You can serve the web app from [Vercel](https://vercel.com) instead of Firebase Hosting. Firestore, Auth, and the callable Functions stay in your Firebase project, so still deploy them with `npx firebase deploy --only firestore:rules,firestore:indexes,functions`.

1. Import the repository as a Vercel project. `vercel.json` sets the Vite build, the `dist/` output, the rewrite of every path to `index.html`, and the same response headers as `firebase.json`.
2. Add the `VITE_*` values from step 3 above as Vercel environment variables for Production (and Preview, if previews should reach the same project). Set the Node.js version to 22.x or 24.x.
3. Add the Vercel domain under Authentication → Settings → Authorized domains in the Firebase console, or Google sign-in fails with `auth/unauthorized-domain`. The same list decides where email verification links may return: on an unlisted domain, verification emails still send but end on Firebase's confirmation page instead of returning to the app with the invitation link.

**Preview deployments.** Firebase authorized domains do not accept wildcards, and every Vercel preview gets its own hostname, so Google sign-in cannot work on previews. Set `VITE_GOOGLE_SIGN_IN_ENABLED=false` for the Preview environment only. Preview builds then hide the Google button, and reviewers sign in with email and password (or the demo accounts in [Demo mode](#demo-mode-optional)). Leave the variable unset for Production, where Google sign-in stays on. The flag is read at build time, so redeploy after you change it.

Previews run the pull request's web app against the rules, indexes, and Functions already deployed to the Firebase project. They do not deploy those, so test changes to them with the emulators (see [Contributing](../CONTRIBUTING.md#run-the-tests)).

To let reviewers without a Vercel account open previews, turn off Vercel Authentication under Settings → Deployment Protection. The bundle only holds the public Firebase web config. Keep Git fork protection on (Settings → Git), so pull requests from forks build only after a team member approves them; otherwise a fork could run its own build code with access to the Preview environment variables.

`firebase.json` and `vercel.json` each define the headers for their own host. When you change the headers or rewrites in one, change the other too.

To run the deployment as a public demo that resets every day, see [Demo mode](#demo-mode-optional).

### Demo mode (optional)

Demo mode turns a deployment into a public, self-resetting demo, like the one at <https://ticknest-pi.vercel.app>. Every day the scheduled `resetDemo` Function wipes the project and seeds it with sample data: the demo accounts listed in `functions/src/demo/accounts.ts` (an owner, a manager, and three members in different timezones, all with the password `ticknest-demo`), clients, projects, tasks, a pending invitation, about three months of weekday time entries ending on the reset day, budgets for every account (active, upcoming, past, and archived, some behind and some over target), and holiday and sick leave for every account (approved, pending, rejected, and cancelled requests, past and upcoming, with no time logged on days off) plus a few leave allowances. Time off only shows in the app when `VITE_FEATURE_TIME_OFF_ENABLED=true`. The web app shows a banner with the next reset time, the demo accounts with one-click sign-in on the sign-in screen, and links to this repository, the author's Buy Me a Coffee page, and contact details. The links and contact details are in `src/lib/demo.ts`; change them if you run your own demo. Sign-up stays enabled; accounts that visitors create are removed at the next reset.

Demo mode is off by default. With the flags unset or `false`, `resetDemo` still deploys but does nothing, and the web app shows no demo UI.

> ⚠️ **Use a Firebase project dedicated to the demo.** Every reset deletes **all** Firebase Authentication users and **all** Cloud Firestore data in the project, not only the demo data. Never enable demo mode on a project with real users or data.

To enable it:

1. Create a separate Firebase project for the demo and configure it as described in [Configure your Firebase project](#configure-your-firebase-project).
2. Set the Functions params for that project. Putting them in `functions/.env.<project-id>` instead of `functions/.env` means the Firebase CLI only loads them when you deploy to that project:

   ```sh
   DEMO_MODE=true
   DEMO_PROJECT_ID=<project-id>
   ```

3. Deploy the Functions with `npx firebase deploy --only functions`. The first deploy of a scheduled Function enables the Cloud Scheduler API and creates the job.
4. Set `VITE_DEMO_MODE=true` in the web app's environment (the Vercel environment variables, or `.env.local` for Firebase Hosting) and redeploy the web app. The flag is read at build time, so changing it needs a new build.
5. Wait for the first scheduled reset, or [trigger one manually](#triggering-a-reset-manually), to seed the data.

**How the guard works.** `resetDemo` only wipes the project when `DEMO_MODE` is `true` **and** `DEMO_PROJECT_ID` equals the project ID the Function is running in. Otherwise it logs why it skipped and returns. The second check exists because `DEMO_MODE=true` alone is easy to carry over to the wrong project, for example by copying `functions/.env` or running `firebase use` before a deploy. A project ID must be typed on purpose and only matches one project. The guard lives in `functions/src/demo/guard.ts`.

**Schedule.** The reset runs daily at 03:00 Europe/Warsaw. To change it, edit `DEMO_RESET_HOUR` and `DEMO_RESET_TIME_ZONE` in `functions/src/demo/schedule.ts`, then redeploy both the Functions and the web app, since the banner reads the same values to show the next reset. The banner assumes one reset a day, so keep the schedule daily.

<a id="triggering-a-reset-manually"></a>**Triggering a reset manually.** Open Cloud Scheduler in the Google Cloud console for the demo project and choose **Force run** on the `firebase-schedule-resetDemo-<region>` job, or run:

```sh
gcloud scheduler jobs run firebase-schedule-resetDemo-europe-west1 --location=europe-west1 --project=<project-id>
```

Replace `europe-west1` with your [Functions region](#functions-region). The run still goes through the guard. Check the `resetDemo` logs to confirm the reset and see how many users and documents were deleted and seeded.

**Costs.** Cloud Scheduler gives each billing account a few free jobs per month and bills each additional job monthly; see [Cloud Scheduler pricing](https://cloud.google.com/scheduler/pricing). Each reset reads and deletes every document in the project, then writes the seed, about 1,700 documents. Anything visitors added that day is deleted too. That fits within the Firestore no-cost daily quota for a lightly used demo, but heavy traffic adds to it. The Function itself runs for a short time once a day. Set a budget alert on the demo project, as for any project (see [Costs](#costs)).

**Preview deployments.** Vercel preview deployments use the same `VITE_*` values as Production when you set them for Preview, so they connect to the demo project, show demo data, and lose any changes at the next reset. There is no separate staging project ([#106](https://github.com/kacper-szewczyk/Tickness/issues/106)): the daily reset clears anything a preview writes, so do not use previews to test anything that needs data to persist. Previews hide Google sign-in (see [Hosting the web app on Vercel](#hosting-the-web-app-on-vercel-optional)); use the demo accounts instead.

**Turning demo mode off.**

1. Set `DEMO_MODE=false` (or remove both params) and redeploy the Functions. `resetDemo` keeps running on schedule but skips the reset. To remove the job too, run `npx firebase functions:delete resetDemo --region <region>`.
2. Set `VITE_DEMO_MODE=false` and redeploy the web app to remove the banner and the demo accounts from sign-in.
3. The last seeded data and the demo accounts stay in the project. Delete them, or the whole project (see [Teardown](#teardown)), if you no longer need them.

#### Traffic spikes

A launch post can send thousands of visitors to the demo in a few hours. Prepare the demo project before you announce it, and know what to do if the bill starts to climb.

**Before a launch.** Tick these off on the demo project and record what you set.

- [ ] **Budget alert.** In Google Cloud Billing, create a budget scoped to the demo project only, with email alerts at 50%, 90%, and 100% of an amount you are willing to lose in a month (see [Set a budget alert](#set-a-budget-alert)). A budget alert notifies you; it does not stop spending. The public demo's budget is **$10 a month**, with email alerts at 50%, 90%, and 100% of actual spend to the maintainer.
- [ ] **App Check.** Follow [App Check](#app-check-optional), then enforce it for both Cloud Firestore (in the Firebase console) and the callable Functions (`ENFORCE_APP_CHECK=true`). Check that the App Check metrics show nearly all requests as verified. Without enforcement, anyone can sign in with the published demo password and script writes directly against Firestore.
- [ ] **Quotas and limits.** Firestore has no per-user or per-IP write limit you can set. The limits that apply are the [Firestore quotas](https://firebase.google.com/docs/firestore/quotas), the Firebase Authentication sign-in limits (an IP that signs in too often gets `auth/too-many-requests`), and `maxInstances: 3` on every callable Function, which caps their compute but means requests queue or fail with `resource-exhausted` under heavy load. The web app shows those as a "demo is busy" message with a link to this repository. Compare them with the [load test](#load-test) numbers.
- [x] **Load test.** Run `npm run demo:load-test` with the emulators running (see [Load test](#load-test)). The results below are from such a run. A run against a dedicated test project, not the emulators, would give production-like latency; it is optional.

**If the budget alert fires or the demo is overwhelmed**, pause it:

1. Set `VITE_DEMO_PAUSED=true` next to `VITE_DEMO_MODE=true` in the web app's environment (Vercel, the GitHub `production` environment variables, or `.env.local` for Firebase Hosting) and redeploy the web app. The flag is read at build time.
2. The app is then replaced by a "demo paused" page that links to the repository. It loads no Firebase code and makes no Firebase requests, so honest traffic stops costing anything.
3. Tabs that were already open keep working until they are reloaded. With App Check enforced, scripts that bypass the web app are rejected. Without it, they keep working; if spending continues, disable the sign-in providers in Firebase Authentication as well.
4. When traffic drops, set `VITE_DEMO_PAUSED=false` (or remove it) and redeploy. The next daily reset clears whatever the spike wrote.

`VITE_DEMO_PAUSED` has no effect unless `VITE_DEMO_MODE=true`, so it cannot take a real deployment offline by mistake.

**Crashes and outages.** A render error anywhere in the app shows a "Something went wrong" page with a reload button instead of a blank screen. Firestore and Functions `resource-exhausted` and `unavailable` errors show a "busy or unreachable" message. In demo builds, both point visitors to this repository.

<a id="load-test"></a>**Load test.** `npm run demo:load-test` seeds the local emulators with the demo, then runs many virtual visitors at once. Each one uses the Firebase client SDK with the deployed rules, like a browser tab: it signs in with a demo account, loads its workspaces, runs the "last 30 days" report, starts a timer, waits two seconds, and stops it. It then adds bulk time entries and accounts, and times the daily reset on them. Options: `--visitors` (default 200), `--concurrency` (default 50), `--timer-ms`, `--extra-entries` (default 20,000), and `--skip-reset`. It only connects to emulators on this machine and wipes their data.

Result on 2026-11-12 (Apple Silicon laptop, Firestore and Auth emulators, 200 visitors, 50 at a time):

| Step             | p50 ms | p95 ms | max ms |
| ---------------- | -----: | -----: | -----: |
| Sign in          |    755 |  1,325 |  1,364 |
| Load workspaces  |    377 |    693 |  1,000 |
| Workspace doc    |    300 |    624 |    781 |
| Report (30 days) |    777 |  3,548 |  4,477 |
| Start timer      |    377 |  1,284 |  2,674 |
| Stop timer       |    557 |    893 |    931 |

All 200 visitors finished in 16.8 s with no Firestore, rules, or Auth errors. 180 of the 200 timer starts were refused because that demo account already had a running timer. That is expected: visitors share five demo accounts, each account can run one timer at a time, and the web app shows the other visitor's running timer instead. The reset then deleted 205 accounts and 21,768 documents and reseeded the demo in 44 s, well inside the `resetDemo` timeout of 540 s; the reset time grows roughly linearly with the number of documents.

The emulators run on one machine and enforce no quotas, so these numbers show that the rules, queries, and reset cope with concurrent use and a large day of data. They do not predict production latency or cost. Point a copy of the script at a dedicated test project before relying on it for capacity planning.

### Feature flags (optional)

Feature flags hide whole features from the web app. Each has a default: budgets is on unless its variable is `false`, and time off is off unless its variable is `true`, so a deployment that sets nothing behaves as before time off existed. Set them like the other `VITE_*` values: in `.env.local`, as Vercel environment variables, or as GitHub repository variables for the deploy and preview workflows. Flags are read at build time, so redeploy the web app after you change one.

| Variable                                    | Feature                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_FEATURE_BUDGETS_ENABLED`              | Budgets. `false` hides the My budgets, Budget progress and Budgets pages, and budget mentions in the role and settings copy.                                                                                                                                                                                                  |
| `VITE_FEATURE_TIME_OFF_ENABLED`             | Time off. Only `true` shows the Time off page (requests and balances), the Time-off approvals and Team time off pages for owners and managers, and the Leave types card in the owner's settings. With it on, approved leave also lowers budget targets. Off by default.                                                       |
| `VITE_FEATURE_ATTENDANCE_ENABLED`           | [Attendance](#attendance-optional). Only `true` offers the owner's Clock in and out setting; a workspace that turns it on gets the Clock in button and the Attendance page. Turn it on together with `ENABLE_ATTENDANCE`. Off by default.                                                                                     |
| `VITE_FEATURE_INVOICING_ENABLED`            | Invoicing. Only `true` shows the Billing details section in the client drawer (legal name, tax ID, address, invoice email, currency), notes on clients that lack what an automatic invoice needs, the Rates page and amounts in Reports for owners and managers. Turn it on together with `ENABLE_INVOICING`. Off by default. |
| `VITE_FEATURE_CALENDAR_SUGGESTIONS_ENABLED` | Google Calendar suggestions. Only `true` shows the Google Calendar suggestions card in Settings and the suggested entries on the Timesheet, and only when an [OAuth client ID](#google-calendar-suggestions-optional) is set. Off by default.                                                                                 |
| `VITE_FEATURE_MCP_ENABLED`                  | Connected apps. Only `true` shows the Connected apps card in Settings: the [MCP server](#mcp-server-for-ai-agents-optional) URL and the user's connected AI apps. Turn it on together with `ENABLE_MCP`. Off by default.                                                                                                      |

A flag only hides the feature in the web app. It does not delete data or change Firestore rules or Functions: existing budgets and time off stay in Firestore and come back when the flag is turned on again. The time-off rules and callables deploy with the rest, whatever the flag says. In code, read flags through `isFeatureEnabled` in `src/lib/featureFlags.ts`.

### Attendance (optional)

With attendance on, people clock in and out, and owners and managers see everyone's hours on the Attendance page. It is separate from project timers: clocking in starts no timer, and neither changes the other.

1. Add `ENABLE_ATTENDANCE=true` to `functions/.env` and set `VITE_FEATURE_ATTENDANCE_ENABLED=true` for the web app. The deploy workflow sets both from the `VITE_FEATURE_ATTENDANCE_ENABLED` repository variable.
2. Deploy the rules, indexes, Functions and the web app: `npx firebase deploy --only firestore:rules,firestore:indexes,functions,hosting`.
3. As a workspace owner, turn on **Settings → Workspace → Clock in and out**. Other people see it after they reload Tickness.

**Print QR code** on the Attendance page prints a code to put up by the entrance. Scanning it opens a clock-in screen; people sign in with their own account and tap the button themselves. The code is a shortcut, not proof of being on site: it never changes, so it also works from a photo. For a code that does change, use a tablet, described next. Each shift notes whether the printed code was used, but that comes from the browser, so treat it as information rather than evidence.

**Kiosk and PINs** on the Attendance page connects a shared tablet, where people clock in and out with a PIN instead of signing in:

1. As an owner or manager, name the tablet and choose **Add tablet**. You get a code that works once, for 15 minutes.
2. On the tablet, open your app's address followed by `/?kiosk`, in a browser where nobody is signed in to Tickness, and type the code. Keep that address as the bookmark or start page: an installed Tickness app opens the sign-in screen instead.
3. Create a PIN for each person in the same dialog and hand it out. Anyone can also get a new one for themselves with **My PIN**. Tickness picks the six digits and shows them once.

Use the tablet's own kiosk or guided-access mode to keep people in that page and the screen awake. The tablet needs an internet connection to clock anyone in.

The tablet also shows a QR code that changes every 30 seconds. People scan it with their phone and clock in with their own account, without a PIN. A code stops working about two minutes after it leaves the screen, so a saved photo is no use later, though someone at the entrance can still send a fresh one to a colleague. If a code has expired by the time someone has signed in, they scan again. The server checks the code, so a shift marked with it came from a code that was on that tablet minutes earlier. Other ways of clocking in keep working: nothing makes people use the tablet.

The tablet is signed in as nobody and cannot read any data. It holds a random key that can only send PINs and sign its QR codes, and it learns a person's name and whether they are clocked in only from their PIN. **Disconnect** makes the key useless at once, for example when a tablet is lost. Each tablet accepts 10 wrong PINs, then one more every 10 minutes; until then it refuses correct PINs too, and people can clock in on their phone. PINs and keys are stored only as hashes that no client can read. A six-digit PIN is still short, so someone with a copy of the whole database could work PINs out, and make QR codes; replace all PINs and connect the tablets again if that happens. A PIN shows who typed it, not who stood there: people can share theirs.

Times are the server's. A shift still open after 16 hours counts as a missing clock-out: it has no end time and adds no hours. Breaks are made by clocking out and in again. Owners and managers fix wrong or missing times with **Correct** next to a shift. It asks for a reason, and **Corrected** then shows the old times, the new ones, who changed them and why, to the member as well. Shifts nobody clocked in to cannot be added. Turning attendance off in a workspace keeps the recorded shifts, and anyone still clocked in can clock out.

### Google Calendar suggestions (optional)

Members can connect their Google Calendar and see the week's meetings as suggested entries on the Timesheet. Each suggestion shows the event's title, time and duration; **Accept** opens the entry dialog filled in with them, and **Dismiss** hides the event for good. Nothing is logged automatically. When a member accepts an occurrence of a recurring meeting and picks a project, later occurrences arrive with that project and task already chosen.

Once connected, the Settings card also offers:

- **Calendars.** Members choose which of their calendars suggestions come from, up to 20 (the primary calendar until they choose). A meeting that appears in more than one chosen calendar is suggested once, matched by its iCalendar UID and start time. A chosen calendar the member has since unsubscribed from is skipped.
- **Keyword rules.** Up to 50 rules such as "standup" → Internal / Meetings. When an event's title contains the keyword (ignoring case), its suggestion arrives with that project and task. The project remembered for a recurring meeting always wins over a keyword; the first matching rule applies otherwise.
- **Accept all.** Each day of suggestions has an **Accept all** button for the suggestions that already have a project. After a confirmation that shows the count and total time, it saves them one by one through `saveManualTimeEntry` and lists any it skipped, for example because two meetings overlap.

Only events that have ended, start and end on the same day, and do not overlap one of the member's entries are suggested. All-day events, declined events, events marked "free", cancelled events, out-of-office and working-location entries are skipped, and so are days of approved full-day leave when [time off](#feature-flags-optional) is on.

**Privacy.** The browser asks Google for the read-only `calendar.events.readonly` and `calendar.calendarlist.readonly` scopes with the [Google Identity Services token client](https://developers.google.com/identity/oauth2/web/guides/use-token-model) and calls the Calendar API itself, requesting only each event's ID, iCalendar UID, series ID, title, times, status, free/busy flag and the member's own response, and each calendar's ID, name and primary flag. Calendar names are shown in the picker and not stored. No Cloud Function is involved, no refresh token exists, and no event content is stored: the short-lived access token (about an hour) stays in the tab's session storage, and Firestore keeps only the chosen calendar IDs, dismissed event IDs, recurring-event projects and keyword rules in `calendarPreferences/{uid}` (see the [data model](firestore-data-model.md)). After the token expires, the member clicks **Reconnect**; Google skips the consent screen once access was granted. Disconnecting in Settings revokes the token with Google when the tab still holds one, and deletes the stored IDs, mappings and rules. Members who connected before the calendar list scope was added are asked to reconnect once, and Google shows the consent screen for the new scope.

The feature is experimental: it is hidden unless `VITE_FEATURE_CALENDAR_SUGGESTIONS_ENABLED` is `true` and an OAuth client ID is set, and it is always hidden in [demo mode](#demo-mode-optional). To turn it on:

1. In the [Google Cloud console](https://console.cloud.google.com/), select the Google Cloud project behind your Firebase project (or any project you control) and enable the **Google Calendar API**.
2. Under **Google Auth Platform** (APIs & Services → OAuth consent screen), set up the consent screen if you have not already. Add the `.../auth/calendar.events.readonly` and `.../auth/calendar.calendarlist.readonly` scopes under **Data access**.
   - **Internal** (Google Workspace only): every account in your Workspace domain can connect, with no Google verification.
   - **External, Testing**: up to 100 test users you list under **Audience** can connect, with no verification. Good for a small team with Gmail accounts.
   - **External, In production**: calendar scopes are "sensitive", so until Google [verifies the app](https://support.google.com/cloud/answer/13463073) users see an "unverified app" warning and the app is limited to 100 users. Public instances should go through verification.
3. Under **Clients**, create an OAuth client of type **Web application**. Add every origin the app is served from under **Authorized JavaScript origins**, for example `https://<project-id>.web.app` and your custom or Vercel domain. No redirect URI is needed. A Vercel preview's hostname changes per deployment, so the feature works only on origins you list.
4. Set `VITE_GOOGLE_CALENDAR_CLIENT_ID` to the client ID (it ends in `.apps.googleusercontent.com`) and `VITE_FEATURE_CALENDAR_SUGGESTIONS_ENABLED` to `true` in `.env.local`, as Vercel environment variables, or as repository variables for the deploy workflow, and rebuild the web app. The client ID is public; there is no client secret to store.
5. Deploy the Firestore rules (`npx firebase deploy --only firestore:rules`) so members can save their calendar settings.

Members then connect from **Settings → Integrations → Google Calendar suggestions**, separately in each workspace. Signing in to Tickness with Google does not grant Calendar access; it is always a separate consent.

### Billable rates (optional)

Rates and amounts need two Functions, which are off by default: `syncTimeEntryRate`, a Firestore trigger that saves the rate and amount of each completed billable entry in `entryRates`, and the `recalculateEntryRates` callable behind the Rates page's **Recalculate amounts**. Unless `functions/.env` sets `ENABLE_INVOICING=true`, neither is exported, so nothing is deployed and time entry writes trigger nothing.

To turn them on, add `ENABLE_INVOICING=true` to `functions/.env`, set `VITE_FEATURE_INVOICING_ENABLED=true` for the web app, then deploy the indexes, Functions and the web app: `npx firebase deploy --only firestore:indexes,functions` plus your usual web deploy. The trigger is a 2nd-gen Firestore trigger; the first deploy enables Eventarc and may ask you to retry once while its permissions propagate. With [GitHub Actions](#deploy-from-github-actions-optional), the `VITE_FEATURE_INVOICING_ENABLED` variable sets both.

With rates on, owners' and managers' CSV exports carry each entry's hourly rate, amount and currency, and the **Billable summary** button in Reports (and **Download summary CSV** on the Invoices page) downloads a client's billable hours as invoice lines with the client's billing details, for any invoicing tool. Both are built in the browser from data the user can already read; nothing is sent anywhere, and they need no extra Functions or indexes. Treat the files like other report exports: they hold amounts and, for a private-person client, their name and address.

#### Invoices in Fakturownia, inFakt or iFirma

With invoicing on, the owner can also create invoices in an invoicing service: [Fakturownia](https://fakturownia.pl), [inFakt](https://www.infakt.pl) or [iFirma](https://www.ifirma.pl). Each service is a connector in `functions/src/invoicing/connectors`, and a workspace connects one at a time. The same `ENABLE_INVOICING=true` exports nine owner-only callables: `listInvoicingConnectors`, `connectInvoicing`, `disconnectInvoicing`, `previewInvoice`, `createInvoice`, `correctInvoice`, `ignoreInvoiceEntryChanges`, `refreshInvoice` and `listInvoicingExemptions`. The Fakturownia callables of earlier versions (`connectFakturownia`, `previewFakturowniaInvoice` and the others) stay exported, so browser tabs opened before an update keep working. Deploy the indexes with them: previews need the `timeEntries` `clientId` + `startAt` index.

1. In Fakturownia, fill in your company details under **Settings › Company details** (_Ustawienia › Dane firmy_): every invoice takes its seller from there, and Fakturownia rejects invoices without one. Then open **Settings › Account settings › Integration** and copy the API token (_Kod autoryzacyjny API_).
2. In Tickness, open **Settings → Integrations → Invoicing service** as the workspace owner and enter the account address (`mycompany` or `mycompany.fakturownia.pl`) and the token. The callable checks them with Fakturownia before saving.
3. Complete each client's billing details, then create invoices from the **Invoices** page.

Invoice numbers: the service numbers each invoice in its own series unless the owner types a number. After switching services, the first VAT invoice and the first proforma in the new service have a number filled in that continues the old service's series: `FV 12/12/2026` is followed by `FV 13/12/2026`, and by `FV 1/01/2027` in a new month or year. It is a guess from the last number, so check it, or set the new service's own numbering to continue the series and clear the field. Tickness refuses a number that another invoice of the same kind already has.

Data handling: the token is stored in `integrationSecrets/fakturownia` (each service's credentials in `integrationSecrets/{connectorId}`), which Firestore rules deny to every web client; only Functions read it, and they never log it. Invoices send the client's billing details (name, tax ID, address, invoice email) and line names (project and task names, or the name you type) to Fakturownia. Each line is sent with its quantity, net unit price, net total and gross total (net plus VAT rounded to the grosz), so Fakturownia's totals match the preview. A correction repeats the buyer of the invoice it corrects, as Fakturownia stored it. Tickness never sends invoices to KSeF: Fakturownia does, according to the account's own KSeF setting. Disconnecting deletes the token; invoices already created stay in both places, so their entries are never invoiced twice, even after switching to another service. Each invoice remembers its service (`provider`), and only that service, while connected, can refresh or correct it.

Errors: a rejected token, an unknown account, or a validation error from Fakturownia (HTTP 422, such as an invalid tax ID) is shown to the owner with Fakturownia's own message, and nothing is recorded. A missing seller gets its own message that points to the company details. If a request fails between Fakturownia and Firestore, the invoice stays listed as **Not confirmed** and its entries become free again after 10 minutes. Check Fakturownia before invoicing them again.

To try it without a real account, open a Fakturownia trial account and turn on KSeF's demo mode in its settings, so nothing reaches the production KSeF.

##### inFakt

1. In inFakt, open **Settings › Other options › API** (_Ustawienia › Inne opcje › API_) and create an API key with the `api:invoices:read` and `api:invoices:write` scopes. Your company details in inFakt are the seller of every invoice.
2. In Tickness, open **Settings → Invoicing service** as the workspace owner and enter the key. The callable checks it with inFakt before saving.
3. Complete each client's billing details, then create invoices from the **Invoices** page.

inFakt creates every invoice as a draft. For a VAT invoice the owner can tick **Send to KSeF now**, which is off by default: inFakt then sends the invoice to KSeF as soon as it creates it, and the invoice list shows its KSeF status after **Refresh**. A failed submission does not fail the invoice; inFakt reports it as the KSeF status `error`, and the owner fixes and sends it in inFakt. At the exempt (`zw`) rate the owner chooses the reason for the exemption from those selected in inFakt's settings; Tickness lists them with `listInvoicingExemptions`. When entries of an issued VAT invoice change, the owner can create a correction in inFakt from the Invoices page. Besides the reason in their own words, which inFakt prints as the correction's notes, the owner chooses its kind: a mistake on the invoice (inFakt's `mistake`), such as hours recorded wrongly, or another reason (`other`), such as a discount agreed later. The correction holds only the changed lines, each as invoiced and as corrected, and the buyer is the corrected invoice's client as inFakt stored it. Like an invoice, it is a draft unless the owner ticks **Send to KSeF now**. inFakt refuses a correction that would change a VAT return already filed; the owner then corrects that invoice in inFakt. inFakt invoices have no link in the list, since inFakt's public links use up the account's print quota.

Data handling: the key is stored in `integrationSecrets/infakt` like Fakturownia's token, and is sent only to inFakt in the `X-inFakt-ApiKey` header. Invoices send the client's billing details (name, tax ID, address, but not the invoice email) and line names to inFakt, each line with its hours, net unit price, net total, VAT and gross total in minor units, so inFakt's totals match the preview. A number the owner chose is sent with inFakt's duplicate-number check.

Errors: a rejected key (HTTP 401 or 403) and inFakt's validation errors (HTTP 422) are shown with inFakt's own message, and nothing is recorded. So are an account without API access or over its document limit (HTTP 402) and one whose email or identity is not verified (HTTP 423). The rate limit (HTTP 429) asks the owner to try again later.

To try it without a real account, open an account in [inFakt's sandbox](https://konto.sandbox-infakt.pl/rejestracja), which is connected to the test KSeF, create a key there, and set `INFAKT_API_URL=https://api.sandbox-infakt.pl/v3` in `functions/.env` (or `functions/.env.local` for the emulators) before deploying the Functions. The account label in Settings then shows the sandbox host. The sandbox allows 2,500 invoices a month.

##### iFirma

1. In iFirma, open **Tools › API › API keys** (_Narzędzia › API › Klucze API_) and generate the key for invoices (_faktura_). Your company details in iFirma are the seller of every invoice.
2. In Tickness, open **Settings → Invoicing service** as the workspace owner and enter your iFirma login and the key. The callable checks them with a signed read of today's invoices before saving.
3. Complete each client's billing details, then create invoices from the **Invoices** page.

VAT invoices in PLN go to iFirma's domestic invoice, and in any other currency to its invoice in a foreign currency, with the NBP table A rate of the last business day before the issue date, which Tickness fetches from `api.nbp.pl` and iFirma prints. Proformas are domestic ones in PLN only; the Invoices page says so for a client billed in another currency. Invoices are paid by transfer, without the recipient's signature, in the account's default numbering series. **Send to KSeF now** works as for inFakt. At the exempt (`zw`) rate the owner picks the legal basis iFirma prints from a list, or chooses _Other_ and types it. iFirma numbers an invoice from a counter in its series, so a number the owner chooses is sent as its counter (13 for `FV 13/12/2026`); when the number iFirma builds differs, the invoice list shows the number the owner chose, so the owner can fix the series in iFirma. iFirma answers a new invoice with its ID only, so Tickness reads the number and the KSeF status and number from the list of that day's invoices. iFirma invoices have no link in the list.

At the not-subject (`np`) rate, an invoice goes to iFirma's export-of-services invoice, in PLN or another currency (at the same NBP rate): for a buyer in another EU country the one for services under art. 28b, with the note _Odwrotne obciążenie / Reverse charge_, and for a buyer outside the EU the one for services supplied abroad, marked as supplied under art. 28b, with the note _Usługa niepodlegająca opodatkowaniu w Polsce / Not subject to Polish VAT_. The buyer's country in its billing details decides which. An EU business needs its EU VAT number (an EU VAT tax ID kind) for it; for a private person the owner judges whether `np` applies. iFirma refuses `np` for a buyer in Poland and on a proforma. The invoice is in English with the Polish line names, its service name is the first line's name, and its tax point is the sale date. These invoices are read back from the same list and can't be corrected from Tickness.

Corrections work for domestic VAT invoices in PLN only, because iFirma's API documents no correction of an invoice in a foreign currency; for those the Invoices page says to correct the invoice in iFirma and then ignore the changes. Tickness sends iFirma every line of the invoice as it should be, unchanged lines too. A correction that fixes a mistake goes with iFirma's reason _POMYLKI_ and one for another reason with _OBOW_RABAT_ (a discount); the owner's own reason is printed in the notes. Tickness sends the conditions of the correction as met by its issue date (_SpelnionoWarunki_), so check them in iFirma for a correction that lowers the amount before the client has agreed to it. The correction gets the next number of the account's default series, and **Send to KSeF now** works as for invoices. Tickness reads the correction's number from the same list as invoices; until it shows there, the correction is listed with its iFirma ID, and **Refresh** reads its number later.

Data handling: the login and key are stored in `integrationSecrets/ifirma`, and the key is never sent: each request carries an HMAC-SHA1 signature made with it in iFirma's `Authentication` header. Invoices send the client's billing details (name, tax ID, address and invoice email, from which iFirma adds or matches the contractor) and line names to iFirma, each line with its hours and net unit price. An `np` invoice also sends the buyer's country name. Corrections send the lines and the owner's reason; iFirma takes the buyer from the corrected invoice. The NBP lookup sends only the currency code and dates.

Errors: iFirma reports an error as a code in the answer. A wrong login or key (codes 400 to 403) is shown as rejected credentials, and validation errors (codes 200 to 202, or 499 for terms not accepted) with iFirma's own message; nothing is recorded. iFirma allows 100 API requests a minute and 15,000 a day; a refused request asks the owner to try again later. The basic API access covers fewer than 1,000 invoices a month.

iFirma has no sandbox. To try it without your company's account, use an iFirma trial account, and leave **Send to KSeF now** off while you try it.

Cost: with it on, every time entry write invokes the trigger once, which reads the entry's saved amount and, for a new or re-assigned billable entry, up to five rate documents and its client. A workspace without a default currency costs one extra read per completed entry. The trigger also reads the entry's `invoicedEntries` document, and for an invoiced entry the saved amount and the invoice's changed count. Entries saved before rates were set have no amount until an owner or manager reapplies the current rates for their date range.

### MCP server for AI agents (optional)

The MCP server lets people connect an AI app, such as Claude, ChatGPT, Claude Code or Cursor, to Tickness and work with their time through it. It runs as the `mcp` HTTP function in your own Firebase project, next to the callable Functions. It is off by default: unless `ENABLE_MCP=true`, the function and its callables are not exported, so nothing is deployed.

**How it works.** The function is an MCP server (stateless Streamable HTTP) and a small OAuth 2.1 authorization server. An AI app registers itself (dynamic client registration), then sends the user to your web app, which asks them to sign in and approve the connection. The app gets an access token, valid for an hour, and a refresh token. Every refresh extends the connection, and one unused for 30 days expires. The server acts as the signed-in user: it signs in to Firestore as them, so `firestore.rules` decide what each tool can read and write, exactly as in the web app. A member removed from a workspace loses it in their AI apps too. Tokens are random and stored only as SHA-256 hashes in the server-only `mcpGrants` collection; users see and disconnect their apps under **Settings → Integrations → Connected apps**, which revokes them at once. Expired requests, codes and connections are deleted by Firestore TTL policies (`firestore.indexes.json`). The MCP endpoint cannot require App Check, because AI apps call it directly; each OAuth endpoint has a per-caller rate limit.

To turn it on:

1. Add to `functions/.env`:

   ```sh
   ENABLE_MCP=true
   # The web app's URL; the consent page is served there.
   APP_URL=https://tickness.example.com
   # The Web app's API key and app ID, as VITE_FIREBASE_API_KEY and VITE_FIREBASE_APP_ID.
   WEB_API_KEY=...
   # Only needed when App Check is enforced on Firestore: the server then attaches App Check tokens itself.
   WEB_APP_ID=...
   ```

2. Let the Functions service account create tokens for itself: it signs a custom token to sign in as each user (and an App Check token when `WEB_APP_ID` is set). Functions use the Compute Engine default service account unless you changed it:

   ```sh
   gcloud iam service-accounts add-iam-policy-binding <project-number>-compute@developer.gserviceaccount.com \
     --member=serviceAccount:<project-number>-compute@developer.gserviceaccount.com \
     --role=roles/iam.serviceAccountTokenCreator --project <project-id>
   ```

3. Set `VITE_FEATURE_MCP_ENABLED=true` for the web app, then deploy the indexes (for the TTL policies), Functions and the web app: `npx firebase deploy --only firestore:indexes,functions` plus your usual web deploy. With [GitHub Actions](#deploy-from-github-actions-optional), set the `ENABLE_MCP` variable to `true` instead; the workflow writes these params and the flag.

#### Connect an AI app

Each person connects their own AI app; nobody shares a connection. Copy the server URL from **Settings → Integrations → Connected apps** in Tickness (`https://<region>-<project-id>.cloudfunctions.net/mcp`), then add it in the app:

- **Claude (claude.ai and Claude Desktop):** in **Settings → Connectors**, choose **Add custom connector**, paste the URL and select **Connect**. A connector added on claude.ai is also available in Claude Desktop and the mobile apps. On Team and Enterprise plans an organization owner may have to add it first.
- **Claude Code:** run `claude mcp add --transport http tickness <server URL>`, then type `/mcp` in Claude Code, pick `tickness` and choose to authenticate.
- **Cursor:** add the server to `~/.cursor/mcp.json` (every project) or `.cursor/mcp.json` (one project), then select **Connect** next to `tickness` in Cursor's MCP settings:

  ```json
  { "mcpServers": { "tickness": { "url": "<server URL>" } } }
  ```

- **ChatGPT:** custom connectors need developer mode. Turn it on under **Settings → Apps & Connectors → Advanced settings**, then create a connector with the URL and OAuth authentication. In Business and Enterprise workspaces an admin decides who can use developer mode.

The AI app then opens the Tickness sign-in page in a browser. Sign in, check the app's name and select **Allow**. The connection appears under **Settings → Integrations → Connected apps**, where **Disconnect** revokes it at once. If an app cannot find the sign-in page at the server URL, give it the function's Cloud Run URL instead (`https://mcp-<hash>.a.run.app`, shown for the `mcp` function in the Google Cloud console), which serves the same server at its root.

Then ask in plain words, such as "How many billable hours did I log for Maple last month?", "Log 9:00 to 11:30 yesterday on the Portal project" or "Stop my timer". Every tool takes a workspace ID, which the agent gets from `list_workspaces`.

#### Tools

**Read tools** change nothing:

- `list_workspaces`: the user's workspaces and their role in each.
- `list_members`: people in a workspace, with their uid and role, including those who left (`active: false`).
- `list_catalog`: clients, projects and tasks with their IDs; archived ones only with `includeArchived`.
- `list_time_entries`: completed entries in a date range, newest first, filtered by person, client, project, task or billable. Pages of up to 200 entries, with a cursor for the next page.
- `summarize_time`: total and billable hours in a date range, with the same filters, optionally grouped by day, week, client (with projects), project (with tasks), task or person. It adds time up with the same code as the Reports page.
- `get_timer`: the user's running timer, if any, and when it stops on its own.

Members see only their own time; owners and managers see everyone's, as on the Reports page. Days are counted in the member's time zone in the workspace (or a `timeZone` the agent passes), and weeks start on the workspace's week start. A range covers at most 366 days, and `summarize_time` refuses a range with more than 20,000 matching entries rather than return partial totals.

**Write tools** for time entries and the timer:

- `log_time_entry`: adds a completed entry, as the Add time form does.
- `edit_time_entry`: changes a completed entry; only the fields passed change.
- `start_timer`, `stop_timer` and `update_timer`: start the timer now, stop it, or change what the running timer is for.
- `continue_time_entry`: starts the timer again with an earlier entry's description, client, project, task and billable setting.

They follow the app's rules. New entries and timers are always the user's own. Everyone can edit their own completed entries, and the workspace owner can edit anyone's. An entry may not overlap the user's other entries or running timer, and a timer still stops on its own at the end of the day it started. Times are read as `YYYY-MM-DD HH:mm` in the member's time zone (or `timeZone`), or as ISO 8601 with an offset. Picking a task also sets its project and client, and its billable default unless `billable` is passed.

**Write tools** for the catalog, for the workspace owner only, as in the app: `create_client`, `update_client`, `create_project`, `update_project`, `create_task` and `update_task`. There are no delete tools: archive an item with `archived: true` instead, which keeps it on existing entries. New items can only be attached to active clients and projects.

**Cost.** Each MCP call is one Functions invocation and one Firestore read to check the token, plus the reads and writes of the tool itself. Listing entries reads at most 2,000 entries per page, and a summary reads every entry in its range (up to 50,000), so a year-long summary of a busy team costs a few thousand reads. A write tool reads a handful of documents and writes one to three. A team's normal use stays within the free quotas; the function scales to zero when unused.

### Functions region

Callable Functions deploy to `europe-west1` unless you choose another [Cloud Functions location](https://firebase.google.com/docs/functions/locations). The web app and the Functions must use the same region, or every callable request fails. To change it:

1. Create or edit `functions/.env` with `FUNCTIONS_REGION=<region>`, for example `FUNCTIONS_REGION=us-central1`.
2. Set `VITE_FIREBASE_FUNCTIONS_REGION` in `.env.local` to the same region.
3. Rebuild and run `npm run deploy:firebase`. When you move an existing project, the Firebase CLI offers to delete the Functions left in the old region; clients built for the old region stop working once they are removed.

The Emulator Suite serves Functions under the configured region, so keep both values aligned locally too. The emulator tests assume the default `europe-west1`.

### App Check (optional)

[Firebase App Check](https://firebase.google.com/docs/app-check) rejects requests that do not come from your deployed web app, such as scripts calling the Functions or Firestore directly with a valid user's credentials. It is off by default, so a project without it keeps working. To enable it:

1. Create a reCAPTCHA Enterprise key for your Hosting domains in Google Cloud, then register the Web app under App Check in the Firebase console with the reCAPTCHA Enterprise provider and that key.
2. Set `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` in `.env.local` to the site key, then rebuild and deploy Hosting. The app now attaches App Check tokens to Firestore and Functions requests.
3. Monitor the App Check request metrics for Firestore and Cloud Functions in the Firebase console until nearly all requests are verified. Older open tabs and clients built without the site key send unverified requests.
4. Enforce App Check for the callable Functions by creating `functions/.env` with `ENFORCE_APP_CHECK=true` and deploying Functions. Requests without a valid token then fail with `unauthenticated`.
5. Enforce App Check for Cloud Firestore in the App Check section of the Firebase console. This is a console setting; it is not deployed from the repository.

To run a local build against a project that enforces App Check, add a debug token under App Check → Apps → Manage debug tokens and set `VITE_APP_CHECK_DEBUG_TOKEN` to it. Setting it to `true` instead prints a generated token in the browser console for you to register. Debug tokens bypass reCAPTCHA, so keep them secret and revoke unused ones; never set one in a production build.

The Emulator Suite does not emulate App Check. With the default `demo-ticknest` setup, leave `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` empty and `ENFORCE_APP_CHECK` unset.

### Security headers

`firebase.json` sends these headers on every Hosting response:

- `X-Frame-Options: DENY` stops other sites from framing the app, which protects against clickjacking. This header is enforced.
- `Content-Security-Policy-Report-Only` lists where the app may load scripts, styles, frames, and network requests from: the Hosting origin, Firebase Auth (`apis.google.com` and the auth domain's `/__/auth/iframe`), Firestore, Auth, App Check, and Google Calendar APIs (`*.googleapis.com`), callable Functions (`*.cloudfunctions.net`), Google Identity Services for [Google Calendar suggestions](#google-calendar-suggestions-optional) (`accounts.google.com/gsi/`), and reCAPTCHA Enterprise. It also limits service workers and the web app manifest to the Hosting origin (`worker-src 'self'`, `manifest-src 'self'`) and sets `frame-ancestors 'none'`. Browsers only report violations of this policy in the developer console; they block nothing yet. `frame-ancestors` has no effect in a report-only policy, which is why `X-Frame-Options` is also set.

MUI injects its styles at runtime, so `style-src` allows `'unsafe-inline'`. Scripts are restricted to files and the listed hosts; no inline scripts or `eval` are allowed.

**Custom auth domain.** The policy allows `*.firebaseapp.com`, `*.web.app`, and the Hosting origin as `VITE_FIREBASE_AUTH_DOMAIN`. If you set the auth domain to another custom domain, add `https://<your-auth-domain>` to `frame-src` in `firebase.json`, or the Google sign-in popup will fail once the policy is enforced.

**Enforcing the policy.** Deploy to a [preview channel](https://firebase.google.com/docs/hosting/test-preview-deploy) with `npx firebase hosting:channel:deploy csp-test` and open the browser console. Test email sign-in, Google sign-in (popup), email verification, password reset, accepting an invitation, the callable Functions (such as creating a workspace or an invitation), and App Check if you enabled it. When no `Content-Security-Policy` violations are reported, rename the header key to `Content-Security-Policy` in `firebase.json` and redeploy Hosting. Re-test after you add a provider, an external resource, or a dependency that loads remote code.

Builds that use the Emulator Suite connect to `http://127.0.0.1`, so they report violations under this policy. These reports are expected and do not apply to production builds.

### Installable app and service worker

Production builds include a service worker (`dist/sw.js`, built by `vite-plugin-pwa` from `vite.config.ts`) and the web app manifest (`public/manifest.webmanifest`), so browsers can install Tickness and open it in its own window.

- **What it caches.** The service worker precaches the app shell: `index.html`, the hashed JavaScript and CSS under `/assets/`, icons and the manifest. The PDF export's code and fonts and the manifest screenshots load from the network when needed. It caches no Firestore, Auth or Functions responses (`*.googleapis.com`, `*.cloudfunctions.net`); workspace data stays with the Firebase SDK. Navigations to Firebase Hosting's `/__/` helper pages always go to the network.
- **Offline.** With no connection, the installed app still opens and shows a "You're offline" notice. Data that has not loaded yet appears once the connection is back; the Firestore SDK keeps its data in memory only.
- **Updates.** After a deploy, the next visit downloads the new version in the background and shows "A new version of Tickness is available" with **Reload** and **Later**. Nothing switches until the user chooses Reload, or until every Tickness tab is closed. A running timer is stored in Firestore, so it keeps running across the reload.
- **Not registered** in `npm run dev` or in builds with `VITE_USE_FIREBASE_EMULATORS=true` (e2e tests, screenshots, local demos).

**Headers for other hosts.** `firebase.json` and `vercel.json` serve `sw.js` and `manifest.webmanifest` with `Cache-Control: no-cache`, so browsers check for a new service worker on every visit. If you serve `dist/` from another host, send the same header for `/sw.js`, `/manifest.webmanifest` and `/index.html`, and keep `/assets/*` long-lived and `immutable`. If `sw.js` is cached for long, users stay on the old version until that cache expires.

**Removing the service worker.** If you need to take it out of a deployment, do not just delete `sw.js`: browsers keep running an installed service worker until it is replaced. Deploy a `sw.js` that unregisters itself (for example `self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', () => self.registration.unregister())`) and keep it in place for a few weeks.

### Local development

Use Node.js 22.12+, 24.x, or 26.x, npm, and Java JDK 11+. Cloud Functions are deployed on the Node.js 22 runtime (`firebase.json` and `functions/package.json`) whatever your local version is; the Functions emulator runs them on your local Node.js and warns when the versions differ. Copy `.env.example` to `.env.local` and keep `VITE_USE_FIREBASE_EMULATORS=true`. The configured `demo-ticknest` project ID routes Auth, Firestore, Functions, and Hosting to local emulators; verification and password reset links are printed by the Auth emulator.

```sh
npm install
npm --prefix functions install
npm run emulators
```

In a second terminal run `npm run dev`. The app is at <http://127.0.0.1:5173>, Emulator Suite UI at <http://127.0.0.1:4000>, and Hosting emulator at <http://127.0.0.1:5000>.

To try the app with sample data, run `npm run demo:seed` while the emulators are running. It clears the local Auth and Firestore emulators, then seeds the demo workspace: an owner, a manager, and three members (all with the password `ticknest-demo`, listed in `functions/src/demo/accounts.ts`), clients, projects, tasks, a pending invitation, about three months of weekday time entries ending now, budgets for every account, and holiday and sick leave requests with a few allowances. It only connects to emulators on `127.0.0.1` or `localhost` under the `demo-ticknest` project.

The emulators run with the MCP server on (`functions/.env.demo-ticknest`), at <http://127.0.0.1:5001/demo-ticknest/europe-west1/mcp>, and send its consent page to the dev server. Set `VITE_FEATURE_MCP_ENABLED=true` in `.env.local` to see Connected apps in Settings.

Run `npm run test:emulators` to build the functions, start the Auth, Firestore, and Functions emulators, and run the emulator tests in `functions/test`. Stop `npm run emulators` first, since both use the same ports.

## Data and privacy

The Firebase project operator is responsible for the data stored in that project, end-user notices, access, retention, and applicable legal obligations. Firebase and Google Cloud process data under the operator's project and their own service terms.

Tickness stores or processes the following application data in Firebase:

- Firebase Authentication account identifiers, email addresses, verification state, and sign-in provider data.
- User profile fields such as display name, email, and timezone.
- Workspaces, membership roles/status and email, invitation metadata and token hashes, and client/project/task names.
- Time entries, including descriptions, user display snapshots, date/time timestamps, duration, billable state, and optional client/project/task labels.
- Operational metadata such as document IDs and creation/update timestamps.
- With [Google Calendar suggestions](#google-calendar-suggestions-optional) set up and connected: the IDs of the Google calendars a member chose and the events they dismissed, the project and task chosen for their recurring meetings, and their keyword rules (keyword, project and task). Event titles and times are read from Google by the member's browser and are not stored.

The browser stores the selected workspace ID in local storage, keyed by the signed-in user ID, and remembers whether the desktop sidebar is collapsed (`ticknest.sidebarCollapsed`, no user data). Firestore keeps workspace data in memory only, so nothing from it stays on the device after the tab is closed; [offline-persistence.md](offline-persistence.md) explains why the persistent cache is not used. The app does not include analytics or telemetry. Report CSV and PDF exports download completed time-entry details matching the selected filters and date range (the PDF is generated in the browser; nothing is sent to a third party); treat downloaded reports as sensitive data and store/share them accordingly. A CSV is not a full database backup.

Firestore rules deny access by default and scope workspace data to active members. Workspace owners can manage workspace records and members; review membership and revoke unused invitations. See the [data model](firestore-data-model.md) and [rules test matrix](firestore-rules-test-matrix.md).

## Account and workspace deletion

The in-app account deletion flow first reauthenticates the user with their linked provider — a Google popup for accounts linked to Google, otherwise their email and password — and only then deletes the signed-in Firebase Authentication identity and its `/users/{uid}` profile document. If reauthentication fails or is cancelled, nothing is deleted. Deleting that identity does not delete workspace documents, memberships, time entries, invitations, or other shared data. Removing a member in the app does not erase their historical time entries.

With the [MCP server](#mcp-server-for-ai-agents-optional) on, deleting an account also revokes its connected AI apps. The server refuses the tokens of a deleted or disabled account on its next request. The 1st-gen Auth trigger `revokeMcpConnectionsOfDeletedUser` then deletes the account's connections from `mcpGrants`. This also happens when you delete the user from the Firebase console or with the Admin SDK. Disabling an account only suspends its connections: they work again if you enable it.

Before removing a user or workspace's data, export a backup. To remove all data in a self-hosted project, an owner can delete the Firebase/Google Cloud project from Firebase project settings. This affects every app and resource in that project, not just Tickness. Review the project and backup first; follow the current [Firebase project deletion guidance](https://firebase.google.com/docs/projects/learn-more). A shared Cloud Billing account can serve multiple projects, so do not close it unless you intend to affect them all.

## Costs

Cloud Functions require Blaze and an attached billing account. The scheduled `autoStopTimers` Function runs every 15 minutes and uses one Cloud Scheduler job; each run reads every running timer and its entry, so its Firestore cost grows with the number of timers running at once, not with stored history. Firestore reads, writes, storage, Hosting usage and bandwidth, Functions invocations/compute/networking, Cloud Storage backups, and other linked Google Cloud resources can incur charges. Firebase may provide no-cost quotas, but usage beyond applicable quotas is billed at current rates. Budget alerts notify you; they do not cap spending.

Review the current [Firebase pricing plans](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans), [Firebase pricing details](https://firebase.google.com/pricing), and Google Cloud Billing reports for your region and usage. Set budgets and alerts, monitor actual use, and account for backups and retention when estimating cost. Do not assume the same cost for every workspace or traffic level.

### What does it cost?

**Short answer: a team of 5 to 25 people tracking time every workday stays within Firebase's no-cost quotas, so the expected bill is $0 a month, or a few cents if the Functions' container images outgrow their free storage.** Without the Firestore free quota (for example in a named database, or a project that already uses up the quota), Firestore would cost about $0.02 a month for 5 people and $0.13 for 25.

This is an estimate, not a guarantee. It was measured on **2026-11-13** against the local emulators, with prices checked the same day, and it depends on the assumptions below. Your bill depends on how your team actually uses the app, on Google's prices when you read this, and on anything else in the same project or billing account.

#### Firestore

Measured with `npm run measure:costs` (see [Re-measure](#re-measure)), for the default deployment (budgets on, time off off):

| Firestore, per workday |   5 people |    25 people | Free quota per day |
| ---------------------- | ---------: | -----------: | -----------------: |
| Document reads         | 3,248 (6%) | 18,312 (37%) |             50,000 |
| Document writes        |    70 (0%) |     350 (2%) |             20,000 |
| Document deletes       |    20 (0%) |     100 (1%) |             20,000 |

| Firestore, per month (USD)          | 5 people | 25 people |
| ----------------------------------- | -------: | --------: |
| europe-west1, within the free quota |    $0.00 |     $0.00 |
| europe-west1, no free quota         |    $0.02 |     $0.13 |
| us-central1, within the free quota  |    $0.00 |     $0.00 |
| us-central1, no free quota          |    $0.02 |     $0.12 |

Google Calendar suggestions are not in the measurement. When a member has connected a calendar, opening the Timesheet reads one more document (their `calendarPreferences`), and each dismissal, newly remembered project, calendar choice or keyword rule change writes it once; the Calendar API itself is free and called from the browser. That is a few hundred extra reads a workday for 25 people at most, including the security-rule lookups.

Reads dominate, and most of them come from opening the app (its listeners load the week's entries, the catalog and the workspace) and from owners and managers running reports, which read every entry in the range. The team adds about 105 entries per person per month. A year of entries for 25 people is about 32,000 small documents, far below the 1 GiB of free storage.

Assumptions, per person and workday (change them in `scripts/cost-estimate.mjs`):

- 21 workdays a month. The app is opened 3 times a day: in the morning, after lunch, and once more after a reconnect. Listeners are billed again on every reconnect, because the app keeps no offline cache.
- 4 entries tracked with the timer, each with a client, project and task, and 1 entry added by hand.
- Members open Reports once a week (their own entries); owners and managers once a day (everyone's entries). Reports open on the current month so far; it was measured on the 13th, close to the month's average. The 5-person team has 2 people who see everyone's entries; the 25-person team has 3.
- A timer runs 7 hours a day, which `autoStopTimers` reads on its 15-minute runs. On weekends it only runs its one query.
- Security-rule lookups (the caller's member document, and the client, project and task of an entry) count as reads, as Firestore bills them.

#### Other services

| Service                                          | Expected use, 5–25 people                                                                                                                         | No-cost amount                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Cloud Functions (Cloud Run functions)            | About 3,000–3,500 invocations a month: `autoStopTimers` (2,880), manual entries (105–525), the daily `resetDemo` check (30), and team admin calls | 2 million invocations, 180,000 vCPU-seconds and 360,000 GiB-seconds a month per billing account |
| Cloud Scheduler                                  | 2 jobs: `autoStopTimers` and `resetDemo` (which does nothing unless demo mode is set up)                                                          | 3 jobs per billing account, then $0.10 per job a month                                          |
| Artifact Registry                                | The Functions' container images. Accept the cleanup policy the Firebase CLI offers on deploy so old images are deleted                            | 0.5 GB per billing account, then about $0.10 per GB a month                                     |
| Firebase Hosting (if you host the web app there) | About 425 kB (gzipped) per first visit after a release, then cached; about 3 MB stored per release                                                | 10 GB stored and 360 MB transferred a day                                                       |
| Authentication                                   | Email/password and Google sign-in, one active user per person                                                                                     | 50,000 monthly active users                                                                     |

Function compute time was not measured. Each run is short, so a few thousand runs a month should stay far below the free compute amounts. Free amounts marked "per billing account" are shared by every project on that billing account, so other projects can use them up. Prices: [Firestore](https://cloud.google.com/firestore/pricing), [Firebase](https://firebase.google.com/pricing), [Cloud Run](https://cloud.google.com/run/pricing), [Cloud Scheduler](https://cloud.google.com/scheduler/pricing), [Artifact Registry](https://cloud.google.com/artifact-registry/pricing).

#### Set a budget alert

A budget sends you an email when spending reaches a threshold. It does not stop spending or turn anything off.

1. Open [Billing → Budgets & alerts](https://console.cloud.google.com/billing/budgets) in the Google Cloud console and choose the billing account linked to your Firebase project.
2. Select **Create budget** and name it, for example `Tickness`.
3. Under **Scope**, choose your Tickness project (or leave all projects selected to watch the whole billing account).
4. Under **Amount**, choose **Specified amount** and enter a small monthly figure, for example $5.
5. Under **Actions**, keep the alerts at 50%, 90% and 100% of actual spend and add one at 100% of forecasted spend. Leave **Email alerts to billing admins and users** on.
6. Select **Finish**.

Then check **Usage and billing** in the Firebase console, and the Firestore **Usage** tab, after the first weeks of real use.

#### Re-measure

`npm run measure:costs` builds the Functions, starts the emulators, and drives the real app in Chromium as a member and as a manager through a workday: opening the app, a timer, a manual entry, and Reports, plus a teammate's timer as seen by an open Timesheet. A Firestore wrapper used only for this run (`tests/costs/firestore-counter.ts`) counts the billed operations of each action. The results go to [`docs/costs/firestore-usage.json`](costs/firestore-usage.json), and `npm run cost:estimate` turns them into the tables above. Re-run both after changes that add listeners or queries, and update the date and tables here. The browser cannot see what callable Functions read and write, so the script adds that from the code. Security-rule lookups are estimated from each request.

## Backups and restore

The CSV report is useful for exporting filtered time-entry rows, but it does not contain all users, workspaces, memberships, catalogs, invitations, settings, or Firestore metadata. Back up the Firestore database separately and verify that exports can be restored.

Firestore managed export/import uses Cloud Storage and requires billing. Install and authenticate the Google Cloud CLI, select the project, and use a bucket available to the project. For example:

```sh
gcloud config set project YOUR_FIREBASE_PROJECT_ID
gcloud firestore export gs://YOUR_BACKUP_BUCKET --database='(default)'
```

The command reports an export prefix. To restore that export, use that prefix with `gcloud firestore import`, for example:

```sh
gcloud firestore import gs://YOUR_BACKUP_BUCKET/EXPORT_PREFIX --database='(default)'
```

Follow the official [Firestore export/import guide](https://firebase.google.com/docs/firestore/manage-data/export-import) for current IAM permissions, locations, command options, and restore behavior. Exports consume reads and Cloud Storage incurs storage and operation charges. Schedule regular exports if your recovery needs require them, set an appropriate bucket retention/access policy, and periodically test restore into a separate project or database before relying on the backup. An export is not automatically a point-in-time snapshot unless you configure and use the supported point-in-time recovery options; see [Firestore disaster recovery](https://firebase.google.com/docs/firestore/disaster-recovery).

## Teardown

1. Stop using the project and create/verify any backup you need.
2. Remove the Firebase project through the Firebase console, following the current deletion guidance. This removes or disables all project services and affects all apps using that project.
3. Separately review Cloud Storage backup buckets, scheduled jobs, custom domains/DNS, and any resources created outside the Firebase project. Keep or delete backups according to your retention needs.
4. If you deploy from GitHub Actions, delete the `FIREBASE_PROJECT_ID` repository variable so the workflows stop running.
5. Remove local `.env.local` and `.firebaserc` files when you no longer need the checkout. They are ignored by Git; do not publish their values.
6. Review the Cloud Billing account and detach the deleted project if appropriate. Do not close a billing account shared by other projects.
