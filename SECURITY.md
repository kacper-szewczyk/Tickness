# Security policy

## Supported versions

Tickness is released continuously from `main`. Security fixes go into the next release, so only the [latest release](https://github.com/kacper-szewczyk/Tickness/releases/latest) is supported. Update your deployment to it before reporting a problem.

## Reporting a vulnerability

Report vulnerabilities privately through [GitHub's private vulnerability reporting](https://github.com/kacper-szewczyk/Tickness/security/advisories/new). Do not open a public issue, discussion or pull request for them.

Please include:

- what an attacker could do, and which role they need (signed out, member, manager, owner of another workspace);
- steps or a proof of concept that reproduce it, against the emulators or your own Firebase project;
- the affected files, Firestore rules or Cloud Functions, if you know them.

Do not test against other people's deployments, and do not access, change or delete data that is not yours. On the [public demo](https://ticknest-pi.vercel.app), use only the sample accounts and do not run load or denial-of-service tests.

## What to expect

Tickness is maintained by one person in their spare time, so responses are best effort. You should hear back within a week. Once a fix is released, the advisory is published with credit to you, unless you would rather stay anonymous.

## AI app connections (MCP)

The [MCP server](docs/operations.md#mcp-server-for-ai-agents-optional) is off unless a deployment sets `ENABLE_MCP=true`. When it is on, anyone in a workspace can connect an AI app to Tickness, and approving the connection on the Tickness consent page gives that app a grant:

- **What a grant can do.** The app acts as the person who approved it, in every workspace they belong to and with their role in each. It can read and change what they can in the web app, no more: the server signs in to Firestore as them, so `firestore.rules` apply, and the tools that add or edit entries run the same checks as the app. It can read time, members and the catalog; add and edit time entries and run the timer; and, for a workspace owner, create, change and archive clients, projects and tasks. No tool deletes anything, changes members or roles, or touches workspace or account settings. Someone removed from a workspace loses it in their connected apps too.
- **How long it lasts.** Access tokens are valid for an hour, and refresh tokens keep the connection going. A connection unused for 30 days expires. Tokens are stored only as SHA-256 hashes.
- **How to revoke it.** The person disconnects the app under **Settings → Connected apps**, which revokes its tokens at once. A workspace owner can remove a member from the workspace, which cuts off that workspace for all their apps. To shut every connection off, set `ENABLE_MCP=false` and deploy Functions.

Only approve apps you started connecting yourself: the consent page names the app and where it returns to.

## Scope

In scope: the web app, `firestore.rules`, the Cloud Functions in `functions/` (including the MCP server and its OAuth endpoints), and the deployment configuration in this repository.

Out of scope: problems in Firebase, Google Cloud or Vercel themselves (report those to the vendor), and misconfiguration of a self-hosted deployment that the [setup guide](docs/operations.md) already warns against.
