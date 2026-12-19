// The reasons a callable can fail and their English messages. No Firebase imports, so the web app's unit tests can
// load it; functions/src/errors.ts turns a reason into an HttpsError.

/**
 * The expected ways a callable can fail, with their English message. A failure is sent with `details.reason` set to
 * its key (plus any `{{placeholder}}` values), so the web app shows it in the user's language from `serverErrors` in
 * src/locales. The English message is the fallback for older clients and for logs. tests/unit/server-errors.test.ts
 * checks this table matches src/locales/serverErrors/en.json, so add new reasons in both places.
 */
export const ERROR_MESSAGES = {
  // Request shape: the web app sends valid values, so these mostly reach other callers.
  invalidRequestBody: 'The request body must be an object.',
  invalidField: 'Enter a valid {{field}}.',
  invalidTimeZone: 'Enter a valid time zone.',
  invalidDisplayName: 'Enter a valid display name.',
  invalidWeekStart: 'Choose Monday or Sunday as the week start.',
  invalidEmail: 'Enter a valid email address.',
  invalidRole: 'Choose manager or member.',
  invalidBillable: 'Enter a valid billable value.',
  invalidArchived: 'Enter a valid archived value.',
  invalidDateRange: 'Choose a valid date range.',
  invalidYear: 'Enter a valid year.',
  invalidColor: 'Choose a valid color.',
  invalidLeaveUnit: 'Choose full days or half days.',
  invalidDecision: 'Choose to approve or reject the request.',
  // Account and sign-in.
  signInRequired: 'Sign in to continue.',
  accountEmailRequired: 'Your account needs an email address.',
  notWorkspaceMember: 'You are not a member of this workspace.',
  // Invitations and members.
  verifyEmailBeforeInvitation: 'Verify your email address before accepting an invitation.',
  invitationInvalid: 'The invitation link is not valid.',
  invitationUnavailable: 'This invitation is no longer available.',
  alreadyInWorkspace: 'You already belong to this workspace.',
  invitationExpired: 'This invitation has expired or is not for your account.',
  ownerManagesMembers: 'Only the workspace owner can manage members.',
  personAlreadyMember: 'This person is already a workspace member.',
  invitationAlreadyPending: 'A pending invitation already exists for this email.',
  invitationNotPending: 'This invitation is no longer pending.',
  ownerCannotLeave: 'The workspace owner cannot remove themselves.',
  memberNotFound: 'This workspace member no longer exists.',
  ownerCannotChangeOwnRole: 'The workspace owner cannot change their own role.',
  // Time entries.
  endNotAfterStart: 'The end time must be later than the start time.',
  entryNotFound: 'This time entry no longer exists.',
  stopTimerBeforeEditing: 'Stop the running timer before editing its entry.',
  ownEntriesOnly: 'You can only edit your own time entries.',
  activeWorkRequired: 'Choose an active client, project, and task.',
  projectClientMismatch: 'This project belongs to a different client.',
  taskProjectMismatch: 'This task belongs to a different project.',
  overlapsEntry: 'This time overlaps another entry for this user. Adjust the start or end time.',
  overlapsTimer: 'This time overlaps the user’s running timer. Stop the timer or choose a different time.',
  entriesChangedConcurrently: 'Another change to these time entries was saved at the same moment. Try saving again.',
  // Clockify import.
  importChunkSize: 'Send between 1 and {{max}} rows at a time.',
  importLineRequired: 'Every row needs its line number.',
  importLineDuplicate: 'Every row needs a different line number.',
  importNotAllowed: 'Only the workspace owner and managers can import time entries.',
  importChangedConcurrently: 'Other time entries were saved at the same moment. Try the import again.',
  // Budgets.
  weekdayTargetsRequired: 'Enter target minutes for each weekday.',
  weekdayTargetsRange: 'Weekday targets must be whole minutes between 0 and 1440.',
  weekdayTargetMissing: 'Set a target above zero for at least one weekday.',
  budgetTargetRequired: 'Choose a project or a client.',
  endDateBeforeStart: 'The end date must be on or after the start date.',
  budgetTooLong: 'A budget can span at most {{max}} days.',
  budgetExceptionsInvalid: 'Enter valid exception dates.',
  budgetExceptionsOutside: 'Exception dates must fall between the start and end dates.',
  budgetsNotAllowed: 'Only the workspace owner and managers can manage budgets.',
  budgetNotFound: 'This budget no longer exists.',
  budgetArchived: 'Restore this budget before editing it.',
  activeMemberRequired: 'Choose an active workspace member.',
  activeTargetRequired: 'Choose an active project or client.',
  budgetNotArchived: 'Archive this budget before deleting it.',
  // Time off.
  allowanceRange: 'Allowances are whole or half days between 0 and {{max}}.',
  timeOffNotAllowed: 'Only the workspace owner and managers can manage time off.',
  timeOffChangedConcurrently: 'Another time-off change for this member was saved at the same moment. Try again.',
  leaveTypesOwnerOnly: 'Only the workspace owner can manage leave types.',
  leaveTypeNotFound: 'This leave type no longer exists.',
  leaveTypesLimit: 'A workspace can have at most {{max}} custom types.',
  ownAllowance: 'Ask the workspace owner to change your own allowance.',
  adjustmentInvalid: 'Adjust by a whole or half number of days other than zero.',
  adjustmentsLimit: 'A member can have at most {{max}} adjustments a year.',
  leaveCrossesYear: 'Leave that crosses the new year needs one request for each year.',
  activeLeaveTypeRequired: 'Choose an active leave type.',
  leaveFullDaysOnly: 'This leave type is taken in full days.',
  leaveNoWorkingDays: 'Choose dates that include at least one working day.',
  leaveOverlaps: 'These dates overlap another pending or approved request of yours.',
  leaveRequestNotFound: 'This request no longer exists.',
  ownLeaveDecision: 'Someone else has to decide your own time off.',
  leaveAlreadyDecided: 'This request has already been decided.',
  leaveStarted: 'This leave has started. Ask an approver to cancel it.',
  leaveNotCancellable: 'This request can no longer be cancelled.',
  // Rates and invoices.
  invalidHourlyRate: 'Enter a valid hourly rate.',
  invalidDiscount: 'Enter a discount from 1 to 100 percent.',
  invalidRecalculation: 'Choose how to recalculate the amounts.',
  recalculateNotAllowed: 'Only workspace owners and managers can recalculate amounts.',
  recalculationTooLarge: 'This range has more than {{max}} entries. Choose a shorter range.',
  invoicesOwnerOnly: 'Only workspace owners can manage invoices.',
  invalidInvoiceGrouping: 'Choose how to group the invoice lines.',
  invalidInvoiceKind: 'Choose a VAT invoice or a proforma.',
  invalidTaxRate: 'Choose a VAT rate.',
  fakturowniaAddressRequired: 'Enter your Fakturownia account address.',
  invalidApiToken: 'Enter a valid API token.',
  ifirmaLoginRequired: 'Enter your iFirma login.',
  invalidIfirmaKey: 'Enter the invoice API key from iFirma: an even number of hexadecimal characters.',
  previewInvoiceFirst: 'Preview the invoice first.',
  // Attendance.
  attendanceOwnerOnly: 'Only the workspace owner can change attendance settings.',
  attendanceOff: 'Attendance is off in this workspace. Ask the owner to turn it on.',
  attendanceChangedConcurrently: 'You clocked in or out on another device at the same moment. Try again.',
  attendanceManagersOnly: 'Only owners and managers can correct shifts.',
  attendanceShiftNotFound: 'That shift no longer exists.',
  attendanceShiftChanged: 'This shift changed since you opened it. Close this window and correct it again.',
  attendanceNothingChanged: 'Change the start or the end first.',
  attendanceInFuture: 'A shift can’t start or end in the future.',
  attendanceMovedTooFar: 'The start can move by at most {{max}} hours.',
  attendanceEndRequired: 'Enter when the shift ended.',
  attendanceEndBeforeStart: 'The end must be after the start.',
  attendanceTooLong: 'A shift can’t be longer than {{max}} hours.',
  attendanceOverlap: 'These times overlap another shift of the same person.',
  kioskManagersOnly: 'Only owners and managers can manage kiosks and other people’s PINs.',
  kioskLimit: 'A workspace can have at most {{max}} kiosks. Disconnect one first.',
  kioskNoFreePin: 'Couldn’t find a free PIN. Try again.',
  kioskCodeInvalid: 'This code is wrong or has expired. Check it, or ask for a new one.',
  kioskDisconnected: 'This tablet was disconnected. Ask an owner or manager for a new code.',
  kioskWrongPin: 'Wrong PIN. Try again.',
  kioskQrExpired: 'This QR code has expired. Scan the one on the tablet again.',
  kioskTooManyPins: 'Too many wrong PINs on this tablet. Wait {{minutes}} min, or clock in on your phone.',
  // Connected AI apps.
  connectionRequestExpired: 'This connection request has expired. Start connecting again from your AI app.',
  connectedAppNotFound: 'That connected app no longer exists.',
} as const

export type ErrorReason = keyof typeof ERROR_MESSAGES

/** Values for a message's `{{placeholders}}`; they are sent in `details` too. */
export type ErrorValues = Record<string, string | number>

/** The English message for `reason`, with its `{{placeholders}}` filled from `values`. */
export function errorMessage(reason: ErrorReason, values: ErrorValues = {}): string {
  return ERROR_MESSAGES[reason].replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  )
}
