---
name: deploy-tickness
description: Deploy Tickness to the user's own Firebase project by following DEPLOY.md, stopping for each step only the human can do (Firebase sign-in, billing, sign-in providers) and asking before anything billable or permanent. Use when the user types /deploy-tickness or asks to deploy, set up or self-host Tickness.
disable-model-invocation: true
---

# Deploy Tickness

Walk the user from a clone of the repository to a running Tickness in their own Firebase project.

[DEPLOY.md](../../../../DEPLOY.md) at the root of the clone is the runbook and the only source of the steps. This skill doesn't repeat them, so read it whole before you run anything, and follow its rules for the agent exactly.

This skill runs in two ways: as a project skill inside a clone, or from the `tickness` Claude Code plugin in any folder. Step 0 makes sure you work in a clone either way.

`$ARGUMENTS` may name a project ID, a region or `vercel`. Use them as answers to the matching questions in DEPLOY.md, but still confirm them with the user at the step that needs them.

## How to run it

0. **Find or make the clone.** A folder is a clone if it has `DEPLOY.md` and a `package.json` whose `name` is `tickness`. Check the current directory first. If it isn't a clone, check the root of the git repository it's in (`git rev-parse --show-toplevel`), because the user may have started in a subfolder such as `src/`. If that root is a clone, use it, and never clone again inside it. It's outside the folder this session started in, so ask the user to allow it or to restart Claude Code there. Otherwise ask the user where to clone, and suggest `./Tickness` in the current directory. If that folder already holds a clone, use it as it is; don't pull or reset it. If not, ask before you run `git clone https://github.com/kacper-szewczyk/Tickness.git <folder>`. Then run every command from DEPLOY.md inside that folder. Use the `DEPLOY.md` in that folder, never the copy in the plugin's own install directory. The plugin copy can be a different version, and the deploy must run from the clone.
1. **Read `DEPLOY.md`.** Then tell the user in a few lines what will happen. Cover the steps they must do themselves, roughly how long it takes, and that the Firebase Blaze plan needs a billing account. Ask whether to start.
2. **Track the steps.** Make one task per numbered section of DEPLOY.md, and mark each one done as you finish it, so the user can see where you are.
3. **🧑 steps — the human does them.** Give the exact link or command from DEPLOY.md with `<project-id>` filled in. Then stop and wait for them to say it's done. Ask them to run interactive commands such as `npx firebase login` in the prompt with a leading `!` (for example `! npx firebase login`), so the output comes back to you. Never open the browser to sign in, accept terms or change billing for them.
4. **⚠️ steps — ask first, every time.** Before you create the project or the Firestore database, link billing or run `firebase deploy`, show the exact command, the project ID and the region, and wait for an explicit yes. A yes covers only that one command.
5. **Checks.** Run the checks DEPLOY.md lists after a step before you move on. If a command fails, use DEPLOY.md's guidance. If the fix needs the user or would change application code, stop and explain.
6. **Finish** with the report DEPLOY.md asks for: the site URL, what was deployed and where, and the next steps that are left for the user, such as the budget alert.

## Don't

- Don't commit, print or paste the contents of `.env.production.local`, `functions/.env` or `.firebaserc`. They stay local.
- Don't turn on demo mode or optional features unless the user asks. DEPLOY.md links each one.
- Don't edit `DEPLOY.md` while deploying. If a step in it turns out to be wrong, finish or stop the deploy, then tell the user what to fix.
