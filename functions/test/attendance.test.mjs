// Emulator test for clocking in and out. Run with `npm run test:emulators` from the repository root.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { after, beforeEach, test } from 'node:test'

// Load firebase-admin from functions/ so the test and the compiled code share one SDK copy.
const require = createRequire(new URL('../package.json', import.meta.url))
const { deleteApp, initializeApp } = require('firebase-admin/app')
const { getFirestore } = require('firebase-admin/firestore')
const { clockAttendance } = require('./lib/functions/src/attendance/clock.js')
const { correctAttendance } = require('./lib/functions/src/attendance/correct.js')

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('Run this test through the Firebase emulators: npm run test:emulators')
}

const app = initializeApp({ projectId: 'demo-ticknest' }, 'attendance-test')
const db = getFirestore(app)
const workspaceRef = db.collection('workspaces').doc('ws-attendance')

after(() => deleteApp(app))

beforeEach(async () => {
  await db.recursiveDelete(workspaceRef)
  await workspaceRef.set({ name: 'Studio', attendanceEnabled: true })
  await workspaceRef.collection('members').doc('ada').set({ uid: 'ada', displayName: 'Ada', status: 'active' })
  await workspaceRef
    .collection('members')
    .doc('mia')
    .set({ uid: 'mia', displayName: 'Mia', role: 'manager', status: 'active' })
})

const clock = (direction, iso, overrides = {}) =>
  clockAttendance(
    db,
    { workspaceId: workspaceRef.id, uid: 'ada', direction, source: 'app', timeZone: 'Europe/Warsaw', ...overrides },
    new Date(iso),
  )
const shifts = async () =>
  (await workspaceRef.collection('attendance').orderBy('startAt').get()).docs.map((item) => item.data())
const isClockedIn = async () => (await workspaceRef.collection('attendanceState').doc('ada').get()).exists

test('clocks in and out, recording how and where each end was made', async () => {
  const started = await clock('in', '2026-03-02T08:00:00Z')
  assert.equal(started.status, 'in')
  assert.equal(started.changed, true)
  assert.equal(await isClockedIn(), true)

  const ended = await clock('out', '2026-03-02T16:30:00Z', { source: 'printed-qr', timeZone: 'UTC' })
  assert.equal(ended.status, 'out')
  assert.equal(ended.endAt, Date.parse('2026-03-02T16:30:00Z'))
  assert.equal(await isClockedIn(), false)

  const [shift, ...rest] = await shifts()
  assert.equal(rest.length, 0)
  assert.equal(shift.userDisplayName, 'Ada')
  assert.deepEqual([shift.startSource, shift.startTimeZone], ['app', 'Europe/Warsaw'])
  assert.deepEqual([shift.endSource, shift.endTimeZone], ['printed-qr', 'UTC'])
  assert.equal(shift.missingClockOut, false)
})

test('repeating a tap changes nothing, and a break makes a second shift', async () => {
  await clock('in', '2026-03-02T08:00:00Z')
  const again = await clock('in', '2026-03-02T08:00:05Z')
  assert.equal(again.changed, false)
  assert.equal(again.startAt, Date.parse('2026-03-02T08:00:00Z'))
  await clock('out', '2026-03-02T12:00:00Z')
  assert.equal((await clock('out', '2026-03-02T12:00:05Z')).changed, false)
  await clock('in', '2026-03-02T12:30:00Z')
  assert.equal((await shifts()).length, 2)
})

test('two devices clocking in at once open one shift', async () => {
  const results = await Promise.all([clock('in', '2026-03-02T08:00:00Z'), clock('in', '2026-03-02T08:00:00Z')])
  assert.equal(results.filter((result) => result.changed).length, 1)
  assert.equal((await shifts()).length, 1)
})

test('a night shift across midnight is one shift', async () => {
  await clock('in', '2026-03-02T21:00:00Z')
  assert.equal((await clock('out', '2026-03-03T05:00:00Z')).status, 'out')
})

test('clocking in after a forgotten clock-out closes the old shift without an end time', async () => {
  await clock('in', '2026-03-02T08:00:00Z')
  const next = await clock('in', '2026-03-03T08:00:00Z')
  assert.equal(next.changed, true)
  assert.equal(next.missedStartAt, Date.parse('2026-03-02T08:00:00Z'))
  const [old, current] = await shifts()
  assert.deepEqual([old.missingClockOut, old.endAt], [true, null])
  assert.deepEqual([current.missingClockOut, current.endAt], [false, null])
})

test('clocking out 16 hours or more after the start is too late to record an end', async () => {
  await clock('in', '2026-03-02T08:00:00Z')
  const result = await clock('out', '2026-03-03T00:00:00Z')
  assert.deepEqual([result.status, result.endAt], ['missed', null])
  assert.equal((await shifts())[0].missingClockOut, true)
  assert.equal(await isClockedIn(), false)
})

test('with attendance off nobody clocks in, but a running shift can still end', async () => {
  await clock('in', '2026-03-02T08:00:00Z')
  await workspaceRef.update({ attendanceEnabled: false })
  assert.equal((await clock('out', '2026-03-02T10:00:00Z')).status, 'out')
  await assert.rejects(clock('in', '2026-03-02T11:00:00Z'), { code: 'failed-precondition' })
})

test('only active members can clock in', async () => {
  await assert.rejects(clock('in', '2026-03-02T08:00:00Z', { uid: 'stranger' }), { code: 'permission-denied' })
  await workspaceRef.collection('members').doc('ada').update({ status: 'removed' })
  await assert.rejects(clock('in', '2026-03-02T08:00:00Z'), { code: 'permission-denied' })
})

const at = (iso) => (iso === null ? null : Date.parse(iso))
const isClockedInTo = async () => (await workspaceRef.collection('attendanceState').doc('ada').get()).data()
const changesOf = async (shiftId) =>
  (await workspaceRef.collection(`attendance/${shiftId}/changes`).get()).docs.map((item) => item.data())

/** Corrects the shift `from` (its stored start and end) to `to`. Both are [start, end] in ISO form. */
async function correct(from, to, { uid = 'mia', now = '2026-03-04T12:00:00Z' } = {}) {
  const found = await workspaceRef.collection('attendance').where('startAt', '==', new Date(from[0])).get()
  const shiftId = found.docs[0]?.id ?? 'unknown'
  const times = ([start, end]) => ({ startMs: at(start), endMs: at(end) })
  await correctAttendance(
    db,
    { workspaceId: workspaceRef.id, shiftId, uid, from: times(from), to: times(to), reason: 'Forgot to clock out' },
    new Date(now),
  )
  return shiftId
}

const reason = (expected) => (error) => error.details?.reason === expected

test('a manager gives a forgotten clock-out an end, and the change is recorded', async () => {
  await clock('in', '2026-03-02T08:00:00Z')
  const id = await correct(['2026-03-02T08:00:00Z', null], ['2026-03-02T08:00:00Z', '2026-03-02T16:00:00Z'])
  const [shift] = await shifts()
  assert.equal(shift.endAt.toMillis(), at('2026-03-02T16:00:00Z'))
  assert.deepEqual(
    [shift.startSource, shift.endSource, shift.endTimeZone, shift.missingClockOut],
    ['app', 'correction', 'Europe/Warsaw', false],
  )
  assert.ok(shift.correctedAt)
  // The member is clocked out, so nothing later closes this shift again.
  assert.equal(await isClockedIn(), false)

  const [change, ...rest] = await changesOf(id)
  assert.equal(rest.length, 0)
  assert.deepEqual(
    [change.changedBy, change.changedByName, change.reason, change.fromEndAt, change.fromStartSource],
    ['mia', 'Mia', 'Forgot to clock out', null, 'app'],
  )
  assert.equal(change.toEndAt.toMillis(), at('2026-03-02T16:00:00Z'))
})

test('correcting the start of a running shift keeps it running', async () => {
  await clock('in', '2026-03-04T09:00:00Z')
  await correct(['2026-03-04T09:00:00Z', null], ['2026-03-04T08:00:00Z', null])
  assert.equal((await isClockedInTo()).startAt.toMillis(), at('2026-03-04T08:00:00Z'))
  const ended = await clock('out', '2026-03-04T13:00:00Z')
  assert.deepEqual([ended.status, ended.startAt], ['out', at('2026-03-04T08:00:00Z')])
})

test('only owners and managers correct shifts', async () => {
  await clock('in', '2026-03-02T08:00:00Z')
  const times = [
    ['2026-03-02T08:00:00Z', null],
    ['2026-03-02T08:00:00Z', '2026-03-02T16:00:00Z'],
  ]
  await assert.rejects(correct(...times, { uid: 'ada' }), reason('attendanceManagersOnly'))
  await assert.rejects(correct(...times, { uid: 'stranger' }), reason('attendanceManagersOnly'))
  await workspaceRef.collection('members').doc('mia').update({ status: 'removed' })
  await assert.rejects(correct(...times), reason('attendanceManagersOnly'))
})

test('a correction is refused when the shift changed since it was opened', async () => {
  await clock('in', '2026-03-04T08:00:00Z')
  await clock('out', '2026-03-04T11:00:00Z')
  await assert.rejects(
    correct(['2026-03-04T08:00:00Z', null], ['2026-03-04T08:00:00Z', '2026-03-04T10:00:00Z']),
    reason('attendanceShiftChanged'),
  )
})

test('corrected times must make sense', async () => {
  await clock('in', '2026-03-02T08:00:00Z')
  await clock('out', '2026-03-02T16:00:00Z')
  const from = ['2026-03-02T08:00:00Z', '2026-03-02T16:00:00Z']
  const refused = [
    [from, 'attendanceNothingChanged'],
    [['2026-03-02T08:00:00Z', null], 'attendanceEndRequired'],
    [['2026-03-02T16:00:00Z', '2026-03-02T16:00:00Z'], 'attendanceEndBeforeStart'],
    [['2026-03-02T08:00:00Z', '2026-03-03T08:00:01Z'], 'attendanceTooLong'],
    [['2026-03-01T07:59:00Z', '2026-03-01T16:00:00Z'], 'attendanceMovedTooFar'],
    [['2026-03-02T08:00:00Z', '2026-03-04T12:00:01Z'], 'attendanceInFuture'],
  ]
  for (const [to, expected] of refused) await assert.rejects(correct(from, to), reason(expected), expected)
  const [shift] = await shifts()
  assert.equal(shift.correctedAt, undefined)
})

test('a correction cannot overlap another shift of the same person', async () => {
  await clock('in', '2026-03-02T08:00:00Z')
  await clock('out', '2026-03-02T12:00:00Z')
  await clock('in', '2026-03-02T13:00:00Z')
  await clock('out', '2026-03-02T17:00:00Z')
  const morning = ['2026-03-02T08:00:00Z', '2026-03-02T12:00:00Z']
  const afternoon = ['2026-03-02T13:00:00Z', '2026-03-02T17:00:00Z']
  await assert.rejects(correct(morning, [morning[0], '2026-03-02T13:00:01Z']), reason('attendanceOverlap'))
  await assert.rejects(correct(afternoon, ['2026-03-02T11:59:59Z', afternoon[1]]), reason('attendanceOverlap'))
  // Back to back is fine.
  await correct(morning, [morning[0], '2026-03-02T13:00:00Z'])
})

test('a correction cannot reach into a running shift or over a missing clock-out', async () => {
  await clock('in', '2026-03-02T08:00:00Z')
  await clock('in', '2026-03-03T06:00:00Z')
  await clock('in', '2026-03-04T09:00:00Z')
  await assert.rejects(
    correct(['2026-03-02T08:00:00Z', null], ['2026-03-02T08:00:00Z', '2026-03-03T07:00:00Z']),
    reason('attendanceOverlap'),
  )
  await assert.rejects(
    correct(['2026-03-03T06:00:00Z', null], ['2026-03-04T05:00:00Z', '2026-03-04T10:00:00Z']),
    reason('attendanceOverlap'),
  )
  await correct(['2026-03-03T06:00:00Z', null], ['2026-03-03T06:00:00Z', '2026-03-03T14:00:00Z'])
  assert.equal(await isClockedIn(), true)
})
