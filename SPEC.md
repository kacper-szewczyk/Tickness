# Open-source time tracker — product specification

## 1. Summary

Build a small, self-hostable time-tracking application inspired by the core timer workflow of Clockify. It is free and open source, supports multiple users in a shared workspace, and can be deployed by an end user to their own Firebase project.

The first release focuses on the timer workflow: describe work, optionally associate it with a client, project, and task, start and stop a timer, and review or edit time entries. “Free” means the software has no subscription, seat cap, or paid feature gate. The deployer pays any Firebase usage charges incurred by their own project.

This is an independent product. It must not use Clockify branding, proprietary assets, or imply affiliation with Clockify.

## 2. Goals

- Provide a dependable start/stop timer and manual time entry for individuals and small teams.
- Allow a workspace owner to invite team members and share clients, projects, and tasks.
- Give each user a private account while keeping workspace data isolated by membership.
- Be deployable from source to Firebase without a hosted service operated by the project maintainers.
- Keep the initial product understandable and useful without billing, plans, or artificial user limits.

## 3. Non-goals for the first release

- Scheduling, resource capacity planning, expenses, invoices, payroll, and a clock-in kiosk.
- Automatic activity monitoring, screenshots, location tracking, or employee surveillance.
- External integrations, public API, webhooks, and two-way calendar sync. The one exception is optional, read-only Google Calendar suggestions, behind the build flag `VITE_FEATURE_CALENDAR_SUGGESTIONS_ENABLED` (off unless set to `true`): the browser reads the member's events from Google and offers them as draft entries the member reviews; nothing is logged automatically and no event content is stored.
- Advanced approval workflows, multiple rate hierarchies, and accounting exports.
- A central hosted multi-tenant service managed by the maintainers.

## 4. Users and roles

- **Workspace owner:** creates the workspace, manages members and workspace settings, and can edit all workspace time entries and projects.
- **Manager:** a member who can also read every workspace time entry, run reports on all users, create, edit, and delete budgets for any member, and (with time off on) approve or reject other people's leave and change other members' leave allowances. Managers also create, edit, archive, and restore clients, projects, and tasks. They track and edit only their own time and cannot manage invitations, members, or workspace settings. The owner promotes members to manager and demotes them back; invitations always join as members.
- **Member:** tracks and edits their own time; views shared clients, projects, and tasks.
- A user may belong to multiple workspaces. The active workspace is selected in the application.
- There is no configurable permission matrix beyond these three roles.

## 5. Functional requirements

### 5.1 Authentication and onboarding

- Sign up and sign in with email and password using Firebase Authentication.
- Support password reset, sign out, and account deletion.
- On first sign-in, create a workspace and make the user its owner, or accept an invitation to an existing workspace.
- After creating a workspace, guide the new owner through adding a first client, project, and task, then inviting their team: the owner enters one or more email addresses and gets an invitation link to copy for each, with each address's result (created, already a member, already invited, invalid) shown on its own so one failure doesn't block the rest. Every step can be skipped, and the owner then lands on the dashboard. Until the workspace has a project, and while the owner has no teammates or pending invitations, a dismissible "Finish setup" reminder lists what is left and reopens setup at that step.
- Workspace invitations use a unique, expiring token delivered as a link. An invitee must authenticate before accepting. The owner can revoke outstanding invitations.
- Users can switch between workspaces they belong to.

### 5.2 Timer

- A prominent timer bar accepts an optional description (up to 500 characters; blank entries show as "Untitled entry") and an optional project or task, chosen from one searchable list grouped by client → project → task. The entry's billable state follows the selected task, and the description, client, project, and task of a running timer can be changed until it stops. The running description saves when the field loses focus or Enter is pressed; Escape reverts it. Manual entries do not need a description either, so one can be added to a stopped untitled entry later.
- While a timer runs, the browser tab title shows the elapsed time and the entry's description, or its project name when there is no description (`0:42:13 · Homepage wireframe review — Tickness`), updating every second. The default title returns when the timer stops or the user signs out.
- Start creates a running time entry. Stop records its end time and duration.
- A user can have at most one running timer per workspace. Starting another timer asks whether to stop the current timer first; it must never silently discard elapsed time.
- The timer continues across page reloads, browser restarts, and sign-out/sign-in. The UI derives elapsed time from the saved start timestamp; it does not rely on a continuously running browser interval for accuracy.
- A timer left running past midnight is stopped automatically at the end of the day it was started on (24:00, which is 00:00 of the next day), in the IANA time zone of the browser that started it. A scheduled Function checks every 15 minutes, so a timer may show as running for up to 15 minutes past midnight. Timers started before the start time zone was recorded use the member's time zone snapshot, then UTC. The entry is marked as auto-stopped and shows an "Auto-stopped" chip until its end time is edited; the timer bar tells the user once, in a notice, the next time they open the workspace.
- Display elapsed time in `HH:MM:SS`; allow workspace preference for 12/24-hour clock only if easy to support, otherwise use a consistent 24-hour display.
- Allow a user to continue a prior entry with one action, creating a new entry rather than altering the old one.
- Handle clock skew and timezone display consistently: store timestamps in UTC, display in the user’s local timezone.
- Clearly recover from network failure. Do not claim a start/stop action succeeded until it is saved; offer retry and preserve the user’s form input.

### 5.3 Time entries

- List entries by day, newest first, with description, project/task, start/end, duration, and billable status.
- Filter the personal list by date range, client, project, task, and billable status.
- Create entries manually with a date, start and end time (or duration), description, optional associations, and billable status.
- Edit and delete a user’s own entries. Owners can edit or delete any entry in the workspace.
- Validate that end is after start, duration is positive, and entries do not overlap another entry for the same user. Show an actionable validation message.
- Store running entries with `endAt: null`; calculate current duration from `startAt` until stopped.
- Support an explicit timezone-aware date/time editor and preserve the entered local date when saving.
- Owners and managers can import a Clockify "Detailed report" CSV export from Settings. The preview asks which date format and time zone the export used, matches people by email (rows of people who are not active members are skipped or assigned to the importer), lists the clients, projects, and tasks that will be created (existing names, archived ones included, are reused and stay archived), and lists skipped rows with the reason. Rows that overlap another entry of the same user, in the file or already stored, or that user's running timer, are skipped, so importing the same file again adds nothing. Tags, rates, and amounts are not imported; longer descriptions and names are shortened to the stored limits.

### 5.4 Clients, projects, and tasks

- Workspace owners and managers can create, edit, archive, and restore clients, projects, and tasks; members can view and select active ones.
- A project belongs to one client (optional); tasks belong to one project.
- Project fields: name, optional client, description, active/archived state, color, and optional time estimate.
- Task fields: name, project, active/archived state, and optional time estimate.
- Archived records remain attached to historical entries but cannot be selected for new entries.
- Budgets are in hours, not currency. Tickness does not keep invoices itself; behind the invoicing flag it creates them in an invoicing service: Fakturownia, inFakt or iFirma.
- Behind the build flag `VITE_FEATURE_INVOICING_ENABLED` (off unless set to `true`), a client can have optional billing details for invoicing: billed as a company (legal name, defaulting to the client name; tax ID kind: Polish NIP, EU VAT number, other tax number, or none; tax ID) or as a private person (first and last name); street, postcode, city, country (ISO 3166-1 alpha-2, Poland by default), invoice email, and currency (ISO 4217, or empty for the workspace default, which arrives with rates). The form checks the NIP checksum and that an EU VAT number starts with an EU country prefix; incomplete details can still be saved. Each active client in the list, and the client drawer, notes what an automatic invoice still needs, such as "Automatic invoices need: tax ID, address": a company needs a tax ID unless its kind is none, a person a first and last name, and both a country and a full address. Nothing else is blocked. A company's details are readable by every member, since they are public records; a private person's name, address, and email are readable only by owners and managers. With the flag off, the client form and data are unchanged.
- Behind the same flag, owners and managers set hourly rates on a **Rates** page: a workspace default currency (ISO 4217) and optional default rate, and rates per client, project, member, and member on a project. The most specific rate wins: member on a project, then project, client, member, and workspace default. A rate has no currency of its own: an entry is billed in its client's billing currency, otherwise the workspace default, and amounts are calculated only once a default currency is set. Money is stored as integer minor units (grosz, cents), and amounts round half away from zero.
- Each completed billable entry's rate is saved with it when it is saved, by a server trigger, so changing a rate later does not change past amounts. Editing only an entry's times keeps its saved rate; changing its member, client, or project, or making it billable, applies the current rate. Running and non-billable entries have no amount. The Rates page can recalculate the saved amounts of a date range, optionally narrowed to a client, project, or member: reapply the current rates (also for entries saved before rates were set), set a one-off rate, or take a percentage discount off the saved rates. It previews the entry count and the totals per currency before and after, and applies only on confirmation; the rate settings themselves are not changed.
- Only owners and managers can read rates and amounts. Their Reports show a Billable amount total per currency, an Amount column in the detailed entries, and Hourly rate, Amount and Currency columns in the CSV export; members see neither. With the flag off, the CSV export is unchanged.
- Owners and managers can download a **billable summary** for one client and date range, for any invoicing tool: from Reports (the Client filter picks the client; the other filters apply too) with a choice of lines, and from the invoice form on the Invoices page with the form's client, range and lines. Lines are built exactly like an invoice's: one per project, per project and task, or a single line, split by hourly rate and currency, with hours rounded to hundredths per line and amount = hours × rate. The CSV starts with the client's billing details that are filled in (client, buyer, tax ID, address, country, email) and the period, then a blank row, then Line, Hours, Hourly rate, Currency and Amount rows and a total row per currency. Like the detailed export it is comma-separated with dot decimals. Every billable entry with an amount is included, invoiced or not; billable entries without an amount are left out and counted in the message.
- Behind the same flag, the owner connects an invoicing service in Settings, one at a time: Fakturownia (account address and API token), inFakt (API key) or iFirma (login and the invoice API key). Connecting another service is refused until the owner disconnects the first. A callable checks the credentials with the service and stores them where no web client can read them; Settings shows only the account and the last four characters of the key, with Disconnect. Only the owner can connect, create invoices, or see the **Invoices** page.
- On the Invoices page the owner picks a client, a date range, the document (an issued VAT invoice, the default, or a proforma), one VAT rate for every line (23, 8, 5, 0, exempt, or not subject; the last one used is preselected), and the lines: one per project, one per project and task, or a single line with a name the owner types. Lines are also split by hourly rate, so each line has one net unit price and a quantity in hours rounded to hundredths. The preview shows the lines, hours, rates, net amounts and total, which entries are left out (already invoiced, without an amount, or in another currency), and the client's missing billing details, which block creation. The invoice is created only if the entries are still those previewed. An optional invoice number field lets the owner choose the number; after switching invoicing services it is filled in with the number that continues the previous service's series for that document kind, and a number another invoice of the same kind already has is refused. Fakturownia sends invoices to KSeF according to the account's own setting. inFakt creates them as drafts, unless the owner ticks **Send to KSeF now** for a VAT invoice (off by default). At the exempt rate, inFakt also needs the reason for the exemption, which the owner picks from those selected in inFakt's settings. iFirma works like inFakt for KSeF and needs the legal basis of an exemption, which the owner picks from a list or types. It creates VAT invoices in any currency, converted at the NBP rate of the business day before the issue date, and proformas in PLN only. At the not-subject rate it creates an export-of-services invoice, chosen by whether the buyer's country is in the EU (reverse charge, which needs an EU business's EU VAT number) or not; it refuses that rate for a buyer in Poland and on a proforma. It takes only the counter of a chosen number and builds the rest from its numbering series; when the number it gives differs from the chosen one, the invoice list says so. The invoice list can read back each invoice's KSeF status.
- Invoiced entries are recorded, are left out of later invoices, and are marked in owners' and managers' Reports. Entries stay editable. When an invoiced entry changes (its hours, its rate, its client, project or task, or it is deleted or made non-billable), its invoice shows how many entries changed. For a VAT invoice the owner can create a correction invoice in the service that issued it, while that service is connected, which corrects each affected line to what its entries add up to now at the line's price; entries that no longer fit their line leave the invoice and can be invoiced again. For any invoice the owner can instead ignore the changes, which stay ignored until the entry changes again. Proformas cannot be corrected from Tickness, nor can iFirma invoices in a currency other than PLN or at the not-subject rate; for those the invoice says to correct it in iFirma.

### 5.5 Workspace and membership

- Owner can rename the workspace, invite members, revoke invitations, remove members, and promote a member to manager or demote a manager back to member from a role selector that shows the current role and asks for confirmation, saying what the new role allows or removes. The owner's own role cannot be changed.
- A member cannot remove the owner or change owner permissions.
- Removing a member revokes access but preserves their historical time entries, attributed to the user ID and display name snapshot.
- Show a basic team directory with name, email, and role.

### 5.6 Reports and export

- Provide a date-range summary of total duration, with grouping by day, user, client, project, or task.
- Provide a detailed entry list with filters for date, user, client, project, task, and billable status. The list is collapsed by default behind a "Show N entries" toggle and keeps its open/closed state while filters change. It reuses the entries already loaded for the summary, so opening it costs no extra query.
- Search within the detailed entries by description, client, project and task (and user name for owners and managers), debounced by 300 ms. Search runs in memory over the report's entries, because Firestore has no full-text search; every whitespace-separated term must match. Results show 25 at a time with "Show more entries".
- Members can report on their own entries; owners and managers can report on all workspace entries.
- Users are shown by display name, then email, then the entry's name snapshot, then "Unknown user" — never by raw user ID. Members' detailed entry rows omit the user; their CSV keeps the User column with their own name.
- Export filtered detailed entries as CSV. Escape commas, quotes, and newlines correctly.
- Export the filtered report as a PDF, built in the browser: a header (workspace, date range, time zone, generation time, active filters), totals, the summary for the selected group-by tab, and the detailed entries with the CSV's dates and durations. The user column follows the same rule as the on-screen table. The PDF library and fonts load only on export. Reports over 5,000 entries show a message to narrow the filters or use CSV instead.

### 5.7 Time off

Behind the build flag `VITE_FEATURE_TIME_OFF_ENABLED`, off unless set to `true`.

- **Leave types** (owner, in Settings): every workspace has the built-in Holiday (20 days a year, needs approval) and Sick leave (no limit, needs approval) without any setup, and the owner can add custom types. Each type has a name, color, unit (full days, or full and half days), whether it needs approval, a default allowance per calendar year (empty is unlimited), and an archived flag. Archived types cannot be requested; types are never deleted.
- **Allowances** (owners and managers): per member, type, and year, an allowance that overrides the type's default, and adjustments of whole or half days with a required note (for example carry-over), recorded with who made them and when. Managers cannot change their own allowance; the owner can.
- **Balance** per member, type, and year = allowance + adjustments − approved days; pending days are shown separately with what is left if they are approved.
- **Requesting** (every member, on the Time off page): type, first and last day, half first or last day for types taken in half days, optional note. Days count Monday to Friday; public holidays are not counted yet. A request stays within one calendar year and cannot overlap the member's own pending or approved requests. The form shows the days used and the balance after. Going over the balance warns but does not block: the request is stored and shown everywhere as "Over allowance", with how many days over.
- **Approval** (owners and managers, on the Time-off approvals page, with a pending count in the sidebar): approve or reject pending requests with an optional comment, seeing the balance after approval. Nobody decides their own request: a manager's goes to the owner or another manager, the owner's to a manager. When nobody else may approve (an owner without managers), or the type needs no approval, the request is approved on submit and marked as approved automatically, with the reason. Approval re-checks the over-allowance mark.
- **Cancelling:** members cancel their pending requests and approved leave that has not started yet (in their time zone snapshot); approved leave that has started is cancelled by an approver. Decisions and cancellations keep who made them and when.
- **Team calendar** (owners and managers, on the Team time off page): one row per active member and one column per day of a month, with approved leave filled in the type's color, pending leave hatched, and half days half filled. Weekends are shaded, a last row counts who is off each day, and filters narrow it by member and leave type. Removed members appear only while they have leave in the month. A button shows how many requests wait for the viewer's decision and opens the approvals page. Phones get the month's leave as a list.
- **Budgets:** approved leave of any type lowers the member's budget targets on the days it covers: a full day takes the day's target to zero, a half day halves it, and weekends are never affected. The day shows "Time off" (or how much was taken off), and the budget notes how much approved leave lowered the target. Pending leave does not change budgets.
- Later: time off in reports, public holidays, hourly leave and accrual, notifications.

### 5.8 Attendance

Behind the build flag `VITE_FEATURE_ATTENDANCE_ENABLED`, off unless set to `true`, and then off in each workspace until its owner turns it on in Settings.

- **Clocking in and out** (every member): a Clock in or Clock out button under the timer on every page. Attendance is separate from project timers; neither starts, stops or changes the other. The time is the server's. A repeated tap changes nothing, and a member has at most one running shift per workspace.
- **Printed QR code** (printed by owners and managers): opens a clock-in screen for the workspace after sign-in. Opening it never clocks anyone in by itself. Each end of a shift records whether the app or the printed code was used, as the browser reports it.
- **Kiosk:** a shared tablet at `/?kiosk`. An owner or manager adds it and types a one-time code on it, valid for 15 minutes; they can disconnect it at any time. It is signed in as nobody and reads no data: a person types their PIN, sees their name and whether they are clocked in, and taps Clock in or Clock out. An unfinished PIN or an open name disappears after 20 seconds. After 10 wrong PINs a tablet accepts one more every 10 minutes. The server records the kiosk as the source.
- **Changing QR code:** always shown on the kiosk next to the keypad. It opens the same clock-in screen as the printed one, changes every 30 seconds and works for about two minutes after that. The server checks it and records it as its own source. It is recorded, not required: other ways of clocking in keep working.
- **PINs:** six digits, generated, unique in the workspace and shown once. Owners and managers create and replace anyone's, and members their own. Removing a member deletes theirs.
- **Attendance page:** shifts by day for a week, with totals. Members see their own; owners and managers see everyone's, with totals per person and a person filter.
- **Corrections** (owners and managers): change the start or end of any member's shift, their own included, with a required reason. The shift is marked as corrected, and everyone who can see it can open its history: old and new times, who changed it, when and why. A correction cannot add a missing day: it moves a start by at most 24 hours, makes a shift of at most 24 hours, and never reaches into the future or overlaps the member's other shifts. Giving a running shift an end clocks the member out.
- **Missing clock-out:** a shift still open after 16 hours has no end time and counts as zero hours, rather than a made-up end, until a correction gives it one. A break is a second shift on the same day.
- Removing a member ends their running shift. Turning attendance off keeps recorded shifts and still lets people clock out.

### 5.9 Settings and privacy

- Workspace settings include name and default week start day.
- User settings include display name and preferred timezone (default to browser-detected timezone, editable by the user).
- User settings include a color palette chosen from predefined light and dark palettes, or one that follows the device's light/dark preference. The choice is stored on the user's profile and applies only to that user.
- The interface is available in English, Spanish, and Polish. New visitors get the first of these their browser prefers, falling back to English; the browser's preference keeps applying until someone picks a language. A language switcher is always visible: in the top-right corner of the sign-in screen and in the sidebar footer once signed in (also in user settings). A choice is remembered on the device and, once signed in, stored on the user's profile.
- Do not collect activity history, screenshots, keystrokes, or location.
- Provide a privacy notice explaining that data is stored in the Firebase project chosen by the deployer.

## 6. Main screens

1. **Sign in / sign up / password reset**
2. **Timer and recent entries** — timer controls, current entry, today’s entries, daily total.
3. **Timesheet** — week grid or day-grouped list; create/edit entries.
4. **Reports** — filters, summary breakdown, detailed table, CSV and PDF export.
5. **Clients and projects** — one screen with Clients, Projects, and Tasks tabs. Each tab lists its records by name, searched by name (ignoring case) with an "N of M" count, and a toggle shows archived records. Clients show how many active projects they have. Projects are grouped by client in collapsible groups ("No client" last); each row shows the project's color, name, a one-line description, and its estimate, and the search also matches the client name and description. The project drawer picks the client from a searchable list (an archived client the project already has stays selectable), a color from preset swatches or a custom color, and an estimate in decimal hours (`7.5`) or `H:MM` (`7:30`), shown as `H:MM`. Tasks are grouped by project in collapsible groups, ordered by client and then project name, with the project's color, client, and task count in each header and "No project" last for tasks whose project is gone; while not searching, active projects without tasks are listed too. Each task row shows its name, a Billable chip, and its estimate, and the search matches task and project names. **Add task** in a project's group header opens the drawer with that project selected; the task drawer picks the project from a searchable list grouped by client (an archived project the task already has stays selectable), takes an estimate in the same hours format, and sets billable with a switch. **Add client / project / task** in the heading, or selecting a row (archived ones too), opens the record in a side drawer (full screen on phones) while the list keeps its place and search; closing with unsaved changes asks first, and focus returns to where it was. Archive and restore are in each row's menu. An empty tab invites adding the first record.
6. **Team and workspace settings** — members, invitations, and basic preferences.
7. **Budgets** — owners and managers list budgets grouped per member (collapsible, with the weekly hours of active budgets), searched by member, project, or client name and filtered by status (active, upcoming, past, archived). Creating a budget, or selecting one, opens it in a side drawer while the list stays in place; archive, restore, and delete are in each row's menu. Hours are set as one daily value for Monday to Friday or every day, or per weekday, and the drawer shows the resulting weekly and total hours. Hours accept decimal hours (`7.5`) or `H:MM` (`7:30`) and are shown as `H:MM`. Hidden from members.
8. **My budgets** — every user sees their own active budgets, grouped per project or client: today's logged time against today's target, the running balance (e.g. `−2h 30m behind`), time logged to date, and a week-by-week breakdown with each day's status in words (under, met, over, to go, no target). It updates live as entries are saved, edited, deleted, or a timer stops. Upcoming budgets are listed with their start date; ended budgets are not shown.
9. **Budget progress** — owners and managers see a table of every member's budgets, grouped per member and project or client: target, range, expected to date, logged to date, running balance, and status in words (behind, on track, over). Filters by member, target, and an active-day window (today by default). Each row opens the same week-by-week breakdown the member sees, with the same numbers. Entries are read once per member, bounded by the shown budgets' days, and refreshed on demand. No CSV export yet. Hidden from members.

10. **Time off** — every member's balances per type for a year, their requests with status and over-allowance marks, the request form, and cancel. Behind the time-off flag.
11. **Time-off approvals** — owners and managers: pending requests to approve or reject, every member's balances with allowance and adjustment editing, and the year's approved leave, which approvers can cancel. Behind the time-off flag; hidden from members.
12. **Team time off** — owners and managers: the month calendar of everyone's approved and pending leave, filtered by member and type, with the count of requests waiting for a decision. Behind the time-off flag; hidden from members.
13. **Attendance** — clock-in and clock-out times by week: a member's own, or everyone's with totals for owners and managers, who can also correct shifts, print the QR code, and manage kiosks and PINs. Behind the attendance flag and workspace setting.
14. **Clock-in screen** — opened by the printed QR code: one large Clock in or Clock out button.

The interface must be responsive and usable on desktop and mobile web. Keyboard focus, labels, validation announcements, and sufficient contrast are required for core forms and timer actions.

## 7. Suggested technical design

- TypeScript web application, with a framework that supports static or Firebase-compatible hosting. Keep all deploy-time configuration in documented environment/config files.
- Firebase Authentication for identity.
- Cloud Firestore for application data.
- Firebase Hosting for the built web application.
- Use a trusted server-side component (Cloud Functions or equivalent) for invitation creation/acceptance, membership changes, and any operation requiring privileged access. Never ship Firebase Admin credentials to the browser.
- Trusted Firebase Cloud Functions require the deployer's project to use the Blaze plan with a linked billing account, even when usage stays within the included no-cost quota. Document this deployment requirement and the possibility of usage charges.
- Use Firestore transactions for timer start/stop and membership-sensitive updates. Enforce the one-running-entry-per-user/workspace invariant in the trusted operation, not only in the UI.
- Use Firebase Emulator Suite for local development and rule verification.
- Avoid requiring paid Firebase products for the core self-hosted deployment. Clearly document any optional feature that requires a billable Firebase plan and provide a deployment path for the chosen invitation mechanism.

### 7.1 Data model (initial proposal)

All workspace-owned documents are scoped under a workspace ID. Exact collection layout may change during implementation, but security boundaries must remain equivalent.

- `users/{uid}`: display name, email (non-authoritative copy), timezone, color palette preference, interface language preference, created timestamp.
- `workspaces/{workspaceId}`: name, owner UID, week start, created/updated timestamps.
- `workspaces/{workspaceId}/members/{uid}`: role (`owner`, `manager`, or `member`), joined timestamp, display-name snapshot, timezone snapshot taken when the member creates or joins the workspace.
- `workspaces/{workspaceId}/invitations/{inviteId}`: email, role, token hash, expiry, creator, status.
- `workspaces/{workspaceId}/clients/{clientId}`: name, archived flag, optional billing details, timestamps.
- `workspaces/{workspaceId}/clientPersonBilling/{clientId}`: a private-person client's name, address, and invoice email.
- `workspaces/{workspaceId}/integrations/{connectorId}` and `integrationSecrets/{connectorId}`: the connected invoicing service, such as `fakturownia`; the credentials are only in the secrets document, which no web client can read.
- `workspaces/{workspaceId}/invoices/{invoiceId}` and `invoicedEntries/{entryId}`: invoices created in an invoicing service with their lines and their service (`provider`), and which invoice line each entry is billed on.
- `workspaces/{workspaceId}/projects/{projectId}`: name, client ID, description, color, estimate, archived flag, timestamps.
- `workspaces/{workspaceId}/tasks/{taskId}`: project ID, name, estimate, archived flag, timestamps.
- `workspaces/{workspaceId}/timeEntries/{entryId}`: user UID, user-name snapshot, description, client/project/task IDs and display snapshots, `startAt`, nullable `endAt`, the IANA time zone the timer was started in (`startTimeZone`, set on timer start only), an `autoStopped` flag set only by the scheduled auto-stop, billable boolean, created/updated timestamps, optional deleted/archive marker if soft deletion is used.
- `workspaces/{workspaceId}/budgets/{budgetId}`: tracked user UID and name snapshot, project or client target with a name snapshot, inclusive start and end calendar days (at most 731 days), target minutes per weekday, exception dates, archived flag, creator, created/updated timestamps. Progress is calculated in the browser from the tracked member's completed entries, with days in the member's snapshot timezone (falling back to the viewer's timezone when a member joined before the snapshot existed). Client budgets count entries by their client snapshot. Past days are under, met (an exact match in whole minutes), or over; the running balance covers past days plus the time logged today, and today's target is due only when the day ends. With time off on, the member's approved leave lowers each day's target by the share of the day taken off.

- `workspaces/{workspaceId}/leaveTypes/{typeId}`: name, color, unit, requires-approval flag, default yearly allowance (nullable), archived flag, timestamps. The built-in `holiday` and `sick` IDs fall back to code defaults until saved.
- `workspaces/{workspaceId}/leaveAllowances/{uid_typeId_year}`: member UID, type ID, year, allowance override (nullable), adjustments log (days, note, by, at), last editor, timestamps.
- `workspaces/{workspaceId}/leaveRequests/{requestId}`: member UID and name snapshot, type ID, year, inclusive start and end dates, half-day flags, working days, note, status (`pending`, `approved`, `rejected`, `cancelled`), over-allowance flag and days, auto-approval flag and reason, decider, decision time and comment, canceller and time, timestamps. Written only by the leave callables, in transactions serialized per member.
- `workspaces/{workspaceId}/attendance/{shiftId}` and `attendanceState/{uid}`: member UID and name snapshot, start and nullable end with their time zones and sources, missing clock-out flag, timestamps; and which shift each member is clocked in to. `attendance/{shiftId}/changes/{changeId}` keeps each correction: old and new times, who made it and the reason.
- `workspaces/{workspaceId}/kiosks/{kioskId}`, `attendancePins/{uid}` and `attendanceSecrets/{id}`: the connected tablets, who has a PIN and since when, and the hashes of PINs and tablet keys, which no client can read. `kioskPairings/{codeHash}` finds the workspace of a one-time pairing code.

Use server timestamps for audit fields. Store instants as Firestore timestamps. Do not treat client-supplied role, owner, or membership fields as authoritative.

## 8. Security requirements

- Deny by default in Firestore Security Rules.
- A user may read workspace data only if they have an active membership record for that workspace.
- Members and managers may create and change only their own time entries; owners may manage all workspace entries. Owners and managers may read all workspace entries. Validate allowed fields, types, timestamps, and workspace scope in rules and trusted functions.
- Members and managers cannot write membership, invitation, or workspace-owner fields directly. Only the owner can change a member's role, through a trusted callable.
- Only the owner can manage invites, members, and workspace settings. Owners and managers manage clients, projects, and tasks; managers can additionally manage budgets and decide other people's time off. Time-off writes go only through trusted callables, which enforce status transitions, approver eligibility (nobody decides their own request), overlap, and over-allowance marking.
- Invitation tokens must be high entropy, stored as hashes, expire, and be single-use. Do not expose open invitation enumeration.
- Restrict Firebase API keys by app/domain where supported; document that Firebase client API keys are identifiers, not secrets.
- Include a security rules test matrix and emulator-based verification before release.
- Do not log passwords, invitation tokens, or full time-entry notes in server logs.

## 9. Non-functional requirements

- Correct timer accounting across reloads and background tabs.
- No silent data loss on failed writes; display pending/error states and allow safe retry.
- Support at least 100 users and 100,000 time entries per workspace as a design target, subject to Firestore query/index constraints.
- Paginate detailed entry lists; do not fetch an entire workspace’s history by default.
- Use indexes for supported report and list filters; document any Firestore composite indexes.
- Keep the core experience usable on current major browsers and narrow mobile screens.
- Provide useful empty states, loading states, and recoverable error messages.
- Maintainable code with linting, formatting, and a documented contribution process.

## 10. Open-source and deployment requirements

- Publish source under the MIT License unless maintainers choose another license before the first public release.
- Include `README.md`, `LICENSE`, `.env.example` or equivalent Firebase config template, Firebase project setup steps, local emulator instructions, build/deploy instructions, and troubleshooting.
- A user must be able to clone the repository, create/configure their Firebase project, deploy Hosting and required functions/rules/indexes, and operate the app without an account on a project-maintainer service.
- Include a Firebase configuration wizard or precise manual setup instructions; never commit real project credentials.
- Document cost ownership, Firestore data export/backup options, account deletion behavior, and how to tear down deployed resources.
- Include seed/demo data only through an explicit local-development command; never seed production automatically.

## 11. Acceptance criteria for v1

- A new deployer can configure and deploy the app to their Firebase project using only repository instructions.
- A new user can register, create a workspace, and start a timer with a description.
- The running timer remains accurate after reload and can be stopped to produce a completed entry with the expected duration.
- A user can edit, delete, and manually add their own entries; invalid or overlapping entries are rejected with a clear message.
- A workspace owner can invite a second user, revoke an invite, and remove a member; members cannot perform owner-only actions.
- Workspace data is inaccessible to an authenticated user who is not a member, including by direct Firestore requests.
- Users can create and select clients, projects, and tasks; historical entries remain readable when an association is archived.
- Summary and detailed reports honor date and access filters; detailed results export correctly to CSV.
- Firestore rules and trusted functions are verified in the Emulator Suite against authorized and unauthorized cases.
- The app works on desktop and mobile web, with accessible labels and keyboard-operable timer controls.

## 12. Decisions to settle during implementation

- Whether to use Firebase email-link or email/password authentication in addition to the required email/password baseline.
- Whether invitations are email-delivered through an optional provider or copied as invite links by the owner. The first deployment must not depend on an undisclosed maintainer service.
- Whether deleted entries are hard-deleted or soft-deleted with a recovery period.
- Exact report date semantics for users in different timezones; recommended default is each user’s local timezone, with workspace-wide reports using an explicitly selected timezone.
- Whether the first release includes a visual weekly grid or a simpler day-grouped timesheet list.
