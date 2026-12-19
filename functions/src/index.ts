import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { FieldValue, getFirestore, Timestamp, type DocumentReference, type Transaction } from 'firebase-admin/firestore'
import { defineBoolean, defineString } from 'firebase-functions/params'
import { logger } from 'firebase-functions'
import { HttpsError, onCall, onRequest, type CallableRequest } from 'firebase-functions/v2/https'
import { appError, type CallableErrorCode } from './errors'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { region as regionV1 } from 'firebase-functions/v1'
import { getDemoGuardResult } from './demo/config'
import { resetDemoProject } from './demo/reset'
import { DEMO_RESET_SCHEDULE, DEMO_RESET_TIME_ZONE } from './demo/schedule'
import { autoStopRunningTimers } from './timers/autoStop'
import { clockAttendance as runClockAttendance, closeShift, readOpenShift } from './attendance/clock'
import { correctAttendance as runCorrectAttendance } from './attendance/correct'
import {
  clockOnKiosk as runClockOnKiosk,
  clockWithKioskQr,
  createKiosk as runCreateKiosk,
  identifyOnKiosk as runIdentifyOnKiosk,
  pairKiosk as runPairKiosk,
  removeKiosk as runRemoveKiosk,
  syncKiosk as runSyncKiosk,
} from './attendance/kiosks'
import { readPinDocuments, setPin } from './attendance/pins'
import { saveManualEntry } from './timeEntries/manualEntry'
import {
  type ImportCatalog,
  type ImportSkipReason,
  DEFAULT_IMPORT_PROJECT_COLOR,
  IMPORT_CHUNK_SIZE,
  MAX_IMPORT_DESCRIPTION_LENGTH,
  MAX_IMPORT_NAME_LENGTH,
  findClient,
  findProject,
  findTask,
} from './import/clockifyCsv'
import {
  approveAuthorizationRequest,
  denyAuthorizationRequest,
  describeAuthorizationRequest,
  getGrantId,
  getRequestId,
  listConnections,
  revokeAllConnections,
  revokeConnection,
} from './mcp/consent'
import { projectIdFromEnv } from './mcp/baseUrl'
import { resolveTimeZone, zonedDay } from './timers/midnight'
import { syncEntryRate } from './rates/entryRates'
import {
  type RecalculationMode,
  MAX_RECALCULATION_ENTRIES,
  TooManyEntriesError,
  recalculateEntryRates as runEntryRateRecalculation,
} from './rates/recalculate'
import { MAX_RATE_MINOR } from '../../shared/billableRates'
import {
  INVOICE_KINDS,
  LINE_GROUPINGS,
  MAX_INVOICE_ENTRIES,
  MAX_LINE_NAME_LENGTH,
  type InvoiceKind,
  type LineGrouping,
  isInvoiceNumber,
  MAX_EXEMPTION_TEXT_LENGTH,
  isInvoiceTaxRate,
} from '../../shared/invoicing'
import {
  CONNECTORS,
  CORRECTION_REASON_KINDS,
  type CorrectionReasonKind,
  ConnectorError,
  CredentialsError,
  describeConnector,
} from './invoicing/connectors'
import {
  type CorrectionOptions,
  type InvoiceOptions,
  type InvoiceRequest,
  InvoicingError,
  LEGACY_PROVIDER,
  connectInvoicing as runConnectInvoicing,
  correctInvoice as runCorrectInvoice,
  createInvoice as runCreateInvoice,
  disconnectInvoicing as runDisconnectInvoicing,
  ignoreInvoiceChanges,
  listExemptions as runListExemptions,
  previewInvoice as runPreviewInvoice,
  refreshInvoice as runRefreshInvoice,
  refreshInvoicedEntry,
} from './invoicing/invoices'
import {
  BROWSER_CLOCK_SOURCES,
  type BrowserClockSource,
  MAX_KIOSK_NAME_LENGTH,
  MAX_REASON_LENGTH,
  PIN_LENGTH,
} from '../../shared/attendance'
import { isCalendarDay, zonedRange } from '../../shared/zonedDates'
import {
  type ApproverCandidate,
  type LeaveRange,
  type LeaveStatus,
  type LeaveTypeSettings,
  type LeaveUnit,
  BUILT_IN_LEAVE_TYPES,
  MAX_ADJUSTMENTS,
  MAX_LEAVE_DAYS,
  allowanceDocumentId,
  canCancelLeave,
  canDecideLeave,
  countLeaveDays,
  hasEligibleApprover,
  isBuiltInLeaveType,
  isHalfDayAmount,
  leaveBalance,
  overAllowanceDays,
  rangesOverlap,
} from './timeOff/leave'

initializeApp()

const db = getFirestore()
// Must match VITE_FIREBASE_FUNCTIONS_REGION in the web app; set FUNCTIONS_REGION in functions/.env to change it.
const REGION = defineString('FUNCTIONS_REGION', {
  default: 'europe-west1',
  description: 'Cloud Functions region. Must match VITE_FIREBASE_FUNCTIONS_REGION in the web app.',
})
// Optional so self-hosters without App Check keep working; set ENFORCE_APP_CHECK=true in functions/.env to enforce.
const ENFORCE_APP_CHECK = defineBoolean('ENFORCE_APP_CHECK', {
  default: false,
  description: 'Reject callable requests without a valid Firebase App Check token.',
})
const FUNCTION_OPTIONS = { region: REGION, maxInstances: 3, enforceAppCheck: ENFORCE_APP_CHECK }

type CallableData = Record<string, unknown>

// Managers can read every workspace entry and manage budgets; otherwise they have member permissions.
type WorkspaceRole = 'owner' | 'manager' | 'member'
const ASSIGNABLE_ROLES: WorkspaceRole[] = ['manager', 'member']

function getData(value: unknown): CallableData {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw appError('invalid-argument', 'invalidRequestBody')
  }
  return value as CallableData
}

function getRequiredText(data: CallableData, field: string, maxLength: number): string {
  const value = data[field]
  if (typeof value !== 'string') {
    throw appError('invalid-argument', 'invalidField', { field })
  }
  const normalizedValue = value.trim()
  if (normalizedValue.length === 0 || normalizedValue.length > maxLength) {
    throw appError('invalid-argument', 'invalidField', { field })
  }
  return normalizedValue
}

// Like getRequiredText, but an empty value is allowed.
function getOptionalText(data: CallableData, field: string, maxLength: number): string {
  const value = data[field]
  if (typeof value !== 'string') {
    throw appError('invalid-argument', 'invalidField', { field })
  }
  const normalizedValue = value.trim()
  if (normalizedValue.length > maxLength) {
    throw appError('invalid-argument', 'invalidField', { field })
  }
  return normalizedValue
}

function getTimeZone(data: CallableData): string {
  const timezone = data.timezone
  if (typeof timezone !== 'string' || timezone.length > 100) {
    throw appError('invalid-argument', 'invalidTimeZone')
  }
  try {
    // Constructing a formatter throws a RangeError for an unknown time zone.
    // oxlint-disable-next-line no-new
    new Intl.DateTimeFormat('en', { timeZone: timezone })
    return timezone
  } catch {
    throw appError('invalid-argument', 'invalidTimeZone')
  }
}

function getDisplayName(data: CallableData): string {
  const displayName = data.displayName
  if (typeof displayName !== 'string' || displayName.trim().length > 80) {
    throw appError('invalid-argument', 'invalidDisplayName')
  }
  return displayName.trim()
}

// Older clients omit the week start, so a missing value keeps the Monday default.
function getWeekStartsOn(data: CallableData): 0 | 1 {
  const weekStartsOn = data.weekStartsOn
  if (weekStartsOn === undefined) return 1
  if (weekStartsOn !== 0 && weekStartsOn !== 1) {
    throw appError('invalid-argument', 'invalidWeekStart')
  }
  return weekStartsOn
}

function getDocumentId(data: CallableData, field: string): string {
  const value = getRequiredText(data, field, 128)
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw appError('invalid-argument', 'invalidField', { field })
  }
  return value
}

function getAuthenticatedUser(request: CallableRequest<unknown>) {
  if (!request.auth) throw appError('unauthenticated', 'signInRequired')

  const email = request.auth.token.email
  return {
    uid: request.auth.uid,
    email: typeof email === 'string' ? email.toLowerCase() : '',
    emailVerified: request.auth.token.email_verified === true,
  }
}

export const createWorkspace = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  if (!user.email) throw appError('failed-precondition', 'accountEmailRequired')
  const data = getData(request.data)
  const name = getRequiredText(data, 'name', 80)
  const timezone = getTimeZone(data)
  const displayName = getDisplayName(data)
  const weekStartsOn = getWeekStartsOn(data)

  const workspaceRef = db.collection('workspaces').doc()
  const memberRef = workspaceRef.collection('members').doc(user.uid)
  const userRef = db.collection('users').doc(user.uid)

  await db.runTransaction(async (transaction) => {
    const userSnapshot = await transaction.get(userRef)
    const now = FieldValue.serverTimestamp()

    transaction.create(workspaceRef, {
      name,
      ownerUid: user.uid,
      weekStartsOn,
      createdAt: now,
      updatedAt: now,
    })
    transaction.create(memberRef, {
      uid: user.uid,
      email: user.email,
      displayName,
      role: 'owner',
      status: 'active',
      timezone,
      joinedAt: now,
    })
    transaction.set(
      userRef,
      {
        displayName,
        email: user.email,
        timezone,
        ...(userSnapshot.exists ? {} : { createdAt: now }),
        updatedAt: now,
      },
      { merge: true },
    )
  })

  return { workspaceId: workspaceRef.id }
})

export const acceptWorkspaceInvitation = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  if (!user.email || !user.emailVerified) {
    throw appError('failed-precondition', 'verifyEmailBeforeInvitation')
  }

  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const invitationId = getDocumentId(data, 'invitationId')
  const invitationToken = getRequiredText(data, 'token', 128)
  if (invitationToken.length < 43) {
    throw appError('invalid-argument', 'invitationInvalid')
  }
  const timezone = getTimeZone(data)
  const displayName = getDisplayName(data)
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const invitationRef = workspaceRef.collection('invitations').doc(invitationId)
  const memberRef = workspaceRef.collection('members').doc(user.uid)
  const userRef = db.collection('users').doc(user.uid)

  await db.runTransaction(async (transaction) => {
    const [workspaceSnapshot, invitationSnapshot, memberSnapshot, userSnapshot] = await Promise.all([
      transaction.get(workspaceRef),
      transaction.get(invitationRef),
      transaction.get(memberRef),
      transaction.get(userRef),
    ])

    if (!workspaceSnapshot.exists || !invitationSnapshot.exists) {
      throw appError('not-found', 'invitationUnavailable')
    }
    if (memberSnapshot.exists && memberSnapshot.data()?.status !== 'removed') {
      throw appError('already-exists', 'alreadyInWorkspace')
    }

    const invitation = invitationSnapshot.data()
    const expiresAt = invitation?.expiresAt
    if (
      invitation?.status !== 'pending' ||
      invitation.role !== 'member' ||
      typeof invitation.email !== 'string' ||
      invitation.email.toLowerCase() !== user.email ||
      typeof invitation.tokenHash !== 'string' ||
      !matchesTokenHash(invitationToken, invitation.tokenHash) ||
      !(expiresAt instanceof Timestamp) ||
      expiresAt.toMillis() <= Date.now()
    ) {
      throw appError('failed-precondition', 'invitationExpired')
    }

    const now = FieldValue.serverTimestamp()
    transaction.set(memberRef, {
      uid: user.uid,
      email: user.email,
      displayName,
      role: 'member',
      status: 'active',
      timezone,
      joinedAt: now,
    })
    transaction.update(invitationRef, { status: 'accepted', acceptedBy: user.uid, acceptedAt: now })
    transaction.set(
      userRef,
      {
        displayName,
        email: user.email,
        timezone,
        ...(userSnapshot.exists ? {} : { createdAt: now }),
        updatedAt: now,
      },
      { merge: true },
    )
  })

  return { workspaceId }
})

export const createWorkspaceInvitation = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const email = getRequiredText(data, 'email', 254).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw appError('invalid-argument', 'invalidEmail')
  }
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const ownerRef = workspaceRef.collection('members').doc(user.uid)
  const membersQuery = workspaceRef.collection('members').where('email', '==', email)
  const invitationsQuery = workspaceRef.collection('invitations').where('email', '==', email)
  const invitationRef = workspaceRef.collection('invitations').doc()
  const token = randomBytes(32).toString('base64url')
  const now = Timestamp.now()
  const expiresAt = Timestamp.fromMillis(now.toMillis() + 7 * 24 * 60 * 60 * 1000)

  await db.runTransaction(async (transaction) => {
    const [owner, members, invitations] = await Promise.all([
      transaction.get(ownerRef),
      transaction.get(membersQuery),
      transaction.get(invitationsQuery),
    ])
    if (!owner.exists || owner.data()?.role !== 'owner' || owner.data()?.status === 'removed') {
      throw appError('permission-denied', 'ownerManagesMembers')
    }
    if (members.docs.some((member) => member.data().status !== 'removed')) {
      throw appError('already-exists', 'personAlreadyMember')
    }
    if (invitations.docs.some((invitation) => invitation.data().status === 'pending')) {
      throw appError('already-exists', 'invitationAlreadyPending')
    }
    transaction.create(invitationRef, {
      email,
      role: 'member',
      tokenHash: createHash('sha256').update(token).digest('hex'),
      expiresAt,
      status: 'pending',
      createdBy: user.uid,
      createdAt: FieldValue.serverTimestamp(),
    })
  })
  return { invitationId: invitationRef.id, token, expiresAt: expiresAt.toMillis() }
})

export const revokeWorkspaceInvitation = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const invitationId = getDocumentId(data, 'invitationId')
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const ownerRef = workspaceRef.collection('members').doc(user.uid)
  const invitationRef = workspaceRef.collection('invitations').doc(invitationId)
  await db.runTransaction(async (transaction) => {
    const [owner, invitation] = await Promise.all([transaction.get(ownerRef), transaction.get(invitationRef)])
    if (!owner.exists || owner.data()?.role !== 'owner' || owner.data()?.status === 'removed') {
      throw appError('permission-denied', 'ownerManagesMembers')
    }
    if (!invitation.exists || invitation.data()?.status !== 'pending') {
      throw appError('failed-precondition', 'invitationNotPending')
    }
    transaction.update(invitationRef, { status: 'revoked', revokedAt: FieldValue.serverTimestamp() })
  })
  return { invitationId }
})

export const removeWorkspaceMember = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const memberUid = getDocumentId(data, 'memberUid')
  if (memberUid === user.uid) throw appError('failed-precondition', 'ownerCannotLeave')
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const ownerRef = workspaceRef.collection('members').doc(user.uid)
  const memberRef = workspaceRef.collection('members').doc(memberUid)
  const timerRef = workspaceRef.collection('activeTimers').doc(memberUid)
  await db.runTransaction(async (transaction) => {
    const [owner, member, timer, openShift, pinDocuments] = await Promise.all([
      transaction.get(ownerRef),
      transaction.get(memberRef),
      transaction.get(timerRef),
      readOpenShift(transaction, workspaceRef, memberUid),
      readPinDocuments(transaction, workspaceRef, memberUid),
    ])
    if (!owner.exists || owner.data()?.role !== 'owner' || owner.data()?.status === 'removed') {
      throw appError('permission-denied', 'ownerManagesMembers')
    }
    if (!member.exists || !ASSIGNABLE_ROLES.includes(member.data()?.role)) {
      throw appError('not-found', 'memberNotFound')
    }
    if (timer.exists && typeof timer.data()?.entryId === 'string') {
      const entryRef = workspaceRef.collection('timeEntries').doc(timer.data()!.entryId as string)
      const entry = await transaction.get(entryRef)
      if (entry.exists && entry.data()?.endAt == null) {
        transaction.update(entryRef, { endAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() })
      }
    }
    transaction.update(memberRef, { status: 'removed', removedAt: FieldValue.serverTimestamp() })
    if (timer.exists) transaction.delete(timerRef)
    if (openShift) closeShift(transaction, openShift, { nowMs: Date.now(), source: 'removed', timeZone: null })
    for (const pinDocument of pinDocuments) transaction.delete(pinDocument)
  })
  return { memberUid }
})

export const setWorkspaceMemberRole = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const memberUid = getDocumentId(data, 'memberUid')
  const role = data.role
  if (typeof role !== 'string' || !(ASSIGNABLE_ROLES as string[]).includes(role)) {
    throw appError('invalid-argument', 'invalidRole')
  }
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const ownerRef = workspaceRef.collection('members').doc(user.uid)
  const memberRef = workspaceRef.collection('members').doc(memberUid)
  await db.runTransaction(async (transaction) => {
    const [owner, member] = await Promise.all([transaction.get(ownerRef), transaction.get(memberRef)])
    if (!owner.exists || owner.data()?.role !== 'owner' || owner.data()?.status === 'removed') {
      throw appError('permission-denied', 'ownerManagesMembers')
    }
    if (memberUid === user.uid) {
      throw appError('failed-precondition', 'ownerCannotChangeOwnRole')
    }
    if (!member.exists || member.data()?.status === 'removed' || !ASSIGNABLE_ROLES.includes(member.data()?.role)) {
      throw appError('not-found', 'memberNotFound')
    }
    transaction.update(memberRef, { role: role as WorkspaceRole })
  })
  return { memberUid, role }
})

function getOptionalDocumentId(data: CallableData, field: string): string | null {
  return data[field] == null ? null : getDocumentId(data, field)
}

function getInstant(data: CallableData, field: string): Timestamp {
  const value = data[field]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw appError('invalid-argument', 'invalidField', { field })
  }
  return Timestamp.fromMillis(value)
}

function isAbortedError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && (error.code === 10 || error.code === 'aborted')
  )
}

// Creates or edits a completed entry. Overlap checks run in the same transaction as the write and every
// manual write for a user reads and writes that user's lock document, so concurrent saves are serialized:
// the later one retries, sees the earlier entry, and is rejected.
export const saveManualTimeEntry = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const entryId = getOptionalDocumentId(data, 'entryId')
  const description = getOptionalText(data, 'description', 500)
  const clientId = getOptionalDocumentId(data, 'clientId')
  const projectId = getOptionalDocumentId(data, 'projectId')
  const taskId = getOptionalDocumentId(data, 'taskId')
  if (typeof data.billable !== 'boolean') throw appError('invalid-argument', 'invalidBillable')
  const billable = data.billable
  const startAt = getInstant(data, 'startAt')
  const endAt = getInstant(data, 'endAt')
  const name = request.auth?.token.name
  const displayName = typeof name === 'string' && name.trim() ? name.trim() : user.email || user.uid

  const savedEntryId = await saveManualEntry(
    db,
    { uid: user.uid, displayName },
    { workspaceId, entryId, description, clientId, projectId, taskId, billable, startAt, endAt },
  )
  return { entryId: savedEntryId }
})

type ImportEntryRow = {
  line: number
  userId: string
  clientName: string | null
  projectName: string | null
  taskName: string | null
  description: string
  billable: boolean
  startAt: number
  endAt: number
}

/** A trimmed catalog name, `null` for none, or `undefined` when the value is not valid. */
function getImportName(value: unknown): string | null | undefined {
  if (value === null) return null
  if (typeof value !== 'string') return undefined
  const name = value.trim()
  if (name.length > MAX_IMPORT_NAME_LENGTH) return undefined
  return name || null
}

/** Reads one row of an import request; `null` when a field is missing or out of range. */
function getImportRow(line: number, value: unknown): ImportEntryRow | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const row = value as CallableData
  const clientName = getImportName(row.clientName)
  const projectName = getImportName(row.projectName)
  const taskName = getImportName(row.taskName)
  const { userId, description, billable, startAt, endAt } = row
  if (
    typeof userId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(userId) ||
    clientName === undefined ||
    projectName === undefined ||
    taskName === undefined ||
    (taskName !== null && projectName === null) ||
    typeof description !== 'string' ||
    description.trim().length > MAX_IMPORT_DESCRIPTION_LENGTH ||
    typeof billable !== 'boolean' ||
    typeof startAt !== 'number' ||
    !Number.isFinite(startAt) ||
    typeof endAt !== 'number' ||
    !Number.isFinite(endAt) ||
    endAt <= startAt
  ) {
    return null
  }
  return { line, userId, clientName, projectName, taskName, description: description.trim(), billable, startAt, endAt }
}

type ImportRowResult =
  { line: number; status: 'imported' } | { line: number; status: 'skipped'; reason: ImportSkipReason }
type CatalogMatch = { id: string; name: string }
type ResolvedImportRow = {
  row: ImportEntryRow
  client: CatalogMatch | null
  project: CatalogMatch | null
  task: CatalogMatch | null
}

// Imports up to IMPORT_CHUNK_SIZE completed entries from a Clockify export, for any active member. The web app parses
// the file, matches users by email, and sends rows in start order. This re-validates every row, creates missing
// clients, projects and tasks (an archived match is reused and stays archived), and skips rows that overlap an
// existing entry, a running timer, or another row of the same user, so re-sending a row skips it rather than
// duplicating it. Owners and managers may import.
export const importTimeEntries = onCall({ ...FUNCTION_OPTIONS, timeoutSeconds: 120 }, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  if (!Array.isArray(data.rows) || data.rows.length === 0 || data.rows.length > IMPORT_CHUNK_SIZE) {
    throw appError('invalid-argument', 'importChunkSize', { max: IMPORT_CHUNK_SIZE })
  }
  const requestRows = (data.rows as unknown[]).map((value) => {
    const line = typeof value === 'object' && value !== null ? (value as CallableData).line : undefined
    if (typeof line !== 'number' || !Number.isInteger(line) || line < 1) {
      throw appError('invalid-argument', 'importLineRequired')
    }
    return { line, row: getImportRow(line, value) }
  })
  if (new Set(requestRows.map(({ line }) => line)).size !== requestRows.length) {
    throw appError('invalid-argument', 'importLineDuplicate')
  }

  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const [members, clients, projects, tasks] = await Promise.all([
    workspaceRef.collection('members').get(),
    workspaceRef.collection('clients').get(),
    workspaceRef.collection('projects').get(),
    workspaceRef.collection('tasks').get(),
  ])
  const caller = members.docs.find((member) => member.id === user.uid)?.data()
  if (!caller || caller.status === 'removed' || (caller.role !== 'owner' && caller.role !== 'manager')) {
    throw appError('permission-denied', 'importNotAllowed')
  }
  const activeMembers = new Map(
    members.docs.filter((member) => member.data().status !== 'removed').map((member) => [member.id, member.data()]),
  )

  const results = new Map<number, ImportRowResult>()
  const rows: ImportEntryRow[] = []
  for (const { line, row } of requestRows) {
    if (!row) results.set(line, { line, status: 'skipped', reason: 'invalidRow' })
    else if (!activeMembers.has(row.userId)) results.set(line, { line, status: 'skipped', reason: 'unknownUser' })
    else rows.push(row)
  }

  // Match each row's names to the catalog and create what is missing.
  const asItem = (item: FirebaseFirestore.QueryDocumentSnapshot) => ({
    id: item.id,
    name: String(item.data().name ?? ''),
    archived: item.data().archived !== false,
  })
  const catalog: ImportCatalog = {
    clients: clients.docs.map(asItem),
    projects: projects.docs.map((item) => ({
      ...asItem(item),
      clientId: typeof item.data().clientId === 'string' ? (item.data().clientId as string) : null,
    })),
    tasks: tasks.docs.map((item) => ({ ...asItem(item), projectId: String(item.data().projectId ?? '') })),
  }
  const now = FieldValue.serverTimestamp()
  const creates: Array<{ ref: DocumentReference; values: Record<string, unknown> }> = []
  const created = { clients: 0, projects: 0, tasks: 0 }
  const resolved: ResolvedImportRow[] = rows.map((row) => {
    let client: CatalogMatch | null = null
    if (row.clientName) {
      client = findClient(catalog, row.clientName) ?? null
      if (!client) {
        const ref = workspaceRef.collection('clients').doc()
        client = { id: ref.id, name: row.clientName }
        catalog.clients.push({ ...client, archived: false })
        creates.push({ ref, values: { name: client.name, archived: false, createdAt: now, updatedAt: now } })
        created.clients += 1
      }
    }
    let project: CatalogMatch | null = null
    if (row.projectName) {
      const clientId = client?.id ?? null
      project = findProject(catalog, row.projectName, clientId) ?? null
      if (!project) {
        const ref = workspaceRef.collection('projects').doc()
        project = { id: ref.id, name: row.projectName }
        catalog.projects.push({ ...project, clientId, archived: false })
        creates.push({
          ref,
          values: {
            name: project.name,
            clientId,
            description: '',
            color: DEFAULT_IMPORT_PROJECT_COLOR,
            estimateMinutes: null,
            archived: false,
            createdAt: now,
            updatedAt: now,
          },
        })
        created.projects += 1
      }
    }
    let task: CatalogMatch | null = null
    if (row.taskName && project) {
      task = findTask(catalog, row.taskName, project.id) ?? null
      if (!task) {
        const ref = workspaceRef.collection('tasks').doc()
        task = { id: ref.id, name: row.taskName }
        catalog.tasks.push({ ...task, projectId: project.id, archived: false })
        creates.push({
          ref,
          values: {
            name: task.name,
            projectId: project.id,
            estimateMinutes: null,
            billable: false,
            archived: false,
            createdAt: now,
            updatedAt: now,
          },
        })
        created.tasks += 1
      }
    }
    return { row, client, project, task }
  })
  // Created in order (clients, projects, tasks), so a failure part-way never leaves a task without its project.
  for (let start = 0; start < creates.length; start += 400) {
    const batch = db.batch()
    for (const { ref, values } of creates.slice(start, start + 400)) batch.create(ref, values)
    await batch.commit()
  }

  const entriesRef = workspaceRef.collection('timeEntries')
  const byUser = new Map<string, ResolvedImportRow[]>()
  for (const item of resolved) byUser.set(item.row.userId, [...(byUser.get(item.row.userId) ?? []), item])

  try {
    await db.runTransaction(async (transaction) => {
      const users = await Promise.all(
        [...byUser].map(async ([userId, userRows]) => {
          const minStart = Math.min(...userRows.map((item) => item.row.startAt))
          const maxEnd = Math.max(...userRows.map((item) => item.row.endAt))
          const lockRef = workspaceRef.collection('timeEntryLocks').doc(userId)
          const [, active, overlapping] = await Promise.all([
            transaction.get(lockRef),
            transaction.get(workspaceRef.collection('activeTimers').doc(userId)),
            transaction.get(
              entriesRef
                .where('userId', '==', userId)
                .where('endAt', '>', Timestamp.fromMillis(minStart))
                .where('startAt', '<', Timestamp.fromMillis(maxEnd)),
            ),
          ])
          return { userId, userRows, lockRef, active, overlapping }
        }),
      )
      // A retried transaction decides every row again.
      const decisions: ImportRowResult[] = []
      for (const { userId, userRows, lockRef, active, overlapping } of users) {
        const existing = overlapping.docs.map((entry) => ({
          startAt: (entry.data().startAt as Timestamp).toMillis(),
          endAt: (entry.data().endAt as Timestamp).toMillis(),
        }))
        const activeStartAt = active.data()?.startAt
        const runningSince = activeStartAt instanceof Timestamp ? activeStartAt.toMillis() : null
        const member = activeMembers.get(userId)
        const userDisplayName = String(member?.displayName || member?.email || userId).slice(0, 320)
        const accepted: ImportEntryRow[] = []
        const sorted = [...userRows].sort((a, b) => a.row.startAt - b.row.startAt || a.row.line - b.row.line)
        for (const { row, client, project, task } of sorted) {
          const overlaps = (other: { startAt: number; endAt: number }) =>
            row.startAt < other.endAt && other.startAt < row.endAt
          const reason: ImportSkipReason | null = existing.some(overlaps)
            ? 'overlapsExisting'
            : runningSince !== null && row.endAt > runningSince
              ? 'overlapsRunningTimer'
              : accepted.some(overlaps)
                ? 'overlapsFile'
                : null
          if (reason) {
            decisions.push({ line: row.line, status: 'skipped', reason })
            continue
          }
          accepted.push(row)
          decisions.push({ line: row.line, status: 'imported' })
          transaction.create(entriesRef.doc(), {
            userId,
            userDisplayName,
            description: row.description,
            clientId: client?.id ?? null,
            clientName: client?.name.slice(0, MAX_IMPORT_NAME_LENGTH) ?? null,
            projectId: project?.id ?? null,
            projectName: project?.name.slice(0, MAX_IMPORT_NAME_LENGTH) ?? null,
            taskId: task?.id ?? null,
            taskName: task?.name.slice(0, MAX_IMPORT_NAME_LENGTH) ?? null,
            billable: row.billable,
            startAt: Timestamp.fromMillis(row.startAt),
            endAt: Timestamp.fromMillis(row.endAt),
            createdAt: now,
            updatedAt: now,
          })
        }
        if (accepted.length > 0) transaction.set(lockRef, { updatedAt: now })
      }
      for (const decision of decisions) results.set(decision.line, decision)
    })
  } catch (error) {
    if (isAbortedError(error)) {
      throw appError('aborted', 'importChangedConcurrently')
    }
    throw error
  }

  const imported = [...results.values()].filter((result) => result.status === 'imported').length
  logger.info('Imported time entries.', { workspaceId, rows: requestRows.length, imported, created })
  return { results: requestRows.map(({ line }) => results.get(line)), created }
})

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
const DAY_MS = 24 * 60 * 60 * 1000
// Bounds progress calculation to about two years of entries per budget.
const MAX_BUDGET_DAYS = 731
type BudgetTargetType = 'project' | 'client'

// Parses a `YYYY-MM-DD` calendar date to its UTC midnight, rejecting dates such as 2026-02-30.
function getCalendarDay(value: unknown, field: string): { day: string; millis: number } {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  if (!match) throw appError('invalid-argument', 'invalidField', { field })
  const [year, month, date] = match.slice(1).map(Number)
  const millis = Date.UTC(year, month - 1, date)
  const parsed = new Date(millis)
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== date) {
    throw appError('invalid-argument', 'invalidField', { field })
  }
  return { day: value as string, millis }
}

function getWeekdayMinutes(data: CallableData): Record<(typeof WEEKDAYS)[number], number> {
  const value = data.weekdayMinutes
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw appError('invalid-argument', 'weekdayTargetsRequired')
  }
  const input = value as Record<string, unknown>
  if (Object.keys(input).some((key) => !(WEEKDAYS as readonly string[]).includes(key))) {
    throw appError('invalid-argument', 'weekdayTargetsRequired')
  }
  const minutes = Object.fromEntries(
    WEEKDAYS.map((weekday) => {
      const dayMinutes = input[weekday]
      if (typeof dayMinutes !== 'number' || !Number.isInteger(dayMinutes) || dayMinutes < 0 || dayMinutes > 1440) {
        throw appError('invalid-argument', 'weekdayTargetsRange')
      }
      return [weekday, dayMinutes]
    }),
  ) as Record<(typeof WEEKDAYS)[number], number>
  if (WEEKDAYS.every((weekday) => minutes[weekday] === 0)) {
    throw appError('invalid-argument', 'weekdayTargetMissing')
  }
  return minutes
}

function getBudgetTarget(data: CallableData): { type: BudgetTargetType; id: string } {
  const target = getData(data.target)
  if (target.type !== 'project' && target.type !== 'client') {
    throw appError('invalid-argument', 'budgetTargetRequired')
  }
  return { type: target.type, id: getDocumentId(target, 'id') }
}

// Validates the budget's dates and returns its exceptions sorted and without duplicates.
function getBudgetDays(data: CallableData) {
  const start = getCalendarDay(data.startDay, 'start date')
  const end = getCalendarDay(data.endDay, 'end date')
  if (end.millis < start.millis) {
    throw appError('invalid-argument', 'endDateBeforeStart')
  }
  if ((end.millis - start.millis) / DAY_MS + 1 > MAX_BUDGET_DAYS) {
    throw appError('invalid-argument', 'budgetTooLong', { max: MAX_BUDGET_DAYS })
  }
  if (!Array.isArray(data.exceptions) || data.exceptions.length > MAX_BUDGET_DAYS) {
    throw appError('invalid-argument', 'budgetExceptionsInvalid')
  }
  const exceptions = data.exceptions.map((value: unknown) => {
    const exception = getCalendarDay(value, 'exception date')
    if (exception.millis < start.millis || exception.millis > end.millis) {
      throw appError('invalid-argument', 'budgetExceptionsOutside')
    }
    return exception.day
  })
  return { startDay: start.day, endDay: end.day, exceptions: [...new Set(exceptions)].sort() }
}

async function requireBudgetManager(transaction: Transaction, callerRef: DocumentReference) {
  const caller = (await transaction.get(callerRef)).data()
  if (!caller || caller.status === 'removed' || (caller.role !== 'owner' && caller.role !== 'manager')) {
    throw appError('permission-denied', 'budgetsNotAllowed')
  }
}

// Creates or edits a budget. A new user or target must be active; an unchanged one keeps its stored
// display snapshot even if the member was removed or the project/client archived later.
export const saveBudget = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const budgetId = getOptionalDocumentId(data, 'budgetId')
  const userId = getDocumentId(data, 'userId')
  const target = getBudgetTarget(data)
  const { startDay, endDay, exceptions } = getBudgetDays(data)
  const weekdayMinutes = getWeekdayMinutes(data)

  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const budgetsRef = workspaceRef.collection('budgets')
  const budgetRef = budgetId ? budgetsRef.doc(budgetId) : budgetsRef.doc()

  await db.runTransaction(async (transaction) => {
    await requireBudgetManager(transaction, workspaceRef.collection('members').doc(user.uid))
    const existing = budgetId ? (await transaction.get(budgetRef)).data() : undefined
    if (budgetId && !existing) throw appError('not-found', 'budgetNotFound')
    if (existing?.archived === true) throw appError('failed-precondition', 'budgetArchived')

    let userDisplayName = existing?.userDisplayName as string | undefined
    if (!existing || existing.userId !== userId) {
      const member = (await transaction.get(workspaceRef.collection('members').doc(userId))).data()
      if (!member || member.status === 'removed') {
        throw appError('failed-precondition', 'activeMemberRequired')
      }
      const name =
        typeof member.displayName === 'string' && member.displayName.trim() ? member.displayName : member.email
      userDisplayName = String(name ?? userId)
        .trim()
        .slice(0, 80)
    }

    let targetName = existing?.target?.name as string | undefined
    if (!existing || existing.target?.type !== target.type || existing.target?.id !== target.id) {
      const collectionName = target.type === 'project' ? 'projects' : 'clients'
      const item = (await transaction.get(workspaceRef.collection(collectionName).doc(target.id))).data()
      if (!item || item.archived !== false || typeof item.name !== 'string') {
        throw appError('failed-precondition', 'activeTargetRequired')
      }
      targetName = item.name.slice(0, 120)
    }

    const now = FieldValue.serverTimestamp()
    const values = {
      userId,
      userDisplayName,
      target: { ...target, name: targetName },
      startDay,
      endDay,
      weekdayMinutes,
      exceptions,
      updatedAt: now,
    }
    if (existing) transaction.update(budgetRef, values)
    else transaction.create(budgetRef, { ...values, archived: false, createdBy: user.uid, createdAt: now })
  })

  return { budgetId: budgetRef.id }
})

// Archived budgets drop out of progress views; restoring brings them back unchanged.
export const setBudgetArchived = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const budgetId = getDocumentId(data, 'budgetId')
  if (typeof data.archived !== 'boolean') throw appError('invalid-argument', 'invalidArchived')
  const archived = data.archived
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const budgetRef = workspaceRef.collection('budgets').doc(budgetId)

  await db.runTransaction(async (transaction) => {
    await requireBudgetManager(transaction, workspaceRef.collection('members').doc(user.uid))
    if (!(await transaction.get(budgetRef)).exists) throw appError('not-found', 'budgetNotFound')
    transaction.update(budgetRef, { archived, updatedAt: FieldValue.serverTimestamp() })
  })
  return { budgetId, archived }
})

// Only archived budgets can be deleted, so a delete is always a deliberate second step.
export const deleteBudget = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const budgetId = getDocumentId(data, 'budgetId')
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const budgetRef = workspaceRef.collection('budgets').doc(budgetId)

  await db.runTransaction(async (transaction) => {
    await requireBudgetManager(transaction, workspaceRef.collection('members').doc(user.uid))
    const budget = (await transaction.get(budgetRef)).data()
    if (!budget) throw appError('not-found', 'budgetNotFound')
    if (budget.archived !== true) throw appError('failed-precondition', 'budgetNotArchived')
    transaction.delete(budgetRef)
  })
  return { budgetId }
})

// Time off. Leave types, allowances, and requests are written only by the callables below; the rules let
// clients read them. Every write that changes a member's balance reads and writes that member's lock document,
// so concurrent submissions and decisions for one member are serialized and see each other's requests.

const MAX_CUSTOM_LEAVE_TYPES = 20
const LEAVE_UNITS: readonly LeaveUnit[] = ['day', 'half-day']

type MemberData = { role?: string; status?: string; displayName?: string; email?: string; timezone?: string }

function getBoolean(data: CallableData, field: string): boolean {
  const value = data[field]
  if (typeof value !== 'boolean') throw appError('invalid-argument', 'invalidField', { field })
  return value
}

function getLeaveYear(data: CallableData): number {
  const year = data.year
  if (typeof year !== 'number' || !Number.isInteger(year) || year < 2000 || year > 2100) {
    throw appError('invalid-argument', 'invalidYear')
  }
  return year
}

function getAllowanceDays(data: CallableData, field: string): number | null {
  const value = data[field]
  if (value === null) return null
  if (!isHalfDayAmount(value, 0, MAX_LEAVE_DAYS)) {
    throw appError('invalid-argument', 'allowanceRange', { max: MAX_LEAVE_DAYS })
  }
  return value
}

function getLeaveTypeSettings(data: CallableData): LeaveTypeSettings {
  const color = data.color
  if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) {
    throw appError('invalid-argument', 'invalidColor')
  }
  if (typeof data.unit !== 'string' || !(LEAVE_UNITS as readonly string[]).includes(data.unit)) {
    throw appError('invalid-argument', 'invalidLeaveUnit')
  }
  return {
    name: getRequiredText(data, 'name', 60),
    color: color.toLowerCase(),
    unit: data.unit as LeaveUnit,
    requiresApproval: getBoolean(data, 'requiresApproval'),
    defaultAllowanceDays: getAllowanceDays(data, 'defaultAllowanceDays'),
    archived: getBoolean(data, 'archived'),
  }
}

/** A stored leave type, or the built-in default when the owner has not saved one; `null` if it does not exist. */
async function readLeaveType(
  transaction: Transaction,
  workspaceRef: DocumentReference,
  typeId: string,
): Promise<LeaveTypeSettings | null> {
  const stored = (await transaction.get(workspaceRef.collection('leaveTypes').doc(typeId))).data()
  if (stored) return stored as LeaveTypeSettings
  return isBuiltInLeaveType(typeId) ? BUILT_IN_LEAVE_TYPES[typeId] : null
}

async function readActiveMember(transaction: Transaction, workspaceRef: DocumentReference, uid: string) {
  const member = (await transaction.get(workspaceRef.collection('members').doc(uid))).data() as MemberData | undefined
  if (!member || member.status === 'removed') return null
  return { uid, role: member.role ?? 'member', status: member.status, data: member }
}

function memberName(member: MemberData, fallback: string): string {
  const name = typeof member.displayName === 'string' && member.displayName.trim() ? member.displayName : member.email
  return String(name ?? fallback)
    .trim()
    .slice(0, 80)
}

/** Allowance, adjustments, and every request of one member, type, and year, read inside the transaction. */
async function readLeaveBalance(
  transaction: Transaction,
  workspaceRef: DocumentReference,
  uid: string,
  typeId: string,
  year: number,
  type: LeaveTypeSettings,
  excludeRequestId?: string,
) {
  const [allowance, requests] = await Promise.all([
    transaction.get(workspaceRef.collection('leaveAllowances').doc(allowanceDocumentId(uid, typeId, year))),
    transaction.get(workspaceRef.collection('leaveRequests').where('uid', '==', uid)),
  ])
  const allowanceData = allowance.data()
  const allowanceDays =
    allowanceData && typeof allowanceData.allowanceDays === 'number'
      ? allowanceData.allowanceDays
      : type.defaultAllowanceDays
  const adjustments = Array.isArray(allowanceData?.adjustments) ? (allowanceData.adjustments as { days: number }[]) : []
  const counted = requests.docs
    .filter((request) => request.id !== excludeRequestId)
    .map((request) => request.data() as { typeId: string; year: number; status: LeaveStatus; days: number })
    .filter((request) => request.typeId === typeId && request.year === year)
  return { balance: leaveBalance(allowanceDays, adjustments, counted), requests: requests.docs }
}

async function requireLeaveManager(transaction: Transaction, workspaceRef: DocumentReference, uid: string) {
  const caller = await readActiveMember(transaction, workspaceRef, uid)
  if (!caller || (caller.role !== 'owner' && caller.role !== 'manager')) {
    throw appError('permission-denied', 'timeOffNotAllowed')
  }
  return caller
}

function rethrowAborted(error: unknown): never {
  if (isAbortedError(error)) {
    throw appError('aborted', 'timeOffChangedConcurrently')
  }
  throw error
}

// Creates a custom leave type or saves a type's settings, including the built-in Holiday and Sick leave.
export const saveLeaveType = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const typeId = getOptionalDocumentId(data, 'typeId')
  const settings = getLeaveTypeSettings(data)
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const typesRef = workspaceRef.collection('leaveTypes')
  const typeRef = typeId ? typesRef.doc(typeId) : typesRef.doc()

  await db.runTransaction(async (transaction) => {
    const caller = await readActiveMember(transaction, workspaceRef, user.uid)
    if (caller?.role !== 'owner') {
      throw appError('permission-denied', 'leaveTypesOwnerOnly')
    }
    const existing = await transaction.get(typeRef)
    const now = FieldValue.serverTimestamp()
    if (existing.exists) {
      transaction.update(typeRef, { ...settings, updatedAt: now })
      return
    }
    if (typeId && !isBuiltInLeaveType(typeId)) throw appError('not-found', 'leaveTypeNotFound')
    if (!typeId) {
      const stored = await transaction.get(typesRef)
      const customCount = stored.docs.filter((item) => !isBuiltInLeaveType(item.id)).length
      if (customCount >= MAX_CUSTOM_LEAVE_TYPES) {
        throw appError('resource-exhausted', 'leaveTypesLimit', { max: MAX_CUSTOM_LEAVE_TYPES })
      }
    }
    transaction.create(typeRef, { ...settings, createdAt: now, updatedAt: now })
  })
  return { typeId: typeRef.id }
})

function getAllowanceTarget(data: CallableData) {
  return {
    workspaceId: getDocumentId(data, 'workspaceId'),
    uid: getDocumentId(data, 'uid'),
    typeId: getDocumentId(data, 'typeId'),
    year: getLeaveYear(data),
  }
}

// Shared checks for allowance edits: a manager or the owner, an existing type, and an active member. Managers
// cannot change their own allowance; the owner can.
async function prepareAllowanceEdit(
  transaction: Transaction,
  callerUid: string,
  target: ReturnType<typeof getAllowanceTarget>,
) {
  const workspaceRef = db.collection('workspaces').doc(target.workspaceId)
  const caller = await requireLeaveManager(transaction, workspaceRef, callerUid)
  if (caller.role !== 'owner' && caller.uid === target.uid) {
    throw appError('permission-denied', 'ownAllowance')
  }
  const [type, member] = await Promise.all([
    readLeaveType(transaction, workspaceRef, target.typeId),
    readActiveMember(transaction, workspaceRef, target.uid),
  ])
  if (!type) throw appError('not-found', 'leaveTypeNotFound')
  if (!member) throw appError('failed-precondition', 'activeMemberRequired')
  const allowanceRef = workspaceRef
    .collection('leaveAllowances')
    .doc(allowanceDocumentId(target.uid, target.typeId, target.year))
  const existing = (await transaction.get(allowanceRef)).data()
  return { allowanceRef, existing }
}

function newAllowance(target: ReturnType<typeof getAllowanceTarget>, now: FieldValue) {
  return {
    uid: target.uid,
    typeId: target.typeId,
    year: target.year,
    allowanceDays: null,
    adjustments: [],
    createdAt: now,
  }
}

// Overrides a member's yearly allowance for a type; `null` goes back to the type's default.
export const setLeaveAllowance = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const target = getAllowanceTarget(data)
  const allowanceDays = getAllowanceDays(data, 'allowanceDays')

  await db.runTransaction(async (transaction) => {
    const { allowanceRef, existing } = await prepareAllowanceEdit(transaction, user.uid, target)
    const now = FieldValue.serverTimestamp()
    const values = { allowanceDays, updatedBy: user.uid, updatedAt: now }
    if (existing) transaction.update(allowanceRef, values)
    else transaction.create(allowanceRef, { ...newAllowance(target, now), ...values })
  })
  return { allowanceDays }
})

// Adds or removes days with a note (carry-over, extra days granted), recording who made the change and when.
export const addLeaveAdjustment = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const target = getAllowanceTarget(data)
  const days = data.days
  if (!isHalfDayAmount(days, -MAX_LEAVE_DAYS, MAX_LEAVE_DAYS) || days === 0) {
    throw appError('invalid-argument', 'adjustmentInvalid')
  }
  const note = getRequiredText(data, 'note', 200)

  await db.runTransaction(async (transaction) => {
    const { allowanceRef, existing } = await prepareAllowanceEdit(transaction, user.uid, target)
    const adjustments = Array.isArray(existing?.adjustments) ? existing.adjustments : []
    if (adjustments.length >= MAX_ADJUSTMENTS) {
      throw appError('resource-exhausted', 'adjustmentsLimit', { max: MAX_ADJUSTMENTS })
    }
    // Server timestamps cannot go inside arrays, so the adjustment records the commit time instead.
    const adjustment = { days, note, by: user.uid, at: Timestamp.now() }
    const now = FieldValue.serverTimestamp()
    const values = { adjustments: [...adjustments, adjustment], updatedBy: user.uid, updatedAt: now }
    if (existing) transaction.update(allowanceRef, values)
    else transaction.create(allowanceRef, { ...newAllowance(target, now), ...values })
  })
  return { days }
})

// Requests leave for the caller. Days, overlap, and over-allowance are worked out here. Types that need no
// approval, and members nobody else may approve, are approved on submit and marked as auto-approved.
export const submitLeaveRequest = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const typeId = getDocumentId(data, 'typeId')
  const startDate = getCalendarDay(data.startDate, 'start date').day
  const endDate = getCalendarDay(data.endDate, 'end date').day
  if (endDate < startDate) throw appError('invalid-argument', 'endDateBeforeStart')
  if (startDate.slice(0, 4) !== endDate.slice(0, 4)) {
    throw appError('invalid-argument', 'leaveCrossesYear')
  }
  const startHalf = getBoolean(data, 'startHalf')
  const endHalf = getBoolean(data, 'endHalf')
  const note = getOptionalText(data, 'note', 500)
  const year = Number(startDate.slice(0, 4))
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const requestRef = workspaceRef.collection('leaveRequests').doc()

  try {
    const status = await db.runTransaction(async (transaction) => {
      const caller = await readActiveMember(transaction, workspaceRef, user.uid)
      if (!caller) throw appError('permission-denied', 'notWorkspaceMember')
      const type = await readLeaveType(transaction, workspaceRef, typeId)
      if (!type || type.archived) throw appError('failed-precondition', 'activeLeaveTypeRequired')
      if (type.unit === 'day' && (startHalf || endHalf)) {
        throw appError('invalid-argument', 'leaveFullDaysOnly')
      }
      const days = countLeaveDays({ startDate, endDate, startHalf, endHalf })
      if (days === null || days === 0) {
        throw appError('invalid-argument', 'leaveNoWorkingDays')
      }

      const lockRef = workspaceRef.collection('leaveLocks').doc(user.uid)
      const [, members, { balance, requests }] = await Promise.all([
        transaction.get(lockRef),
        transaction.get(workspaceRef.collection('members').where('role', 'in', ['owner', 'manager'])),
        readLeaveBalance(transaction, workspaceRef, user.uid, typeId, year, type),
      ])
      const overlaps = requests.some((item) => {
        const other = item.data()
        return (
          (other.status === 'pending' || other.status === 'approved') &&
          rangesOverlap(other as LeaveRange, { startDate, endDate })
        )
      })
      if (overlaps) {
        throw appError('failed-precondition', 'leaveOverlaps')
      }
      const approvers = members.docs.map(
        (item) => ({ uid: item.id, ...(item.data() as MemberData) }) as ApproverCandidate,
      )
      const autoApproved = !type.requiresApproval || !hasEligibleApprover(approvers, user.uid)
      const overDays = overAllowanceDays(balance, days)
      const now = FieldValue.serverTimestamp()
      transaction.set(lockRef, { updatedAt: now })
      transaction.create(requestRef, {
        uid: user.uid,
        userDisplayName: memberName(caller.data, user.email || user.uid),
        typeId,
        year,
        startDate,
        endDate,
        startHalf,
        endHalf,
        days,
        note,
        status: autoApproved ? 'approved' : 'pending',
        overAllowance: overDays > 0,
        overAllowanceDays: overDays,
        autoApproved,
        autoApprovedReason: autoApproved ? (type.requiresApproval ? 'no-approver' : 'type') : null,
        decidedBy: null,
        decidedAt: autoApproved ? now : null,
        decisionNote: '',
        cancelledBy: null,
        cancelledAt: null,
        createdAt: now,
        updatedAt: now,
      })
      return autoApproved ? 'approved' : 'pending'
    })
    return { requestId: requestRef.id, status }
  } catch (error) {
    rethrowAborted(error)
  }
})

// Approves or rejects a pending request. Approval re-checks the balance, since it may have changed since submit.
export const decideLeaveRequest = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const requestId = getDocumentId(data, 'requestId')
  const decision = data.decision
  if (decision !== 'approve' && decision !== 'reject') {
    throw appError('invalid-argument', 'invalidDecision')
  }
  const note = getOptionalText(data, 'note', 500)
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const requestRef = workspaceRef.collection('leaveRequests').doc(requestId)

  try {
    const status = await db.runTransaction(async (transaction) => {
      const caller = await requireLeaveManager(transaction, workspaceRef, user.uid)
      const leave = (await transaction.get(requestRef)).data()
      if (!leave) throw appError('not-found', 'leaveRequestNotFound')
      if (!canDecideLeave(caller, leave.uid)) {
        throw appError('permission-denied', 'ownLeaveDecision')
      }
      if (leave.status !== 'pending') throw appError('failed-precondition', 'leaveAlreadyDecided')
      const now = FieldValue.serverTimestamp()
      const values: Record<string, unknown> = {
        status: decision === 'approve' ? 'approved' : 'rejected',
        decidedBy: user.uid,
        decidedAt: now,
        decisionNote: note,
        updatedAt: now,
      }
      if (decision === 'approve') {
        const lockRef = workspaceRef.collection('leaveLocks').doc(leave.uid)
        // Archived types still resolve, so leave requested before archiving can be decided.
        const type = await readLeaveType(transaction, workspaceRef, leave.typeId)
        if (!type) throw appError('not-found', 'leaveTypeNotFound')
        const [, { balance }] = await Promise.all([
          transaction.get(lockRef),
          readLeaveBalance(transaction, workspaceRef, leave.uid, leave.typeId, leave.year, type, requestId),
        ])
        const overDays = overAllowanceDays(balance, leave.days)
        values.overAllowance = overDays > 0
        values.overAllowanceDays = overDays
        transaction.set(lockRef, { updatedAt: now })
      }
      transaction.update(requestRef, values)
      return values.status as LeaveStatus
    })
    return { requestId, status }
  } catch (error) {
    rethrowAborted(error)
  }
})

// Members cancel their pending requests and approved leave that has not started; approvers cancel approved leave.
export const cancelLeaveRequest = onCall(FUNCTION_OPTIONS, async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const requestId = getDocumentId(data, 'requestId')
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const requestRef = workspaceRef.collection('leaveRequests').doc(requestId)

  try {
    await db.runTransaction(async (transaction) => {
      const caller = await readActiveMember(transaction, workspaceRef, user.uid)
      if (!caller) throw appError('permission-denied', 'notWorkspaceMember')
      const leave = (await transaction.get(requestRef)).data()
      if (!leave) throw appError('not-found', 'leaveRequestNotFound')
      const lockRef = workspaceRef.collection('leaveLocks').doc(leave.uid)
      const [, requester] = await Promise.all([
        transaction.get(lockRef),
        transaction.get(workspaceRef.collection('members').doc(leave.uid)),
      ])
      // "Today" is the requester's, so whether leave has started does not depend on who cancels it.
      const today = zonedDay(Date.now(), resolveTimeZone((requester.data() as MemberData | undefined)?.timezone))
      if (!canCancelLeave(leave as { uid: string; status: LeaveStatus; startDate: string }, caller, today)) {
        if (leave.uid === user.uid && leave.status === 'approved') {
          throw appError('failed-precondition', 'leaveStarted')
        }
        throw appError('failed-precondition', 'leaveNotCancellable')
      }
      const now = FieldValue.serverTimestamp()
      transaction.set(lockRef, { updatedAt: now })
      transaction.update(requestRef, { status: 'cancelled', cancelledBy: user.uid, cancelledAt: now, updatedAt: now })
    })
    return { requestId, status: 'cancelled' }
  } catch (error) {
    rethrowAborted(error)
  }
})

// Stops timers left running past the end of the day they were started on, in the time zone they were started in.
export const autoStopTimers = onSchedule(
  {
    schedule: 'every 15 minutes',
    timeZone: 'UTC',
    region: REGION,
    // One run at a time; each stop re-checks the timer in its own transaction, so a retry is safe.
    maxInstances: 1,
    retryCount: 2,
    timeoutSeconds: 540,
  },
  async () => {
    const result = await autoStopRunningTimers(db, new Date())
    if (result.stopped > 0 || result.skipped > 0) logger.info('Auto-stopped running timers.', result)
  },
)

// The public demo's daily reset. Deploys everywhere but does nothing unless the demo guard allows it.
export const resetDemo = onSchedule(
  {
    schedule: DEMO_RESET_SCHEDULE,
    timeZone: DEMO_RESET_TIME_ZONE,
    region: REGION,
    // One reset at a time; a retry wipes and reseeds again, so it is safe.
    maxInstances: 1,
    retryCount: 2,
    timeoutSeconds: 540,
    memory: '512MiB',
  },
  async () => {
    const guard = getDemoGuardResult()
    if (!guard.allowed) {
      logger.info(`Skipping the demo reset: ${guard.reason}`)
      return
    }
    const result = await resetDemoProject(getAuth(), db, new Date())
    logger.info('Reset the demo project.', result)
  },
)

// The MCP server that connects AI agents to Tickness. Opt-in: unless functions/.env sets ENABLE_MCP=true, none of the
// functions below is exported, so nothing is deployed. The Firebase CLI loads functions/.env before it reads the
// exports, which is why this switch comes from process.env rather than a param.
const MCP_ENABLED = process.env.ENABLE_MCP === 'true'
const MCP_APP_URL = MCP_ENABLED
  ? defineString('APP_URL', {
      description: 'The web app URL, such as https://tickness.example.com. Hosts the MCP consent page.',
    })
  : undefined
if (MCP_ENABLED) {
  defineString('WEB_API_KEY', {
    description: 'The web app API key (VITE_FIREBASE_API_KEY). The MCP server signs in as each connected user with it.',
  })
  defineString('WEB_APP_ID', {
    default: '',
    description: 'The web app ID (VITE_FIREBASE_APP_ID). Set it when App Check is enforced on Firestore.',
  })
}

// Billable rates (the invoicing feature). Opt-in like the MCP server: unless functions/.env sets
// ENABLE_INVOICING=true, neither function is exported, so time entry writes trigger nothing. The web app reads amounts
// from entryRates, which only these functions write.
const INVOICING_ENABLED = process.env.ENABLE_INVOICING === 'true'

// Keeps each completed billable entry's rate snapshot in step with the entry; see functions/src/rates/entryRates.ts.
export const syncTimeEntryRate = INVOICING_ENABLED
  ? onDocumentWritten({ document: 'workspaces/{workspaceId}/timeEntries/{entryId}', region: REGION }, async (event) => {
      const after = event.data?.after.data()
      await syncEntryRate(db, event.params.workspaceId, event.params.entryId, after)
      // Flags an invoiced entry that no longer matches its invoice; see functions/src/invoicing/invoices.ts.
      await refreshInvoicedEntry(
        db,
        db.collection('workspaces').doc(event.params.workspaceId),
        event.params.entryId,
        after ?? null,
      )
    })
  : undefined

function getRecalculationMode(data: CallableData): RecalculationMode {
  const mode = data.mode
  if (mode === 'reapply') return { kind: 'reapply' }
  if (mode === 'rate') {
    const rate = data.hourlyRateMinor
    if (typeof rate !== 'number' || !Number.isInteger(rate) || rate < 0 || rate > MAX_RATE_MINOR) {
      throw appError('invalid-argument', 'invalidHourlyRate')
    }
    return { kind: 'rate', hourlyRateMinor: rate }
  }
  if (mode === 'discount') {
    const percent = data.percent
    if (typeof percent !== 'number' || !Number.isInteger(percent) || percent < 1 || percent > 100) {
      throw appError('invalid-argument', 'invalidDiscount')
    }
    return { kind: 'discount', percent }
  }
  throw appError('invalid-argument', 'invalidRecalculation')
}

// Owners and managers preview (apply: false) or apply a change to the stored amounts of past billable entries.
export const recalculateEntryRates = INVOICING_ENABLED
  ? onCall({ ...FUNCTION_OPTIONS, timeoutSeconds: 120 }, async (request) => {
      const user = getAuthenticatedUser(request)
      const data = getData(request.data)
      const workspaceId = getDocumentId(data, 'workspaceId')
      const timezone = getTimeZone(data)
      const { startDay, endDay } = data
      if (!isCalendarDay(startDay) || !isCalendarDay(endDay) || startDay > endDay) {
        throw appError('invalid-argument', 'invalidDateRange')
      }
      const mode = getRecalculationMode(data)
      const workspaceRef = db.collection('workspaces').doc(workspaceId)
      const caller = (await workspaceRef.collection('members').doc(user.uid).get()).data() as MemberData | undefined
      if (!caller || caller.status === 'removed' || (caller.role !== 'owner' && caller.role !== 'manager')) {
        throw appError('permission-denied', 'recalculateNotAllowed')
      }
      const [startMs, endMs] = zonedRange(startDay, endDay, timezone)
      try {
        return await runEntryRateRecalculation(
          db,
          workspaceRef,
          {
            startMs,
            endMs,
            userId: getOptionalDocumentId(data, 'userId'),
            clientId: getOptionalDocumentId(data, 'clientId'),
            projectId: getOptionalDocumentId(data, 'projectId'),
          },
          mode,
          data.apply === true,
          // A recalculated rate can take an invoiced entry off its invoice line.
          (entryId) => refreshInvoicedEntry(db, workspaceRef, entryId),
        )
      } catch (error) {
        if (error instanceof TooManyEntriesError) {
          throw appError('failed-precondition', 'recalculationTooLarge', { max: MAX_RECALCULATION_ENTRIES })
        }
        throw error
      }
    })
  : undefined

// Invoices in an invoicing tool (the invoicing feature), owner-only, through the connectors in invoicing/connectors.
// Exported only with ENABLE_INVOICING=true, like the rate Functions above. See functions/src/invoicing/invoices.ts.
function invoicingCallable<T>(handler: (request: CallableRequest<unknown>) => Promise<T>) {
  return INVOICING_ENABLED ? onCall({ ...FUNCTION_OPTIONS, timeoutSeconds: 120 }, handler) : undefined
}

async function requireInvoicingOwner(request: CallableRequest<unknown>) {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceRef = db.collection('workspaces').doc(getDocumentId(data, 'workspaceId'))
  const caller = (await workspaceRef.collection('members').doc(user.uid).get()).data() as MemberData | undefined
  if (!caller || caller.status === 'removed' || caller.role !== 'owner') {
    throw appError('permission-denied', 'invoicesOwnerOnly')
  }
  return { user, data, workspaceRef }
}

// `{{connector}}` is the tool's name, also sent in details.connector so the web app can show it in any language.
const INVOICING_ERROR_MESSAGES: Record<InvoicingError['code'], [CallableErrorCode, string]> = {
  notConnected: ['failed-precondition', 'Connect {{connector}} first.'],
  unknownConnector: ['invalid-argument', 'Choose an invoicing service.'],
  otherConnected: ['failed-precondition', 'Disconnect {{connector}} before connecting another invoicing service.'],
  notSupported: ['failed-precondition', '{{connector}} cannot create this document.'],
  busy: ['aborted', 'Another invoice is being created. Try again in a moment.'],
  clientNotFound: ['not-found', 'This client no longer exists.'],
  missingBilling: ['failed-precondition', "Complete the client's billing details first."],
  noCurrency: ['failed-precondition', 'Set a default currency on the Rates page first.'],
  noEntries: ['failed-precondition', 'There are no billable entries with an amount to invoice in this period.'],
  tooManyEntries: [
    'failed-precondition',
    `This period has more than ${MAX_INVOICE_ENTRIES} entries for the client. Choose a shorter period.`,
  ],
  previewChanged: ['failed-precondition', 'The entries changed since the preview. Check the preview again.'],
  invoiceNotFound: ['not-found', 'This invoice no longer exists.'],
  notCorrectable: ['failed-precondition', 'Only issued VAT invoices can be corrected.'],
  noChanges: ['failed-precondition', 'No entries of this invoice changed.'],
  numberTaken: ['already-exists', 'Another invoice already has this number. Choose another one.'],
  exemptionRequired: ['invalid-argument', 'Choose the reason for the VAT exemption.'],
  correctionReasonKindRequired: ['invalid-argument', 'Choose whether the correction fixes a mistake.'],
}

const CONNECTOR_ERROR_MESSAGES: Record<ConnectorError['kind'], [CallableErrorCode, string]> = {
  unauthorized: ['permission-denied', '{{connector}} rejected the credentials.'],
  notFound: ['not-found', '{{connector}} could not find this account or invoice.'],
  validation: ['failed-precondition', '{{connector}} did not accept the invoice.'],
  noSeller: ['failed-precondition', 'Add your company details in {{connector}} first.'],
  unavailable: ['unavailable', '{{connector}} cannot be reached. Try again later.'],
  unexpected: ['internal', '{{connector}} returned an unexpected answer.'],
}

const withConnector = (message: string, connector: string) => message.replaceAll('{{connector}}', connector)

// Expected failures carry details.reason, which the web app translates. The tool's validation messages are passed on
// as they are, since they name the field to fix. Credentials are never logged.
async function invoicingErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof InvoicingError) {
      const [code, message] = INVOICING_ERROR_MESSAGES[error.code]
      const connector = error.connector?.name ?? ''
      throw new HttpsError(code, withConnector(message, connector || 'an invoicing service'), {
        reason: error.code,
        missing: error.missing,
        connector,
      })
    }
    if (error instanceof ConnectorError) {
      const [code, message] = CONNECTOR_ERROR_MESSAGES[error.kind]
      logger.warn('Invoicing request failed', {
        connector: error.connectorName,
        kind: error.kind,
        status: error.status,
      })
      throw new HttpsError(code, withConnector(message, error.connectorName), {
        reason: `connector.${error.kind}`,
        connector: error.connectorName,
        messages: error.messages.slice(0, 20),
      })
    }
    if (error instanceof CredentialsError) throw appError('invalid-argument', error.reason)
    throw error
  }
}

function getInvoiceRequest(data: CallableData): InvoiceRequest {
  const timezone = getTimeZone(data)
  const { startDay, endDay } = data
  if (!isCalendarDay(startDay) || !isCalendarDay(endDay) || startDay > endDay) {
    throw appError('invalid-argument', 'invalidDateRange')
  }
  const grouping = data.grouping
  if (typeof grouping !== 'string' || !(LINE_GROUPINGS as readonly string[]).includes(grouping)) {
    throw appError('invalid-argument', 'invalidInvoiceGrouping')
  }
  const kind = data.kind
  if (typeof kind !== 'string' || !(INVOICE_KINDS as readonly string[]).includes(kind)) {
    throw appError('invalid-argument', 'invalidInvoiceKind')
  }
  const taxRate = data.taxRate
  if (!isInvoiceTaxRate(taxRate)) throw appError('invalid-argument', 'invalidTaxRate')
  const [startMs, endMs] = zonedRange(startDay, endDay, timezone)
  return {
    clientId: getDocumentId(data, 'clientId'),
    startMs,
    endMs,
    startDay,
    endDay,
    issueDay: zonedDay(Date.now(), timezone),
    timezone,
    grouping: grouping as LineGrouping,
    kind: kind as InvoiceKind,
    taxRate,
    names: {
      single: getRequiredText(data, 'singleLineName', MAX_LINE_NAME_LENGTH),
      noProject: getRequiredText(data, 'noProjectName', MAX_LINE_NAME_LENGTH),
    },
  }
}

/**
 * The owner's choices for a new invoice: the number they chose (null lets the invoicing tool number the invoice), the
 * tool's ID of the reason for a VAT exemption, and whether to send the invoice to KSeF at once.
 */
function getInvoiceOptions(data: CallableData): InvoiceOptions {
  const number = typeof data.number === 'string' ? data.number.trim() : data.number
  const noNumber = number === undefined || number === null || number === ''
  if (!noNumber && !isInvoiceNumber(number)) throw appError('invalid-argument', 'invalidField', { field: 'number' })
  const exemptionId = data.exemptionId ?? null
  if (exemptionId !== null && (typeof exemptionId !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(exemptionId))) {
    throw appError('invalid-argument', 'invalidField', { field: 'exemptionId' })
  }
  // The legal basis of an exemption in the owner's words, for a tool that takes it as text. One line, like a number.
  const exemptionText =
    typeof data.exemptionText === 'string' ? data.exemptionText.trim() : (data.exemptionText ?? null)
  if (
    exemptionText !== null &&
    exemptionText !== '' &&
    (typeof exemptionText !== 'string' ||
      exemptionText.length > MAX_EXEMPTION_TEXT_LENGTH ||
      // oxlint-disable-next-line no-control-regex -- rejecting control characters is the point
      /[\u0000-\u001f\u007f]/.test(exemptionText))
  ) {
    throw appError('invalid-argument', 'invalidField', { field: 'exemptionText' })
  }
  const sendToKsef = data.sendToKsef ?? false
  if (typeof sendToKsef !== 'boolean') throw appError('invalid-argument', 'invalidField', { field: 'sendToKsef' })
  return {
    number: noNumber ? null : (number as string),
    exemptionId,
    exemptionText: exemptionText ? (exemptionText as string) : null,
    sendToKsef,
  }
}

function getCorrectionOptions(data: CallableData): CorrectionOptions {
  const reasonKind = data.reasonKind ?? null
  if (reasonKind !== null && !CORRECTION_REASON_KINDS.includes(reasonKind as CorrectionReasonKind)) {
    throw appError('invalid-argument', 'invalidField', { field: 'reasonKind' })
  }
  const sendToKsef = data.sendToKsef ?? false
  if (typeof sendToKsef !== 'boolean') throw appError('invalid-argument', 'invalidField', { field: 'sendToKsef' })
  return { reasonKind: reasonKind as CorrectionReasonKind | null, sendToKsef }
}

function getConnectorId(data: CallableData): string {
  const connectorId = data.connectorId
  if (typeof connectorId !== 'string' || !/^[a-z0-9-]{1,40}$/.test(connectorId)) {
    throw appError('invalid-argument', 'invalidField', { field: 'connectorId' })
  }
  return connectorId
}

function getEntryIds(data: CallableData): string[] {
  const entryIds = data.entryIds
  if (
    !Array.isArray(entryIds) ||
    entryIds.length > MAX_INVOICE_ENTRIES ||
    !entryIds.every((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id))
  ) {
    throw appError('invalid-argument', 'previewInvoiceFirst')
  }
  return entryIds as string[]
}

async function connectHandler(request: CallableRequest<unknown>, connectorId: string | null) {
  const { user, data, workspaceRef } = await requireInvoicingOwner(request)
  const id = connectorId ?? getConnectorId(data)
  // The legacy Fakturownia callable sends the credentials at the top level.
  const credentials = connectorId === null ? getData(data.credentials) : data
  return invoicingErrors(() => runConnectInvoicing(db, workspaceRef, id, credentials, user.uid))
}

async function disconnectHandler(request: CallableRequest<unknown>, connectorId: string | null) {
  const { data, workspaceRef } = await requireInvoicingOwner(request)
  const id = connectorId ?? getConnectorId(data)
  await invoicingErrors(() => runDisconnectInvoicing(db, workspaceRef, id))
  return { disconnected: true }
}

async function previewHandler(request: CallableRequest<unknown>) {
  const { data, workspaceRef } = await requireInvoicingOwner(request)
  const invoiceRequest = getInvoiceRequest(data)
  return invoicingErrors(() => runPreviewInvoice(db, workspaceRef, invoiceRequest))
}

async function createHandler(request: CallableRequest<unknown>) {
  const { user, data, workspaceRef } = await requireInvoicingOwner(request)
  const invoiceRequest = getInvoiceRequest(data)
  const entryIds = getEntryIds(data)
  const options = getInvoiceOptions(data)
  return invoicingErrors(() => runCreateInvoice(db, workspaceRef, invoiceRequest, entryIds, user.uid, options))
}

async function correctHandler(request: CallableRequest<unknown>) {
  const { user, data, workspaceRef } = await requireInvoicingOwner(request)
  const invoiceId = getDocumentId(data, 'invoiceId')
  const reason = getRequiredText(data, 'reason', 500)
  const options = getCorrectionOptions(data)
  const issueDay = zonedDay(Date.now(), getTimeZone(data))
  const correction = await invoicingErrors(() =>
    runCorrectInvoice(db, workspaceRef, invoiceId, reason, issueDay, user.uid, options),
  )
  return { correction }
}

async function refreshHandler(request: CallableRequest<unknown>) {
  const { data, workspaceRef } = await requireInvoicingOwner(request)
  const invoiceId = getDocumentId(data, 'invoiceId')
  return invoicingErrors(() => runRefreshInvoice(workspaceRef, invoiceId))
}

// What Settings lists: every connector, with the credential fields the owner fills in.
export const listInvoicingConnectors = invoicingCallable(async (request) => {
  await requireInvoicingOwner(request)
  return { connectors: CONNECTORS.map(describeConnector) }
})

// The owner connects an account: the credentials are checked with the tool and stored where no web client can read
// them. Only one tool can be connected at a time.
export const connectInvoicing = invoicingCallable((request) => connectHandler(request, null))

// The reasons for a VAT exemption the connected tool offers, for the invoice form's `zw` rate.
export const listInvoicingExemptions = invoicingCallable(async (request) => {
  const { workspaceRef } = await requireInvoicingOwner(request)
  return { exemptions: await invoicingErrors(() => runListExemptions(workspaceRef)) }
})
export const disconnectInvoicing = invoicingCallable((request) => disconnectHandler(request, null))
export const previewInvoice = invoicingCallable(previewHandler)
export const createInvoice = invoicingCallable(createHandler)
export const correctInvoice = invoicingCallable(correctHandler)
export const refreshInvoice = invoicingCallable(refreshHandler)

export const ignoreInvoiceEntryChanges = invoicingCallable(async (request) => {
  const { data, workspaceRef } = await requireInvoicingOwner(request)
  const invoiceId = getDocumentId(data, 'invoiceId')
  const ignoredCount = await invoicingErrors(() => ignoreInvoiceChanges(db, workspaceRef, invoiceId))
  return { ignoredCount }
})

// The callables of the Fakturownia-only web app, kept for browser tabs opened before the update. They run the generic
// flow with Fakturownia. Remove them in a later release.
export const connectFakturownia = invoicingCallable((request) => connectHandler(request, LEGACY_PROVIDER))
export const disconnectFakturownia = invoicingCallable((request) => disconnectHandler(request, LEGACY_PROVIDER))
export const previewFakturowniaInvoice = invoicingCallable(previewHandler)
export const createFakturowniaInvoice = invoicingCallable(createHandler)
export const correctFakturowniaInvoice = invoicingCallable(correctHandler)
export const refreshFakturowniaInvoice = invoicingCallable(refreshHandler)

// Attendance (clocking in and out) is optional. Unless ENABLE_ATTENDANCE is true these exports are undefined and the
// CLI deploys nothing for them, as with the MCP server above. Each workspace's owner then turns it on in Settings.
const ATTENDANCE_ENABLED = process.env.ENABLE_ATTENDANCE === 'true'

function attendanceCallable<T>(handler: (request: CallableRequest<unknown>) => Promise<T>) {
  return ATTENDANCE_ENABLED ? onCall(FUNCTION_OPTIONS, handler) : undefined
}

export const saveAttendanceSettings = attendanceCallable(async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceRef = db.collection('workspaces').doc(getDocumentId(data, 'workspaceId'))
  const enabled = getBoolean(data, 'enabled')
  await db.runTransaction(async (transaction) => {
    const caller = await readActiveMember(transaction, workspaceRef, user.uid)
    if (caller?.role !== 'owner') throw appError('permission-denied', 'attendanceOwnerOnly')
    transaction.update(workspaceRef, { attendanceEnabled: enabled, updatedAt: FieldValue.serverTimestamp() })
  })
  return { enabled }
})

function getClockDirection(data: CallableData): 'in' | 'out' {
  const { direction } = data
  if (direction !== 'in' && direction !== 'out') {
    throw appError('invalid-argument', 'invalidField', { field: 'direction' })
  }
  return direction
}

/**
 * Clocks the caller in or out. The time is the server's; the client says only which of the two it wants, and how: a
 * `source`, or the `kioskCode` scanned from a tablet, which is checked.
 */
export const clockAttendance = attendanceCallable(async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const { source } = data
  const direction = getClockDirection(data)
  const kioskCode = data.kioskCode == null ? null : getRequiredText(data, 'kioskCode', 200)
  if (kioskCode === null && !(BROWSER_CLOCK_SOURCES as readonly unknown[]).includes(source)) {
    throw appError('invalid-argument', 'invalidField', { field: 'source' })
  }
  const timeZone = getTimeZone(data)
  try {
    if (kioskCode !== null) {
      return await clockWithKioskQr(
        db,
        { workspaceId, uid: user.uid, code: kioskCode, direction, timeZone },
        new Date(),
      )
    }
    return await runClockAttendance(
      db,
      { workspaceId, uid: user.uid, direction, source: source as BrowserClockSource, timeZone },
      new Date(),
    )
  } catch (error) {
    if (isAbortedError(error)) throw appError('aborted', 'attendanceChangedConcurrently')
    throw error
  }
})

/** A shift's times from a request. The end is null for a running shift or a missing clock-out. */
function getShiftTimes(data: CallableData, startField: string, endField: string) {
  return {
    startMs: getInstant(data, startField).toMillis(),
    endMs: data[endField] === null ? null : getInstant(data, endField).toMillis(),
  }
}

/** Owners and managers: changes a shift's times, and records who changed what and why. */
export const correctAttendance = attendanceCallable(async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const input = {
    workspaceId: getDocumentId(data, 'workspaceId'),
    shiftId: getDocumentId(data, 'shiftId'),
    uid: user.uid,
    from: getShiftTimes(data, 'fromStartAt', 'fromEndAt'),
    to: getShiftTimes(data, 'startAt', 'endAt'),
    reason: getRequiredText(data, 'reason', MAX_REASON_LENGTH),
  }
  try {
    await runCorrectAttendance(db, input, new Date())
  } catch (error) {
    // The transaction's own contention, and not the errors it reports, which already say what went wrong.
    if (isAbortedError(error) && !(error instanceof HttpsError)) throw appError('aborted', 'attendanceShiftChanged')
    throw error
  }
})

/** Gives a member a new kiosk PIN and returns it once: owners and managers for anyone, members for themselves. */
export const setAttendancePin = attendanceCallable(async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const pin = await setPin(db, {
    workspaceId: getDocumentId(data, 'workspaceId'),
    uid: user.uid,
    memberUid: getDocumentId(data, 'memberUid'),
  })
  return { pin }
})

export const createKiosk = attendanceCallable(async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const workspaceId = getDocumentId(data, 'workspaceId')
  const name = getRequiredText(data, 'name', MAX_KIOSK_NAME_LENGTH)
  return runCreateKiosk(db, { workspaceId, uid: user.uid, name }, new Date())
})

export const removeKiosk = attendanceCallable(async (request) => {
  const user = getAuthenticatedUser(request)
  const data = getData(request.data)
  const kioskId = getDocumentId(data, 'kioskId')
  await runRemoveKiosk(db, { workspaceId: getDocumentId(data, 'workspaceId'), uid: user.uid, kioskId })
  return { kioskId }
})

// The kiosk's own callables. A tablet is signed in as nobody: the pairing code, and then its key, stand in for a user.
export const pairKiosk = attendanceCallable(async (request) =>
  runPairKiosk(db, getRequiredText(getData(request.data), 'code', 20), new Date()),
)

export const syncKiosk = attendanceCallable(async (request) =>
  runSyncKiosk(db, getRequiredText(getData(request.data), 'token', 400), new Date()),
)

function getKioskCredentials(data: CallableData): { token: string; pin: string } {
  const token = getRequiredText(data, 'token', 400)
  const pin = getRequiredText(data, 'pin', PIN_LENGTH)
  if (pin.length !== PIN_LENGTH || !/^\d+$/.test(pin)) {
    throw appError('invalid-argument', 'invalidField', { field: 'pin' })
  }
  return { token, pin }
}

export const identifyOnKiosk = attendanceCallable(async (request) =>
  runIdentifyOnKiosk(db, getKioskCredentials(getData(request.data)), new Date()),
)

export const clockOnKiosk = attendanceCallable(async (request) => {
  const data = getData(request.data)
  const input = {
    ...getKioskCredentials(data),
    direction: getClockDirection(data),
    timeZone: getTimeZone(data),
  }
  try {
    return await runClockOnKiosk(db, input, new Date())
  } catch (error) {
    if (isAbortedError(error)) throw appError('aborted', 'attendanceChangedConcurrently')
    throw error
  }
})

function mcpCallable<T>(handler: (request: CallableRequest<unknown>) => Promise<T>) {
  return MCP_ENABLED ? onCall(FUNCTION_OPTIONS, handler) : undefined
}

// Called by the consent page in the web app, signed in as the user who is connecting an AI app.
export const getMcpAuthorizationRequest = mcpCallable(async (request) => {
  getAuthenticatedUser(request)
  return describeAuthorizationRequest(db, getRequestId(getData(request.data)))
})

export const approveMcpAuthorization = mcpCallable(async (request) => {
  const user = getAuthenticatedUser(request)
  return approveAuthorizationRequest(db, user.uid, getRequestId(getData(request.data)))
})

export const denyMcpAuthorization = mcpCallable(async (request) => {
  getAuthenticatedUser(request)
  return denyAuthorizationRequest(db, getRequestId(getData(request.data)))
})

// The Connected apps list in Settings.
export const listMcpConnections = mcpCallable(async (request) => {
  const user = getAuthenticatedUser(request)
  return { connections: await listConnections(db, user.uid) }
})

export const revokeMcpConnection = mcpCallable(async (request) => {
  const user = getAuthenticatedUser(request)
  await revokeConnection(db, user.uid, getGrantId(getData(request.data)))
  return { revoked: true }
})

// Deleting an account removes its connections, so an AI app cannot act for it any more. The MCP server also refuses a
// grant whose user is deleted or disabled; this cleans up the grants, and covers deletion from the console as well as
// in the app. Auth deletion events only exist as 1st-gen triggers.
export const revokeMcpConnectionsOfDeletedUser = MCP_ENABLED
  ? regionV1(REGION)
      .auth.user()
      .onDelete(async (user) => {
        const revoked = await revokeAllConnections(db, user.uid)
        if (revoked > 0) logger.info('Revoked the MCP connections of a deleted account.', { uid: user.uid, revoked })
      })
  : undefined

// The MCP endpoint and its OAuth authorization server. AI clients call it directly, so it cannot require App Check;
// every MCP call carries an OAuth access token and acts as its user under firestore.rules.
export const mcp = MCP_ENABLED
  ? onRequest({ region: REGION, maxInstances: 5, timeoutSeconds: 60, memory: '512MiB' }, async (req, res) => {
      // Loaded on first use, so the MCP SDK does not slow down the cold start of the other functions.
      const { handleMcpRequest } = await import('./mcp/server.js')
      handleMcpRequest(req, res, {
        projectId: projectIdFromEnv(),
        region: REGION.value(),
        appUrl: MCP_APP_URL?.value() ?? '',
        isEmulator: process.env.FUNCTIONS_EMULATOR === 'true',
      })
    })
  : undefined

function matchesTokenHash(token: string, expectedHash: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(expectedHash)) return false
  const actualHash = createHash('sha256').update(token).digest()
  const expectedDigest = Buffer.from(expectedHash, 'hex')
  return actualHash.length === expectedDigest.length && timingSafeEqual(actualHash, expectedDigest)
}
