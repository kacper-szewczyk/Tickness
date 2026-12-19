// Automates docs/firestore-rules-test-matrix.md. Each `matrix` call is one row of that table.
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import {
  collection,
  collectionGroup,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'
import {
  budgetFixture,
  budgetId,
  CLIENT_ID,
  createTestEnvironment,
  INVITATION_ID,
  INVITEE,
  leaveAllowanceId,
  leaveRequestFixture,
  leaveRequestId,
  MANAGER,
  MANAGER_ENTRY_ID,
  MEMBER,
  MEMBER_ENTRY_ID,
  NON_MEMBER,
  OTHER_MEMBER,
  OTHER_MEMBER_ENTRY_ID,
  OTHER_WORKSPACE_ID,
  OWNER,
  OWNER_ENTRY_ID,
  PAST,
  PROJECT_ID_IN_WORKSPACE,
  REMOVED_MEMBER,
  seedWorkspace,
  TASK_ID,
  WORKSPACE_ID,
  shiftChangeFixture,
  shiftFixture,
  shiftId,
} from './setup'

type Role = 'unauthenticated' | 'non-member' | 'member' | 'manager' | 'owner'
type Outcome = 'allow' | 'deny'
type Actor = { role: Role; uid: string; email: string; db: Firestore }

const ROLES: Role[] = ['unauthenticated', 'non-member', 'member', 'manager', 'owner']
const USERS = {
  unauthenticated: { uid: 'anonymous', email: '' },
  'non-member': NON_MEMBER,
  member: MEMBER,
  manager: MANAGER,
  owner: OWNER,
}
const WS = `workspaces/${WORKSPACE_ID}`

let env: RulesTestEnvironment

beforeAll(async () => {
  env = await createTestEnvironment()
})

beforeEach(async () => {
  await env.clearFirestore()
  await seedWorkspace(env)
})

afterAll(async () => {
  await env?.cleanup()
})

function firestoreFor(user: { uid: string; email: string } | null, emailVerified = true): Firestore {
  const context = user
    ? env.authenticatedContext(user.uid, { email: user.email, email_verified: emailVerified })
    : env.unauthenticatedContext()
  return context.firestore() as unknown as Firestore
}

function actor(role: Role): Actor {
  const user = USERS[role]
  return { role, ...user, db: firestoreFor(role === 'unauthenticated' ? null : user) }
}

/** Another workspace user whose data the actor must not reach unless they own the workspace. */
function otherUserOf(subject: Actor) {
  return subject.role === 'owner' ? MEMBER : OWNER
}

function ownEntryId(subject: Actor): string {
  if (subject.role === 'owner') return OWNER_ENTRY_ID
  return subject.role === 'manager' ? MANAGER_ENTRY_ID : MEMBER_ENTRY_ID
}

function otherMembersEntryId(subject: Actor): string {
  return subject.role === 'owner' ? MEMBER_ENTRY_ID : OTHER_MEMBER_ENTRY_ID
}

function matrix(title: string, outcomes: Record<Role, Outcome>, operation: (subject: Actor) => Promise<unknown>) {
  describe(title, () => {
    it.each(ROLES)('%s', async (role) => {
      const result = operation(actor(role))
      await (outcomes[role] === 'allow' ? assertSucceeds(result) : assertFails(result))
    })
  })
}

const DENY_ALL: Record<Role, Outcome> = {
  unauthenticated: 'deny',
  'non-member': 'deny',
  member: 'deny',
  manager: 'deny',
  owner: 'deny',
}
const SIGNED_IN: Record<Role, Outcome> = {
  unauthenticated: 'deny',
  'non-member': 'allow',
  member: 'allow',
  manager: 'allow',
  owner: 'allow',
}
const MEMBERS: Record<Role, Outcome> = {
  unauthenticated: 'deny',
  'non-member': 'deny',
  member: 'allow',
  manager: 'allow',
  owner: 'allow',
}
const OWNER_ONLY: Record<Role, Outcome> = {
  unauthenticated: 'deny',
  'non-member': 'deny',
  member: 'deny',
  manager: 'deny',
  owner: 'allow',
}

const ENTRY_READERS: Record<Role, Outcome> = {
  unauthenticated: 'deny',
  'non-member': 'deny',
  member: 'deny',
  manager: 'allow',
  owner: 'allow',
}

// Owners and managers manage clients, projects, and tasks, and read private persons' billing details.
const CATALOG_MANAGERS = ENTRY_READERS

function newEntry(userId: string, overrides: Record<string, unknown> = {}) {
  return {
    userId,
    userDisplayName: userId,
    description: 'New entry',
    clientId: CLIENT_ID,
    projectId: PROJECT_ID_IN_WORKSPACE,
    taskId: TASK_ID,
    clientName: 'Acme',
    projectName: 'Website',
    taskName: 'Build',
    billable: false,
    startAt: Timestamp.fromDate(new Date('2026-01-06T08:00:00Z')),
    endAt: Timestamp.fromDate(new Date('2026-01-06T09:00:00Z')),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  }
}

function startTimer(db: Firestore, uid: string, entryId: string, overrides: Record<string, unknown> = {}) {
  const batch = writeBatch(db)
  batch.set(
    doc(db, WS, 'timeEntries', entryId),
    newEntry(uid, { startAt: serverTimestamp(), endAt: null, ...overrides }),
  )
  batch.set(doc(db, WS, 'activeTimers', uid), { entryId, startAt: serverTimestamp() })
  return batch.commit()
}

function stopTimer(db: Firestore, uid: string, entryId: string) {
  const batch = writeBatch(db)
  batch.update(doc(db, WS, 'timeEntries', entryId), { endAt: serverTimestamp(), updatedAt: serverTimestamp() })
  batch.delete(doc(db, WS, 'activeTimers', uid))
  return batch.commit()
}

/** Seeds a running timer for the user, as if they had started it earlier. */
async function seedRunningTimer(uid: string, entryId: string) {
  const startAt = Timestamp.fromMillis(Date.now() - 60 * 60 * 1000)
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore() as unknown as Firestore
    await setDoc(
      doc(db, WS, 'timeEntries', entryId),
      newEntry(uid, { startAt, endAt: null, createdAt: startAt, updatedAt: startAt }),
    )
    await setDoc(doc(db, WS, 'activeTimers', uid), { entryId, startAt })
  })
}

function newProject(overrides: Record<string, unknown> = {}) {
  return {
    name: 'New project',
    clientId: CLIENT_ID,
    description: '',
    color: '#1565c0',
    estimateMinutes: 120,
    archived: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  }
}

function newTask(overrides: Record<string, unknown> = {}) {
  return {
    name: 'New task',
    projectId: PROJECT_ID_IN_WORKSPACE,
    estimateMinutes: 30,
    billable: true,
    archived: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  }
}

function calendarPreferences(overrides: Record<string, unknown> = {}) {
  return {
    connected: true,
    calendarIds: ['primary'],
    dismissedEventIds: ['event_1'],
    seriesWork: { series_1: { projectId: PROJECT_ID_IN_WORKSPACE, taskId: null } },
    keywordRules: [{ keyword: 'standup', projectId: PROJECT_ID_IN_WORKSPACE, taskId: null }],
    updatedAt: serverTimestamp(),
    ...overrides,
  }
}

/** Seeds a member's calendar preferences, as if they had saved them earlier. */
async function seedCalendarPreferences(uid: string) {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore() as unknown as Firestore
    await setDoc(doc(db, WS, 'calendarPreferences', uid), calendarPreferences({ updatedAt: PAST }))
  })
}

function newClient(overrides: Record<string, unknown> = {}) {
  return {
    name: 'New client',
    archived: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  }
}

function companyBilling(overrides: Record<string, unknown> = {}) {
  return {
    buyerType: 'company',
    legalName: 'Acme Sp. z o.o.',
    taxIdKind: 'nip',
    taxId: '5260250274',
    street: 'Prosta 1',
    postcode: '00-001',
    city: 'Warszawa',
    country: 'PL',
    email: 'faktury@acme.example',
    currency: '',
    ...overrides,
  }
}

const PERSON_BILLING = { buyerType: 'person', country: 'DE', currency: 'EUR' }

function personDetails(overrides: Record<string, unknown> = {}) {
  return {
    firstName: 'Anna',
    lastName: 'Schmidt',
    street: 'Hauptstraße 5',
    postcode: '10115',
    city: 'Berlin',
    email: 'anna@example.com',
    updatedAt: serverTimestamp(),
    ...overrides,
  }
}

/** Makes the seeded client a private person with stored details, as the app's batch would. */
async function seedPersonClient() {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore() as unknown as Firestore
    await updateDoc(doc(db, WS, 'clients', CLIENT_ID), { billing: PERSON_BILLING })
    await setDoc(doc(db, WS, 'clientPersonBilling', CLIENT_ID), personDetails({ updatedAt: PAST }))
  })
}

function workspaceRate(uid: string, overrides: Record<string, unknown> = {}) {
  return {
    level: 'workspace',
    currency: 'PLN',
    hourlyRateMinor: 10000,
    updatedBy: uid,
    updatedAt: serverTimestamp(),
    ...overrides,
  }
}

function rate(uid: string, target: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return { ...target, hourlyRateMinor: 15000, updatedBy: uid, updatedAt: serverTimestamp(), ...overrides }
}

function entryRate() {
  return {
    userId: MEMBER.uid,
    clientId: CLIENT_ID,
    projectId: null,
    startAt: PAST,
    durationSeconds: 3600,
    hourlyRateMinor: 15000,
    currency: 'PLN',
    amountMinor: 15000,
    source: 'client',
    discountPercent: null,
    updatedAt: PAST,
  }
}

async function seedRates() {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore() as unknown as Firestore
    await setDoc(doc(db, WS, 'rates', 'workspace'), { ...workspaceRate(OWNER.uid), updatedAt: PAST })
    await setDoc(doc(db, WS, 'rates', `client_${CLIENT_ID}`), {
      ...rate(OWNER.uid, { level: 'client', clientId: CLIENT_ID }),
      updatedAt: PAST,
    })
    await setDoc(doc(db, WS, 'entryRates', MEMBER_ENTRY_ID), entryRate())
  })
}

async function seedInvoicing() {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore() as unknown as Firestore
    await setDoc(doc(db, WS, 'integrationSecrets', 'fakturownia'), { subdomain: 'acme', apiToken: 'secret-token' })
    // A Fakturownia connection stored before invoicing connectors, and one in the connector shape.
    await setDoc(doc(db, WS, 'integrations', 'fakturownia'), { subdomain: 'acme', tokenLast4: 'oken' })
    await setDoc(doc(db, WS, 'integrationSecrets', 'other'), { apiKey: 'secret-key' })
    await setDoc(doc(db, WS, 'integrations', 'other'), { provider: 'other', accountLabel: 'Other', last4: '-key' })
    await setDoc(doc(db, WS, 'invoices', 'invoice-1'), { kind: 'vat', status: 'issued', number: 'FV 1/2026' })
    await setDoc(doc(db, WS, 'invoicedEntries', MEMBER_ENTRY_ID), {
      invoiceId: 'invoice-1',
      status: 'changed',
      startAt: PAST,
    })
  })
}

describe('Firestore rules matrix', () => {
  matrix('read own users/{uid} profile', SIGNED_IN, ({ db, uid }) => getDoc(doc(db, 'users', uid)))

  matrix('update own users/{uid} profile, including palette and language', SIGNED_IN, ({ db, uid }) =>
    updateDoc(doc(db, 'users', uid), {
      displayName: 'Renamed',
      palette: 'ocean',
      language: 'pl',
      updatedAt: serverTimestamp(),
    }),
  )

  matrix("read another user's profile", DENY_ALL, (subject) =>
    getDoc(doc(subject.db, 'users', otherUserOf(subject).uid)),
  )

  matrix("update another user's profile", DENY_ALL, (subject) =>
    updateDoc(doc(subject.db, 'users', otherUserOf(subject).uid), {
      displayName: 'Hijacked',
      updatedAt: serverTimestamp(),
    }),
  )

  matrix('set palette outside the predefined list', DENY_ALL, ({ db, uid }) =>
    updateDoc(doc(db, 'users', uid), { palette: 'neon', updatedAt: serverTimestamp() }),
  )

  matrix('set language outside the supported list', DENY_ALL, ({ db, uid }) =>
    updateDoc(doc(db, 'users', uid), { language: 'de', updatedAt: serverTimestamp() }),
  )

  matrix('read workspace document', MEMBERS, ({ db }) => getDoc(doc(db, WS)))

  matrix('read workspace clients, projects, and tasks', MEMBERS, async ({ db }) => {
    await getDoc(doc(db, WS, 'clients', CLIENT_ID))
    await getDoc(doc(db, WS, 'projects', PROJECT_ID_IN_WORKSPACE))
    await getDoc(doc(db, WS, 'tasks', TASK_ID))
    await getDocs(collection(db, WS, 'clients'))
    await getDocs(collection(db, WS, 'projects'))
    await getDocs(collection(db, WS, 'tasks'))
  })

  matrix('read own time entries (direct get and query on userId == auth.uid)', MEMBERS, async (subject) => {
    await getDoc(doc(subject.db, WS, 'timeEntries', ownEntryId(subject)))
    await getDocs(query(collection(subject.db, WS, 'timeEntries'), where('userId', '==', subject.uid)))
  })

  matrix("read another member's time entry (direct get)", ENTRY_READERS, (subject) =>
    getDoc(doc(subject.db, WS, 'timeEntries', otherMembersEntryId(subject))),
  )

  matrix("query another member's time entries", ENTRY_READERS, (subject) =>
    getDocs(query(collection(subject.db, WS, 'timeEntries'), where('userId', '==', otherUserOf(subject).uid))),
  )

  matrix('query all time entries without a user constraint', ENTRY_READERS, ({ db }) =>
    getDocs(collection(db, WS, 'timeEntries')),
  )

  matrix('read own budgets (direct get and query on userId == auth.uid)', MEMBERS, async ({ db, uid }) => {
    await getDoc(doc(db, WS, 'budgets', budgetId(uid)))
    return getDocs(query(collection(db, WS, 'budgets'), where('userId', '==', uid)))
  })

  matrix("read another member's budget (direct get)", ENTRY_READERS, (subject) =>
    getDoc(doc(subject.db, WS, 'budgets', budgetId(subject.role === 'owner' ? MEMBER.uid : OTHER_MEMBER.uid))),
  )

  matrix('query all budgets without a user constraint', ENTRY_READERS, ({ db }) =>
    getDocs(collection(db, WS, 'budgets')),
  )

  matrix('create a budget from a web client', DENY_ALL, ({ db, uid }) =>
    setDoc(doc(db, WS, 'budgets', 'budget-new'), { ...budgetFixture(uid), createdAt: serverTimestamp() }),
  )

  matrix('update a budget from a web client', DENY_ALL, ({ db }) =>
    updateDoc(doc(db, WS, 'budgets', budgetId(MEMBER.uid)), { endDay: '2026-04-30', updatedAt: serverTimestamp() }),
  )

  matrix('delete a budget from a web client', DENY_ALL, ({ db }) =>
    deleteDoc(doc(db, WS, 'budgets', budgetId(MEMBER.uid))),
  )

  matrix('read leave types', MEMBERS, ({ db }) => getDocs(collection(db, WS, 'leaveTypes')))

  matrix('write a leave type from a web client', DENY_ALL, ({ db }) =>
    updateDoc(doc(db, WS, 'leaveTypes', 'holiday'), { requiresApproval: false, updatedAt: serverTimestamp() }),
  )

  matrix(
    'read own leave requests and allowances (direct get and query on uid == auth.uid)',
    MEMBERS,
    async ({ db, uid }) => {
      await getDoc(doc(db, WS, 'leaveRequests', leaveRequestId(uid)))
      await getDoc(doc(db, WS, 'leaveAllowances', leaveAllowanceId(uid)))
      await getDocs(query(collection(db, WS, 'leaveAllowances'), where('uid', '==', uid)))
      return getDocs(query(collection(db, WS, 'leaveRequests'), where('uid', '==', uid)))
    },
  )

  matrix("read another member's leave request or allowance (direct get)", ENTRY_READERS, async (subject) => {
    const other = subject.role === 'owner' ? MEMBER.uid : OTHER_MEMBER.uid
    await getDoc(doc(subject.db, WS, 'leaveAllowances', leaveAllowanceId(other)))
    return getDoc(doc(subject.db, WS, 'leaveRequests', leaveRequestId(other)))
  })

  matrix('query leave requests and allowances without a user constraint', ENTRY_READERS, async ({ db }) => {
    await getDocs(query(collection(db, WS, 'leaveAllowances'), where('year', '==', 2026)))
    return getDocs(query(collection(db, WS, 'leaveRequests'), where('status', '==', 'pending')))
  })

  matrix('approve own leave request from a web client', DENY_ALL, ({ db, uid }) =>
    updateDoc(doc(db, WS, 'leaveRequests', leaveRequestId(uid)), {
      status: 'approved',
      updatedAt: serverTimestamp(),
    }),
  )

  matrix('create a leave request from a web client', DENY_ALL, ({ db, uid }) =>
    setDoc(doc(db, WS, 'leaveRequests', 'leave-new'), { ...leaveRequestFixture(uid), createdAt: serverTimestamp() }),
  )

  matrix('write a leave allowance from a web client', DENY_ALL, ({ db, uid }) =>
    updateDoc(doc(db, WS, 'leaveAllowances', leaveAllowanceId(uid)), {
      allowanceDays: 100,
      updatedAt: serverTimestamp(),
    }),
  )

  matrix('delete a leave request from a web client', DENY_ALL, ({ db, uid }) =>
    deleteDoc(doc(db, WS, 'leaveRequests', leaveRequestId(uid))),
  )

  matrix(
    'read own attendance and running shift (direct get and query on uid == auth.uid)',
    MEMBERS,
    async (subject) => {
      const { db, uid } = subject
      await getDoc(doc(db, WS, 'attendance', shiftId(uid)))
      await getDoc(doc(db, WS, 'attendanceState', uid))
      return getDocs(query(collection(db, WS, 'attendance'), where('uid', '==', uid), orderBy('startAt', 'desc')))
    },
  )

  matrix("read another member's attendance (direct get)", ENTRY_READERS, (subject) => {
    const other = subject.role === 'owner' ? MEMBER.uid : OTHER_MEMBER.uid
    return getDoc(doc(subject.db, WS, 'attendance', shiftId(other)))
  })

  matrix('query attendance without a user constraint', ENTRY_READERS, ({ db }) =>
    getDocs(query(collection(db, WS, 'attendance'), orderBy('startAt', 'desc'))),
  )

  matrix("read another member's running shift", DENY_ALL, (subject) =>
    getDoc(doc(subject.db, WS, 'attendanceState', otherUserOf(subject).uid)),
  )

  matrix('list running shifts', DENY_ALL, ({ db }) => getDocs(collection(db, WS, 'attendanceState')))

  matrix('create attendance from a web client', DENY_ALL, ({ db, uid }) =>
    setDoc(doc(db, WS, 'attendance', 'shift-new'), shiftFixture(uid)),
  )

  matrix('change the times of own attendance from a web client', DENY_ALL, ({ db, uid }) =>
    updateDoc(doc(db, WS, 'attendance', shiftId(uid)), { endAt: serverTimestamp() }),
  )

  matrix('delete own attendance from a web client', DENY_ALL, ({ db, uid }) =>
    deleteDoc(doc(db, WS, 'attendance', shiftId(uid))),
  )

  matrix('read the corrections of own attendance (query)', MEMBERS, ({ db, uid }) =>
    getDocs(query(collection(db, WS, 'attendance', shiftId(uid), 'changes'), orderBy('createdAt', 'desc'))),
  )

  matrix("read the corrections of another member's attendance (query)", ENTRY_READERS, (subject) => {
    const other = subject.role === 'owner' ? MEMBER.uid : OTHER_MEMBER.uid
    return getDocs(query(collection(subject.db, WS, 'attendance', shiftId(other), 'changes')))
  })

  matrix('create an attendance correction from a web client', DENY_ALL, ({ db, uid }) =>
    setDoc(doc(db, WS, 'attendance', shiftId(uid), 'changes', 'change-new'), shiftChangeFixture()),
  )

  matrix('change an attendance correction from a web client', DENY_ALL, ({ db, uid }) =>
    updateDoc(doc(db, WS, 'attendance', shiftId(uid), 'changes', 'change-1'), { reason: 'Other' }),
  )

  matrix('delete an attendance correction from a web client', DENY_ALL, ({ db, uid }) =>
    deleteDoc(doc(db, WS, 'attendance', shiftId(uid), 'changes', 'change-1')),
  )

  matrix('write own running shift from a web client', DENY_ALL, ({ db, uid }) =>
    setDoc(doc(db, WS, 'attendanceState', uid), { shiftId: 'shift-new' }),
  )

  matrix('read whether they have a kiosk PIN', MEMBERS, ({ db, uid }) => getDoc(doc(db, WS, 'attendancePins', uid)))

  matrix('read whether another member has a kiosk PIN', ENTRY_READERS, (subject) =>
    getDoc(doc(subject.db, WS, 'attendancePins', otherUserOf(subject).uid)),
  )

  matrix('list who has a kiosk PIN', ENTRY_READERS, ({ db }) => getDocs(collection(db, WS, 'attendancePins')))

  matrix('change a kiosk PIN record from a web client', DENY_ALL, ({ db, uid }) =>
    setDoc(doc(db, WS, 'attendancePins', uid), { uid }),
  )

  matrix('list kiosks', ENTRY_READERS, ({ db }) => getDocs(collection(db, WS, 'kiosks')))

  matrix('add a kiosk from a web client', DENY_ALL, ({ db }) =>
    setDoc(doc(db, WS, 'kiosks', 'kiosk-new'), { name: 'Other' }),
  )

  matrix('delete a kiosk from a web client', DENY_ALL, ({ db }) => deleteDoc(doc(db, WS, 'kiosks', 'kiosk-1')))

  matrix('read the hash of own PIN', DENY_ALL, ({ db, uid }) =>
    getDoc(doc(db, WS, 'attendanceSecrets', `member-${uid}`)),
  )

  matrix('list the hashes of PINs and kiosk keys', DENY_ALL, ({ db }) =>
    getDocs(collection(db, WS, 'attendanceSecrets')),
  )

  matrix('replace the hash of a kiosk key', DENY_ALL, ({ db }) =>
    setDoc(doc(db, WS, 'attendanceSecrets', 'kiosk-kiosk-1'), { tokenHash: '1'.repeat(64) }),
  )

  matrix('read a kiosk pairing code', DENY_ALL, ({ db }) => getDoc(doc(db, 'kioskPairings', 'code-1')))

  matrix('create a kiosk pairing code', DENY_ALL, ({ db }) =>
    setDoc(doc(db, 'kioskPairings', 'code-new'), { workspaceId: WORKSPACE_ID, kioskId: 'kiosk-1' }),
  )

  matrix('turn attendance on or off from a web client', DENY_ALL, ({ db }) =>
    updateDoc(doc(db, WS), { attendanceEnabled: true, updatedAt: serverTimestamp() }),
  )

  matrix('query own memberships (members group, uid == auth.uid)', SIGNED_IN, ({ db, uid }) =>
    getDocs(query(collectionGroup(db, 'members'), where('uid', '==', uid))),
  )

  matrix("query another user's memberships across workspaces", DENY_ALL, (subject) =>
    getDocs(query(collectionGroup(subject.db, 'members'), where('uid', '==', otherUserOf(subject).uid))),
  )

  matrix("read another member's membership in a known workspace", MEMBERS, (subject) =>
    getDoc(doc(subject.db, WS, 'members', otherUserOf(subject).uid)),
  )

  matrix('create a membership from a web client', DENY_ALL, ({ db, uid, email }) =>
    setDoc(doc(db, WS, 'members', uid === OWNER.uid ? 'new-member' : uid), {
      uid,
      email,
      displayName: uid,
      role: 'member',
      status: 'active',
      joinedAt: serverTimestamp(),
    }),
  )

  matrix('change a membership role from a web client', DENY_ALL, ({ db }) =>
    updateDoc(doc(db, WS, 'members', MEMBER.uid), { role: 'owner' }),
  )

  matrix('promote a member to manager from a web client', DENY_ALL, ({ db }) =>
    updateDoc(doc(db, WS, 'members', OTHER_MEMBER.uid), { role: 'manager' }),
  )

  matrix('change own membership role from a web client', DENY_ALL, ({ db, uid }) =>
    updateDoc(doc(db, WS, 'members', uid), { role: 'owner' }),
  )

  matrix('reactivate a removed membership from a web client', DENY_ALL, ({ db }) =>
    updateDoc(doc(db, WS, 'members', REMOVED_MEMBER.uid), { status: 'active' }),
  )

  matrix('delete a membership from a web client', DENY_ALL, ({ db }) =>
    deleteDoc(doc(db, WS, 'members', OTHER_MEMBER.uid)),
  )

  matrix('change workspace owner identity from a web client', DENY_ALL, ({ db, uid }) =>
    updateDoc(doc(db, WS), { ownerUid: uid === OWNER.uid ? MEMBER.uid : uid, updatedAt: serverTimestamp() }),
  )

  matrix('create a workspace from a web client', DENY_ALL, ({ db, uid }) =>
    setDoc(doc(db, 'workspaces', 'new-workspace'), {
      name: 'New',
      ownerUid: uid,
      weekStartsOn: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
  )

  matrix('read an invitation not addressed to the caller', OWNER_ONLY, ({ db }) =>
    getDoc(doc(db, WS, 'invitations', INVITATION_ID)),
  )

  matrix('list invitations', OWNER_ONLY, ({ db }) => getDocs(collection(db, WS, 'invitations')))

  matrix('create an invitation from a web client', DENY_ALL, ({ db, uid }) =>
    setDoc(doc(db, WS, 'invitations', 'new-invite'), {
      email: 'someone@example.com',
      role: 'member',
      tokenHash: '1'.repeat(64),
      expiresAt: PAST,
      status: 'pending',
      createdBy: uid,
      createdAt: serverTimestamp(),
    }),
  )

  matrix('update an invitation from a web client', DENY_ALL, ({ db }) =>
    updateDoc(doc(db, WS, 'invitations', INVITATION_ID), { status: 'accepted' }),
  )

  matrix('delete an invitation from a web client', DENY_ALL, ({ db }) =>
    deleteDoc(doc(db, WS, 'invitations', INVITATION_ID)),
  )

  matrix('create a client', CATALOG_MANAGERS, ({ db }) => setDoc(doc(db, WS, 'clients', 'client-new'), newClient()))

  matrix('create a client with company billing details', CATALOG_MANAGERS, ({ db }) =>
    setDoc(doc(db, WS, 'clients', 'client-billed'), newClient({ billing: companyBilling() })),
  )

  matrix("add, change, and remove a client's billing details", CATALOG_MANAGERS, async ({ db }) => {
    const client = doc(db, WS, 'clients', CLIENT_ID)
    await updateDoc(client, { billing: companyBilling(), updatedAt: serverTimestamp() })
    await updateDoc(client, {
      billing: companyBilling({ taxIdKind: 'euVat', taxId: 'DE123456789', currency: 'EUR' }),
      updatedAt: serverTimestamp(),
    })
    await updateDoc(client, { billing: deleteField(), updatedAt: serverTimestamp() })
  })

  matrix('create a private-person client with their details in one batch', CATALOG_MANAGERS, ({ db }) => {
    const batch = writeBatch(db)
    batch.set(doc(db, WS, 'clients', 'client-person'), newClient({ billing: PERSON_BILLING }))
    batch.set(doc(db, WS, 'clientPersonBilling', 'client-person'), personDetails())
    return batch.commit()
  })

  matrix("read a private person's billing details", CATALOG_MANAGERS, async ({ db }) => {
    await seedPersonClient()
    await getDoc(doc(db, WS, 'clientPersonBilling', CLIENT_ID))
    await getDocs(collection(db, WS, 'clientPersonBilling'))
  })

  matrix(
    "turn a private-person client into a company, deleting the person's details",
    CATALOG_MANAGERS,
    async ({ db }) => {
      await seedPersonClient()
      const batch = writeBatch(db)
      batch.update(doc(db, WS, 'clients', CLIENT_ID), { billing: companyBilling(), updatedAt: serverTimestamp() })
      batch.delete(doc(db, WS, 'clientPersonBilling', CLIENT_ID))
      await batch.commit()
    },
  )

  matrix('create a project', CATALOG_MANAGERS, ({ db }) => setDoc(doc(db, WS, 'projects', 'project-new'), newProject()))

  matrix('create a task', CATALOG_MANAGERS, ({ db }) => setDoc(doc(db, WS, 'tasks', 'task-new'), newTask()))

  matrix('update a client, project, and task', CATALOG_MANAGERS, async ({ db }) => {
    await updateDoc(doc(db, WS, 'clients', CLIENT_ID), { archived: true, updatedAt: serverTimestamp() })
    await updateDoc(doc(db, WS, 'projects', PROJECT_ID_IN_WORKSPACE), {
      name: 'Renamed',
      estimateMinutes: null,
      updatedAt: serverTimestamp(),
    })
    await updateDoc(doc(db, WS, 'tasks', TASK_ID), {
      estimateMinutes: 45,
      billable: true,
      updatedAt: serverTimestamp(),
    })
  })

  matrix('delete a client, project, and task', CATALOG_MANAGERS, async ({ db }) => {
    await deleteDoc(doc(db, WS, 'tasks', TASK_ID))
    await deleteDoc(doc(db, WS, 'projects', PROJECT_ID_IN_WORKSPACE))
    await deleteDoc(doc(db, WS, 'clients', CLIENT_ID))
  })

  matrix('read billable rates and entry amounts', CATALOG_MANAGERS, async ({ db }) => {
    await seedRates()
    await getDoc(doc(db, WS, 'rates', 'workspace'))
    await getDocs(collection(db, WS, 'rates'))
    await getDoc(doc(db, WS, 'entryRates', MEMBER_ENTRY_ID))
    await getDocs(collection(db, WS, 'entryRates'))
  })

  matrix('set the default currency and every kind of rate', CATALOG_MANAGERS, async ({ db, uid }) => {
    await setDoc(doc(db, WS, 'rates', 'workspace'), workspaceRate(uid))
    await setDoc(doc(db, WS, 'rates', `client_${CLIENT_ID}`), rate(uid, { level: 'client', clientId: CLIENT_ID }))
    await setDoc(
      doc(db, WS, 'rates', `project_${PROJECT_ID_IN_WORKSPACE}`),
      rate(uid, { level: 'project', projectId: PROJECT_ID_IN_WORKSPACE }),
    )
    await setDoc(doc(db, WS, 'rates', `member_${MEMBER.uid}`), rate(uid, { level: 'member', userId: MEMBER.uid }))
    await setDoc(
      doc(db, WS, 'rates', `memberProject_${MEMBER.uid}_${PROJECT_ID_IN_WORKSPACE}`),
      rate(uid, { level: 'memberProject', userId: MEMBER.uid, projectId: PROJECT_ID_IN_WORKSPACE }),
    )
  })

  matrix('clear a rate', CATALOG_MANAGERS, async ({ db }) => {
    await seedRates()
    await deleteDoc(doc(db, WS, 'rates', `client_${CLIENT_ID}`))
  })

  matrix('set a rate under a document ID that does not match its target', DENY_ALL, ({ db, uid }) =>
    setDoc(doc(db, WS, 'rates', 'client_other'), rate(uid, { level: 'client', clientId: CLIENT_ID })),
  )

  matrix('set a rate for a client that does not exist', DENY_ALL, async ({ db, uid }) => {
    await setDoc(doc(db, WS, 'rates', 'client_missing'), rate(uid, { level: 'client', clientId: 'missing' }))
  })

  matrix('set a rate for a member who does not exist', DENY_ALL, ({ db, uid }) =>
    setDoc(doc(db, WS, 'rates', 'member_nobody'), rate(uid, { level: 'member', userId: 'nobody' })),
  )

  matrix('set a negative, fractional or oversized rate', DENY_ALL, async ({ db, uid }) => {
    const ref = doc(db, WS, 'rates', `client_${CLIENT_ID}`)
    const target = { level: 'client', clientId: CLIENT_ID }
    await assertFails(setDoc(ref, rate(uid, target, { hourlyRateMinor: -1 })))
    await assertFails(setDoc(ref, rate(uid, target, { hourlyRateMinor: 150.5 })))
    await setDoc(ref, rate(uid, target, { hourlyRateMinor: 100_000_001 }))
  })

  matrix('set a rate with unknown fields or as someone else', DENY_ALL, async ({ db, uid }) => {
    const ref = doc(db, WS, 'rates', `client_${CLIENT_ID}`)
    const target = { level: 'client', clientId: CLIENT_ID }
    await assertFails(setDoc(ref, rate(uid, target, { currency: 'EUR' })))
    await setDoc(ref, rate(uid, target, { updatedBy: MEMBER.uid }))
  })

  matrix('set a default currency that is not an upper-case ISO code', DENY_ALL, async ({ db, uid }) => {
    await assertFails(setDoc(doc(db, WS, 'rates', 'workspace'), workspaceRate(uid, { currency: 'pln' })))
    await setDoc(doc(db, WS, 'rates', 'workspace'), workspaceRate(uid, { currency: '' }))
  })

  matrix('write entry amounts', DENY_ALL, async ({ db }) => {
    await seedRates()
    await assertFails(setDoc(doc(db, WS, 'entryRates', OWNER_ENTRY_ID), entryRate()))
    await assertFails(updateDoc(doc(db, WS, 'entryRates', MEMBER_ENTRY_ID), { amountMinor: 1 }))
    await deleteDoc(doc(db, WS, 'entryRates', MEMBER_ENTRY_ID))
  })

  matrix('read the invoicing connections and invoices', OWNER_ONLY, async ({ db }) => {
    await seedInvoicing()
    await getDoc(doc(db, WS, 'integrations', 'fakturownia'))
    await getDocs(collection(db, WS, 'integrations'))
    await getDocs(collection(db, WS, 'invoices'))
  })

  matrix('read which entries are invoiced (`invoicedEntries`)', CATALOG_MANAGERS, async ({ db }) => {
    await seedInvoicing()
    await getDoc(doc(db, WS, 'invoicedEntries', MEMBER_ENTRY_ID))
    await getDocs(collection(db, WS, 'invoicedEntries'))
  })

  matrix('read the invoicing credentials (`integrationSecrets`)', DENY_ALL, async ({ db }) => {
    await seedInvoicing()
    await assertFails(getDocs(collection(db, WS, 'integrationSecrets')))
    await assertFails(getDoc(doc(db, WS, 'integrationSecrets', 'other')))
    await getDoc(doc(db, WS, 'integrationSecrets', 'fakturownia'))
  })

  matrix('write the connections, credentials, invoices or invoiced entries', DENY_ALL, async ({ db }) => {
    await seedInvoicing()
    await assertFails(setDoc(doc(db, WS, 'integrationSecrets', 'fakturownia'), { apiToken: 'stolen' }))
    await assertFails(setDoc(doc(db, WS, 'integrations', 'other'), { provider: 'other', accountLabel: 'Forged' }))
    await assertFails(updateDoc(doc(db, WS, 'integrations', 'fakturownia'), { tokenLast4: 'abcd' }))
    await assertFails(setDoc(doc(db, WS, 'invoices', 'forged'), { kind: 'vat' }))
    await assertFails(deleteDoc(doc(db, WS, 'invoicedEntries', MEMBER_ENTRY_ID)))
    await updateDoc(doc(db, WS, 'invoicedEntries', MEMBER_ENTRY_ID), { status: 'ok' })
  })

  matrix('start a running timer attributed to the caller', MEMBERS, ({ db, uid }) => startTimer(db, uid, `new-${uid}`))

  matrix('start a running timer attributed to a different user', DENY_ALL, (subject) =>
    startTimer(subject.db, otherUserOf(subject).uid, `forged-${subject.uid}`),
  )

  matrix('stop own running timer', MEMBERS, async ({ db, uid }) => {
    await seedRunningTimer(uid, `running-${uid}`)
    await stopTimer(db, uid, `running-${uid}`)
  })

  matrix('delete own completed entry', MEMBERS, (subject) =>
    deleteDoc(doc(subject.db, WS, 'timeEntries', ownEntryId(subject))),
  )

  matrix("delete another user's completed entry", OWNER_ONLY, (subject) =>
    deleteDoc(doc(subject.db, WS, 'timeEntries', otherMembersEntryId(subject))),
  )

  // Completed entries are created and edited only by the saveManualTimeEntry callable.
  matrix('create a completed entry directly', DENY_ALL, ({ db, uid }) =>
    setDoc(doc(db, WS, 'timeEntries', `new-${uid}`), newEntry(uid)),
  )

  matrix('edit own completed entry directly', DENY_ALL, (subject) =>
    updateDoc(doc(subject.db, WS, 'timeEntries', ownEntryId(subject)), {
      description: 'Updated',
      updatedAt: serverTimestamp(),
    }),
  )

  matrix("edit another user's completed entry directly", DENY_ALL, (subject) =>
    updateDoc(doc(subject.db, WS, 'timeEntries', otherMembersEntryId(subject)), {
      description: 'Corrected',
      updatedAt: serverTimestamp(),
    }),
  )

  matrix("stop another user's running timer", DENY_ALL, async (subject) => {
    const other = otherUserOf(subject).uid
    await seedRunningTimer(other, `running-${other}`)
    await stopTimer(subject.db, other, `running-${other}`)
  })

  describe("access a workspace outside the caller's membership", () => {
    // The non-member owns the other workspace, so their outside workspace is the main one.
    const outside = (subject: Actor) =>
      `workspaces/${subject.role === 'non-member' ? WORKSPACE_ID : OTHER_WORKSPACE_ID}`

    matrix('read the workspace and its data', DENY_ALL, async (subject) => {
      await getDoc(doc(subject.db, outside(subject)))
    })
    matrix('list its clients', DENY_ALL, (subject) => getDocs(collection(subject.db, outside(subject), 'clients')))
    matrix('list its members', DENY_ALL, (subject) => getDocs(collection(subject.db, outside(subject), 'members')))
    matrix('create a client there', DENY_ALL, (subject) =>
      setDoc(doc(subject.db, outside(subject), 'clients', 'intruder'), newClient()),
    )
    matrix('create a time entry there', DENY_ALL, (subject) =>
      setDoc(
        doc(subject.db, outside(subject), 'timeEntries', `intruder-${subject.uid}`),
        newEntry(subject.uid, {
          clientId: null,
          projectId: null,
          taskId: null,
          clientName: null,
          projectName: null,
          taskName: null,
        }),
      ),
    )
  })

  matrix('create, read, update, and delete own calendar preferences', MEMBERS, async ({ db, uid }) => {
    const ref = doc(db, WS, 'calendarPreferences', uid)
    await setDoc(ref, calendarPreferences())
    await getDoc(ref)
    await setDoc(ref, calendarPreferences({ connected: false, dismissedEventIds: [] }))
    await deleteDoc(ref)
  })

  matrix("read another member's calendar preferences", DENY_ALL, async (subject) => {
    const other = otherUserOf(subject).uid
    await seedCalendarPreferences(other)
    await getDoc(doc(subject.db, WS, 'calendarPreferences', other))
  })

  matrix("write or delete another member's calendar preferences", DENY_ALL, async (subject) => {
    const other = otherUserOf(subject).uid
    await seedCalendarPreferences(other)
    const ref = doc(subject.db, WS, 'calendarPreferences', other)
    await assertFails(deleteDoc(ref))
    await setDoc(ref, calendarPreferences())
  })

  matrix('list calendar preferences', DENY_ALL, async ({ db }) => {
    await getDocs(collection(db, WS, 'calendarPreferences'))
  })

  matrix('access an unknown workspace collection', DENY_ALL, async ({ db }) => {
    await getDoc(doc(db, WS, 'secrets', 'config'))
  })

  matrix('write an unknown workspace collection', DENY_ALL, ({ db }) =>
    setDoc(doc(db, WS, 'secrets', 'config'), { value: 1 }),
  )

  matrix('write a time-entry lock from a web client', DENY_ALL, ({ db, uid }) =>
    setDoc(doc(db, WS, 'timeEntryLocks', uid), { updatedAt: serverTimestamp() }),
  )

  matrix('access an unknown top-level collection', DENY_ALL, ({ db }) => getDocs(collection(db, 'admin')))

  describe('MCP OAuth state, written only by Functions', () => {
    const MCP_COLLECTIONS = ['mcpClients', 'mcpAuthRequests', 'mcpAuthCodes', 'mcpGrants']

    for (const name of MCP_COLLECTIONS) {
      matrix(`list ${name}`, DENY_ALL, ({ db }) => getDocs(collection(db, name)))
      matrix(`write ${name}`, DENY_ALL, ({ db, uid }) => setDoc(doc(db, name, `from-${uid}`), { uid }))
    }

    matrix('read own MCP connection and its token hashes', DENY_ALL, async ({ db, uid }) => {
      await env.withSecurityRulesDisabled(async (context) => {
        const admin = context.firestore() as unknown as Firestore
        await setDoc(doc(admin, 'mcpGrants', `grant-${uid}`), { uid, clientName: 'Agent', accessTokenHash: 'x' })
      })
      await getDoc(doc(db, 'mcpGrants', `grant-${uid}`))
    })
  })
})

describe('invitation reads by the invitee', () => {
  it('allows the invitee with a verified matching email', async () => {
    await assertSucceeds(getDoc(doc(firestoreFor(INVITEE), WS, 'invitations', INVITATION_ID)))
  })

  it('denies the invitee before their email is verified', async () => {
    await assertFails(getDoc(doc(firestoreFor(INVITEE, false), WS, 'invitations', INVITATION_ID)))
  })
})

describe('removed members', () => {
  it('lose workspace, catalog, membership, and time-entry access', async () => {
    const db = firestoreFor(REMOVED_MEMBER)
    await assertFails(getDoc(doc(db, WS)))
    await assertFails(getDocs(collection(db, WS, 'clients')))
    await assertFails(getDoc(doc(db, WS, 'members', OWNER.uid)))
    await assertFails(getDocs(query(collection(db, WS, 'timeEntries'), where('userId', '==', REMOVED_MEMBER.uid))))
    await assertFails(setDoc(doc(db, WS, 'timeEntries', 'after-removal'), newEntry(REMOVED_MEMBER.uid)))
    await assertFails(getDoc(doc(db, WS, 'budgets', budgetId(REMOVED_MEMBER.uid))))
    await assertFails(getDoc(doc(db, WS, 'leaveRequests', leaveRequestId(REMOVED_MEMBER.uid))))
    await assertFails(getDoc(doc(db, WS, 'leaveAllowances', leaveAllowanceId(REMOVED_MEMBER.uid))))
    await assertFails(getDoc(doc(db, WS, 'attendance', shiftId(REMOVED_MEMBER.uid))))
    await assertFails(getDocs(collection(db, WS, 'attendance', shiftId(REMOVED_MEMBER.uid), 'changes')))
    await assertFails(getDoc(doc(db, WS, 'attendanceState', REMOVED_MEMBER.uid)))
    await assertFails(getDoc(doc(db, WS, 'attendancePins', REMOVED_MEMBER.uid)))
    await assertFails(getDocs(collection(db, WS, 'leaveTypes')))
    await assertFails(setDoc(doc(db, WS, 'calendarPreferences', REMOVED_MEMBER.uid), calendarPreferences()))
  })

  it('can still find their own membership record', async () => {
    const db = firestoreFor(REMOVED_MEMBER)
    await assertSucceeds(getDocs(query(collectionGroup(db, 'members'), where('uid', '==', REMOVED_MEMBER.uid))))
  })
})

describe('running timers', () => {
  it('lets a member start and stop their own timer', async () => {
    const db = firestoreFor(MEMBER)
    await assertSucceeds(startTimer(db, MEMBER.uid, 'running'))
    await assertSucceeds(stopTimer(db, MEMBER.uid, 'running'))
  })

  it('denies a running entry without its active timer', async () => {
    const db = firestoreFor(MEMBER)
    await assertFails(
      setDoc(doc(db, WS, 'timeEntries', 'orphan'), newEntry(MEMBER.uid, { startAt: serverTimestamp(), endAt: null })),
    )
  })

  it("denies an active timer that points at someone else's entry", async () => {
    const db = firestoreFor(MEMBER)
    await assertFails(
      setDoc(doc(db, WS, 'activeTimers', MEMBER.uid), { entryId: OWNER_ENTRY_ID, startAt: serverTimestamp() }),
    )
  })

  it('denies stopping a timer without clearing the active timer', async () => {
    const db = firestoreFor(MEMBER)
    await startTimer(db, MEMBER.uid, 'running')
    await assertFails(
      updateDoc(doc(db, WS, 'timeEntries', 'running'), { endAt: serverTimestamp(), updatedAt: serverTimestamp() }),
    )
  })

  it('denies clearing the active timer without stopping the entry', async () => {
    const db = firestoreFor(MEMBER)
    await startTimer(db, MEMBER.uid, 'running')
    await assertFails(deleteDoc(doc(db, WS, 'activeTimers', MEMBER.uid)))
  })

  it('denies changing other fields while stopping', async () => {
    const db = firestoreFor(MEMBER)
    await seedRunningTimer(MEMBER.uid, 'running')
    const batch = writeBatch(db)
    batch.update(doc(db, WS, 'timeEntries', 'running'), {
      endAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      description: 'Changed',
    })
    batch.delete(doc(db, WS, 'activeTimers', MEMBER.uid))
    await assertFails(batch.commit())
  })

  it('denies stopping with an end before the start', async () => {
    const db = firestoreFor(MEMBER)
    await seedRunningTimer(MEMBER.uid, 'running')
    const batch = writeBatch(db)
    batch.update(doc(db, WS, 'timeEntries', 'running'), { endAt: PAST, updatedAt: serverTimestamp() })
    batch.delete(doc(db, WS, 'activeTimers', MEMBER.uid))
    await assertFails(batch.commit())
  })

  it('denies deleting a running entry', async () => {
    const db = firestoreFor(MEMBER)
    await startTimer(db, MEMBER.uid, 'running')
    await assertFails(deleteDoc(doc(db, WS, 'timeEntries', 'running')))
  })

  it('lets a member move their running timer to another project and task', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore() as unknown as Firestore
      await setDoc(
        doc(db, WS, 'projects', 'project-other'),
        newProject({ name: 'Other', clientId: null, createdAt: PAST, updatedAt: PAST }),
      )
      await setDoc(
        doc(db, WS, 'tasks', 'task-other'),
        newTask({ name: 'Review', projectId: 'project-other', createdAt: PAST, updatedAt: PAST }),
      )
    })
    const db = firestoreFor(MEMBER)
    await seedRunningTimer(MEMBER.uid, 'running')
    await assertSucceeds(
      updateDoc(doc(db, WS, 'timeEntries', 'running'), {
        clientId: null,
        clientName: null,
        projectId: 'project-other',
        projectName: 'Other',
        taskId: 'task-other',
        taskName: 'Review',
        billable: true,
        updatedAt: serverTimestamp(),
      }),
    )
  })

  it.each(['Named later', ''])('lets a member set their running timer description to %j', async (description) => {
    const db = firestoreFor(MEMBER)
    await seedRunningTimer(MEMBER.uid, 'running')
    await assertSucceeds(
      updateDoc(doc(db, WS, 'timeEntries', 'running'), { description, updatedAt: serverTimestamp() }),
    )
  })

  it('lets a member stop a running timer that has no description', async () => {
    const db = firestoreFor(MEMBER)
    await startTimer(db, MEMBER.uid, 'untitled', { description: '' })
    await assertSucceeds(stopTimer(db, MEMBER.uid, 'untitled'))
  })

  it.each<[string, Record<string, unknown>]>([
    ['an oversized description', { description: 'a'.repeat(501) }],
    ['a description that is not a string', { description: null }],
    ['a task from another project', { taskId: TASK_ID, taskName: 'Build', projectId: null, projectName: null }],
    ['a name that does not match the reference', { taskName: 'Renamed' }],
    ['a reference to a missing task', { taskId: 'task-missing' }],
    ['a start time change', { startAt: PAST }],
    ['a start time zone change', { startTimeZone: 'Pacific/Auckland' }],
    ['an auto-stopped marker', { autoStopped: true }],
  ])('denies editing a running timer with %s', async (_, changes) => {
    const db = firestoreFor(MEMBER)
    await seedRunningTimer(MEMBER.uid, 'running')
    await assertFails(updateDoc(doc(db, WS, 'timeEntries', 'running'), { ...changes, updatedAt: serverTimestamp() }))
  })

  it("denies editing another user's running timer", async () => {
    await seedRunningTimer(OWNER.uid, 'owner-running')
    await assertFails(
      updateDoc(doc(firestoreFor(MEMBER), WS, 'timeEntries', 'owner-running'), {
        billable: true,
        updatedAt: serverTimestamp(),
      }),
    )
  })

  it('denies editing a completed entry directly', async () => {
    await assertFails(
      updateDoc(doc(firestoreFor(MEMBER), WS, 'timeEntries', MEMBER_ENTRY_ID), {
        billable: true,
        updatedAt: serverTimestamp(),
      }),
    )
  })

  it('denies listing active timers', async () => {
    await assertFails(getDocs(collection(firestoreFor(OWNER), WS, 'activeTimers')))
  })
})

describe('boundary validation', () => {
  const memberDb = () => firestoreFor(MEMBER)
  const ownerDb = () => firestoreFor(OWNER)
  // Clients create time entries only by starting a timer, so the boundary cases go through that write.
  const createEntry = (overrides: Record<string, unknown>) => startTimer(memberDb(), MEMBER.uid, 'boundary', overrides)

  describe('time entries', () => {
    it('accepts the valid baseline entry', async () => {
      await assertSucceeds(createEntry({}))
    })

    it('accepts an empty description', async () => {
      await assertSucceeds(createEntry({ description: '' }))
    })

    it('accepts the time zone the timer was started in', async () => {
      await assertSucceeds(createEntry({ startTimeZone: 'Europe/Warsaw' }))
    })

    it.each<[string, Record<string, unknown>]>([
      ['an unknown field', { invoiced: true }],
      ['an oversized description', { description: 'a'.repeat(501) }],
      ['an oversized display name', { userDisplayName: 'a'.repeat(321) }],
      ['a non-boolean billable value', { billable: 'yes' }],
      ['a start time that is not a timestamp', { startAt: '2026-01-06T08:00:00Z' }],
      ['a client-chosen start time', { startAt: PAST }],
      ['an end time', { endAt: Timestamp.fromMillis(Date.now() + 60 * 60 * 1000) }],
      ['a client-chosen createdAt', { createdAt: PAST }],
      ['a client-chosen updatedAt', { updatedAt: PAST }],
      ['a catalog name that does not match the reference', { clientName: 'Someone else' }],
      ['a reference to a missing catalog item', { taskId: 'task-missing' }],
      ['a name without its reference', { clientId: null }],
      ['an oversized reference', { clientId: 'c'.repeat(129) }],
      ['an empty start time zone', { startTimeZone: '' }],
      ['an oversized start time zone', { startTimeZone: 'a'.repeat(101) }],
      ['a start time zone that is not a string', { startTimeZone: 1 }],
      ['an auto-stopped marker', { autoStopped: true }],
      ['a null auto-stopped marker', { autoStopped: null }],
    ])('denies %s', async (_, overrides) => {
      await assertFails(createEntry(overrides))
    })

    it('denies a reference to an archived catalog item', async () => {
      await env.withSecurityRulesDisabled((context) =>
        updateDoc(doc(context.firestore() as unknown as Firestore, WS, 'tasks', TASK_ID), { archived: true }),
      )
      await assertFails(createEntry({}))
    })
  })

  describe('catalog', () => {
    it.each<[string, () => Promise<unknown>]>([
      ['a client with an unknown field', () => setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ notes: 'x' }))],
      ['a client with an empty name', () => setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ name: '' }))],
      [
        'a client with an oversized name',
        () => setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ name: 'a'.repeat(121) })),
      ],
      [
        'a client with a non-boolean archived flag',
        () => setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ archived: 'no' })),
      ],
      [
        'a client with a client-chosen createdAt',
        () => setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ createdAt: PAST })),
      ],
      [
        'company billing details with an unknown field',
        () => setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ billing: companyBilling({ iban: 'x' }) })),
      ],
      [
        'company billing details without a field',
        () => {
          const { email: _email, ...billing } = companyBilling()
          return setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ billing }))
        },
      ],
      [
        'an unknown tax ID kind',
        () => setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ billing: companyBilling({ taxIdKind: 'ssn' }) })),
      ],
      [
        'a tax ID when the kind is none',
        () => setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ billing: companyBilling({ taxIdKind: 'none' }) })),
      ],
      [
        'an oversized tax ID',
        () =>
          setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ billing: companyBilling({ taxId: '1'.repeat(33) }) })),
      ],
      [
        'an oversized street',
        () =>
          setDoc(
            doc(ownerDb(), WS, 'clients', 'c'),
            newClient({ billing: companyBilling({ street: 'a'.repeat(201) }) }),
          ),
      ],
      [
        'a country that is not an ISO code',
        () => setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ billing: companyBilling({ country: 'pl' }) })),
      ],
      [
        'a currency that is not an ISO code',
        () => setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ billing: companyBilling({ currency: 'EURO' }) })),
      ],
      [
        'an unknown buyer type',
        () =>
          setDoc(doc(ownerDb(), WS, 'clients', 'c'), newClient({ billing: { ...PERSON_BILLING, buyerType: 'robot' } })),
      ],
      [
        "a private person's address on the client, where every member could read it",
        () =>
          setDoc(
            doc(ownerDb(), WS, 'clients', 'c'),
            newClient({ billing: { ...PERSON_BILLING, street: 'Hauptstraße 5' } }),
          ),
      ],
      [
        "a person's details without their client",
        () => setDoc(doc(ownerDb(), WS, 'clientPersonBilling', 'missing'), personDetails()),
      ],
      [
        "a person's details for a company client",
        () => setDoc(doc(ownerDb(), WS, 'clientPersonBilling', CLIENT_ID), personDetails()),
      ],
      [
        "a person's details with an unknown field",
        async () => {
          await seedPersonClient()
          await setDoc(doc(ownerDb(), WS, 'clientPersonBilling', CLIENT_ID), personDetails({ phone: '123' }))
        },
      ],
      [
        "a person's details with an oversized name",
        async () => {
          await seedPersonClient()
          await setDoc(
            doc(ownerDb(), WS, 'clientPersonBilling', CLIENT_ID),
            personDetails({ lastName: 'a'.repeat(101) }),
          )
        },
      ],
      [
        "a person's details with a client-chosen updatedAt",
        async () => {
          await seedPersonClient()
          await setDoc(doc(ownerDb(), WS, 'clientPersonBilling', CLIENT_ID), personDetails({ updatedAt: PAST }))
        },
      ],
      [
        'a project with an oversized description',
        () => setDoc(doc(ownerDb(), WS, 'projects', 'p'), newProject({ description: 'a'.repeat(1001) })),
      ],
      [
        'a project with an oversized color',
        () => setDoc(doc(ownerDb(), WS, 'projects', 'p'), newProject({ color: 'a'.repeat(33) })),
      ],
      [
        'a project with a negative estimate',
        () => setDoc(doc(ownerDb(), WS, 'projects', 'p'), newProject({ estimateMinutes: -5 })),
      ],
      [
        'a project with a fractional estimate',
        () => setDoc(doc(ownerDb(), WS, 'projects', 'p'), newProject({ estimateMinutes: 1.5 })),
      ],
      [
        'a project missing a field',
        () =>
          setDoc(doc(ownerDb(), WS, 'projects', 'p'), {
            name: 'Short',
            archived: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
      ],
      [
        'a task with a negative estimate',
        () => setDoc(doc(ownerDb(), WS, 'tasks', 't'), newTask({ estimateMinutes: -1 })),
      ],
      ['a task without a project', () => setDoc(doc(ownerDb(), WS, 'tasks', 't'), newTask({ projectId: '' }))],
      [
        'a task with a non-boolean billable flag',
        () => setDoc(doc(ownerDb(), WS, 'tasks', 't'), newTask({ billable: 'yes' })),
      ],
      [
        'a task missing its billable flag',
        () => {
          const { billable: _billable, ...task } = newTask()
          return setDoc(doc(ownerDb(), WS, 'tasks', 't'), task)
        },
      ],
      [
        'a project update with a negative estimate',
        () =>
          updateDoc(doc(ownerDb(), WS, 'projects', PROJECT_ID_IN_WORKSPACE), {
            estimateMinutes: -1,
            updatedAt: serverTimestamp(),
          }),
      ],
      [
        'a client update to an oversized name',
        () =>
          updateDoc(doc(ownerDb(), WS, 'clients', CLIENT_ID), { name: 'a'.repeat(121), updatedAt: serverTimestamp() }),
      ],
      [
        'a task update that changes createdAt',
        () =>
          updateDoc(doc(ownerDb(), WS, 'tasks', TASK_ID), {
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
      ],
    ])('denies %s', async (_, write) => {
      await assertFails(write())
    })
  })

  describe('workspace settings', () => {
    it('lets the owner rename the workspace and change the week start', async () => {
      await assertSucceeds(
        updateDoc(doc(ownerDb(), WS), { name: 'Renamed', weekStartsOn: 0, updatedAt: serverTimestamp() }),
      )
    })

    it('accepts an 80-character name', async () => {
      await assertSucceeds(updateDoc(doc(ownerDb(), WS), { name: 'a'.repeat(80), updatedAt: serverTimestamp() }))
    })

    it('denies the same change from a member', async () => {
      await assertFails(updateDoc(doc(memberDb(), WS), { name: 'Renamed', updatedAt: serverTimestamp() }))
    })

    it('denies the same change from a manager', async () => {
      await assertFails(updateDoc(doc(firestoreFor(MANAGER), WS), { name: 'Renamed', updatedAt: serverTimestamp() }))
    })

    it.each<[string, Record<string, unknown>]>([
      ['a week start other than Sunday or Monday', { weekStartsOn: 3 }],
      ['a week start above 6', { weekStartsOn: 7 }],
      ['a negative week start', { weekStartsOn: -1 }],
      ['a week start that is not an integer', { weekStartsOn: '1' }],
      ['an empty name', { name: '' }],
      ['an oversized name', { name: 'a'.repeat(81) }],
      ['a non-string name', { name: 42 }],
      ['a changed owner', { ownerUid: 'someone-else' }],
      ['a changed createdAt', { createdAt: Timestamp.fromDate(new Date('2025-06-01T00:00:00Z')) }],
      ['an extra field', { plan: 'enterprise' }],
      ['a client-chosen updatedAt', { updatedAt: PAST }],
    ])('denies %s', async (_, changes) => {
      await assertFails(updateDoc(doc(ownerDb(), WS), { updatedAt: serverTimestamp(), ...changes }))
    })
  })

  describe('calendar preferences', () => {
    const save = (data: Record<string, unknown>) => setDoc(doc(memberDb(), WS, 'calendarPreferences', MEMBER.uid), data)

    it('accepts the largest allowed lists', async () => {
      await assertSucceeds(
        save(
          calendarPreferences({
            dismissedEventIds: Array.from({ length: 500 }, (_, index) => `event_${index}`),
            seriesWork: Object.fromEntries(
              Array.from({ length: 200 }, (_, index) => [`series_${index}`, { projectId: 'p', taskId: null }]),
            ),
            calendarIds: Array.from({ length: 20 }, (_, index) => `calendar_${index}`),
            keywordRules: Array.from({ length: 50 }, (_, index) => ({
              keyword: `keyword ${index}`,
              projectId: 'p',
              taskId: null,
            })),
          }),
        ),
      )
    })

    it('accepts a document saved before calendars and keyword rules existed', async () => {
      const { calendarIds: _calendarIds, keywordRules: _keywordRules, ...older } = calendarPreferences()
      await assertSucceeds(save(older))
    })

    it.each<[string, Record<string, unknown>]>([
      ['an unknown field', calendarPreferences({ eventTitles: ['Board meeting'] })],
      ['a missing field', { connected: true, dismissedEventIds: [], updatedAt: serverTimestamp() }],
      ['a connected flag that is not a boolean', calendarPreferences({ connected: 'yes' })],
      [
        'more than 500 dismissed events',
        calendarPreferences({ dismissedEventIds: Array.from({ length: 501 }, (_, i) => `e${i}`) }),
      ],
      ['dismissed events that are not a list', calendarPreferences({ dismissedEventIds: 'event_1' })],
      [
        'more than 200 recurring-event mappings',
        calendarPreferences({
          seriesWork: Object.fromEntries(
            Array.from({ length: 201 }, (_, i) => [`s${i}`, { projectId: 'p', taskId: null }]),
          ),
        }),
      ],
      ['mappings that are not a map', calendarPreferences({ seriesWork: ['series_1'] })],
      ['more than 20 calendars', calendarPreferences({ calendarIds: Array.from({ length: 21 }, (_, i) => `c${i}`) })],
      ['calendars that are not a list', calendarPreferences({ calendarIds: 'primary' })],
      [
        'more than 50 keyword rules',
        calendarPreferences({
          keywordRules: Array.from({ length: 51 }, (_, i) => ({ keyword: `k${i}`, projectId: 'p', taskId: null })),
        }),
      ],
      ['keyword rules that are not a list', calendarPreferences({ keywordRules: { standup: 'p' } })],
      ['a client-chosen update time', calendarPreferences({ updatedAt: PAST })],
    ])('denies %s', async (_, data) => {
      await assertFails(save(data))
    })
  })

  describe('user profiles', () => {
    const update = (changes: Record<string, unknown>) =>
      updateDoc(doc(memberDb(), 'users', MEMBER.uid), { updatedAt: serverTimestamp(), ...changes })

    it.each(['system', 'forest', 'ocean', 'plum', 'terracotta', 'forest-night', 'midnight', 'graphite'])(
      'accepts the %s palette',
      async (palette) => {
        await assertSucceeds(update({ palette }))
      },
    )

    it.each(['en', 'es', 'pl'])('accepts the %s language', async (language) => {
      await assertSucceeds(update({ language }))
    })

    it.each<[string, Record<string, unknown>]>([
      ['an oversized display name', { displayName: 'a'.repeat(81) }],
      ['an email that does not match the token', { email: 'someone@example.com' }],
      ['an oversized time zone', { timezone: 'a'.repeat(101) }],
      ['an unknown field', { role: 'owner' }],
      ['a changed createdAt', { createdAt: serverTimestamp() }],
      ['a palette that is not a string', { palette: 1 }],
      ['a regional language tag', { language: 'pl-PL' }],
      ['a language that is not a string', { language: 1 }],
    ])('denies %s', async (_, changes) => {
      await assertFails(update(changes))
    })

    it('allows creating a valid profile and denies listing profiles', async () => {
      const db = firestoreFor(INVITEE)
      await assertSucceeds(
        setDoc(doc(db, 'users', INVITEE.uid), {
          displayName: 'Erin',
          email: INVITEE.email,
          timezone: 'UTC',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      )
      await assertFails(getDocs(collection(db, 'users')))
    })
  })
})
