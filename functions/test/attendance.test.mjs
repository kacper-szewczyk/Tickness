// Emulator test for clocking in and out. Run with `npm run test:emulators` from the repository root.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { after, beforeEach, test } from 'node:test'

// Load firebase-admin from functions/ so the test and the compiled code share one SDK copy.
const require = createRequire(new URL('../package.json', import.meta.url))
const { deleteApp, initializeApp } = require('firebase-admin/app')
const { getFirestore } = require('firebase-admin/firestore')
const { clockAttendance } = require('./lib/functions/src/attendance/clock.js')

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
