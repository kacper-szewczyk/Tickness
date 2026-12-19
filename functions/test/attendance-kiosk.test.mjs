// Emulator test for kiosks and PINs. Run with `npm run test:emulators` from the repository root.
import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import { after, beforeEach, test } from 'node:test'

// Load firebase-admin from functions/ so the test and the compiled code share one SDK copy.
const require = createRequire(new URL('../package.json', import.meta.url))
const { deleteApp, initializeApp } = require('firebase-admin/app')
const { getFirestore } = require('firebase-admin/firestore')
const { setPin } = require('./lib/functions/src/attendance/pins.js')
const {
  clockOnKiosk,
  clockWithKioskQr,
  createKiosk,
  identifyOnKiosk,
  pairKiosk,
  removeKiosk,
  syncKiosk,
} = require('./lib/functions/src/attendance/kiosks.js')

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('Run this test through the Firebase emulators: npm run test:emulators')
}

const app = initializeApp({ projectId: 'demo-ticknest' }, 'attendance-kiosk-test')
const db = getFirestore(app)
const workspaceId = 'ws-kiosk'
const workspaceRef = db.collection('workspaces').doc(workspaceId)

after(() => deleteApp(app))

beforeEach(async () => {
  await Promise.all([db.recursiveDelete(workspaceRef), db.recursiveDelete(db.collection('kioskPairings'))])
  await workspaceRef.set({ name: 'Studio', attendanceEnabled: true })
  const member = (uid, role) =>
    workspaceRef
      .collection('members')
      .doc(uid)
      .set({ uid, displayName: uid[0].toUpperCase() + uid.slice(1), role, status: 'active' })
  await Promise.all([member('ada', 'member'), member('ben', 'member'), member('mia', 'manager')])
})

const START = '2026-03-02T08:00:00Z'
const later = (minutes) => new Date(Date.parse(START) + minutes * 60_000)
const reason = (name) => (error) => error.details?.reason === name
const pinFor = (memberUid, { by = 'mia', pins } = {}) =>
  setPin(db, { workspaceId, uid: by, memberUid }, pins ? () => pins.shift() : undefined)
const create = (now = new Date(START), uid = 'mia') => createKiosk(db, { workspaceId, uid, name: 'Entrance' }, now)

async function pairedKiosk() {
  const { kioskId, code } = await create()
  const { token } = await pairKiosk(db, code, later(1))
  return { kioskId, token }
}

const identify = (token, pin, now = later(2)) => identifyOnKiosk(db, { token, pin }, now)
const clock = (token, pin, direction, now) => clockOnKiosk(db, { token, pin, direction, timeZone: 'UTC' }, now)

test('a pairing code connects one tablet, once, and is stored only as a hash', async () => {
  const { kioskId, code } = await create()
  assert.match(code, /^[2-9A-HJKMNP-Z]{8}$/)
  const paired = await pairKiosk(db, ` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)} `, later(1))
  assert.deepEqual([paired.kioskName, paired.workspaceName], ['Entrance', 'Studio'])
  await assert.rejects(pairKiosk(db, code, later(1)), reason('kioskCodeInvalid'))

  const kiosk = (await workspaceRef.collection('kiosks').doc(kioskId).get()).data()
  assert.equal(kiosk.codeExpiresAt, null)
  const secrets = await workspaceRef.collection('attendanceSecrets').get()
  const stored = JSON.stringify([kiosk, secrets.docs.map((item) => item.data())])
  assert.equal(stored.includes(code), false)
  assert.equal(stored.includes(paired.token.split('.')[2]), false)
})

test('a pairing code expires after 15 minutes, and goes with its kiosk', async () => {
  const { code } = await create()
  await assert.rejects(pairKiosk(db, code, later(15)), reason('kioskCodeInvalid'))
  const second = await create()
  await removeKiosk(db, { workspaceId, uid: 'mia', kioskId: second.kioskId })
  await assert.rejects(pairKiosk(db, second.code, later(1)), reason('kioskCodeInvalid'))
})

test('only owners and managers add and disconnect kiosks', async () => {
  await assert.rejects(create(new Date(START), 'ada'), reason('kioskManagersOnly'))
  await assert.rejects(create(new Date(START), 'stranger'), reason('kioskManagersOnly'))
  const { kioskId } = await create()
  await assert.rejects(removeKiosk(db, { workspaceId, uid: 'ada', kioskId }), reason('kioskManagersOnly'))
})

test('a person clocks in and out with their PIN', async () => {
  const { kioskId, token } = await pairedKiosk()
  const pin = await pinFor('ada')
  assert.deepEqual(await identify(token, pin), { name: 'Ada', startAt: null, missedStartAt: null })
  assert.equal((await clock(token, pin, 'in', later(3))).status, 'in')
  assert.equal((await identify(token, pin, later(4))).startAt, later(3).getTime())
  assert.equal((await clock(token, pin, 'out', later(60))).status, 'out')

  const [shift, ...rest] = (await workspaceRef.collection('attendance').get()).docs.map((item) => item.data())
  assert.equal(rest.length, 0)
  assert.deepEqual([shift.uid, shift.startSource, shift.endSource], ['ada', 'kiosk', 'kiosk'])
  assert.notEqual((await workspaceRef.collection('kiosks').doc(kioskId).get()).data().lastUsedAt, null)
})

test('a forgotten clock-out is reported before clocking in again', async () => {
  const { token } = await pairedKiosk()
  const pin = await pinFor('ada')
  await clock(token, pin, 'in', later(3))
  const nextDay = later(24 * 60)
  assert.deepEqual(await identify(token, pin, nextDay), {
    name: 'Ada',
    startAt: null,
    missedStartAt: later(3).getTime(),
  })
  assert.equal((await clock(token, pin, 'in', nextDay)).missedStartAt, later(3).getTime())
})

test('a disconnected tablet, or one with a made-up key, gets nothing', async () => {
  const { kioskId, token } = await pairedKiosk()
  const pin = await pinFor('ada')
  const forged = `${workspaceId}.${kioskId}.${'A'.repeat(43)}`
  for (const bad of [forged, 'nonsense', `other.${kioskId}.${token.split('.')[2]}`])
    await assert.rejects(identify(bad, pin), reason('kioskDisconnected'))
  await removeKiosk(db, { workspaceId, uid: 'mia', kioskId })
  await assert.rejects(clock(token, pin, 'in', later(3)), reason('kioskDisconnected'))
  // Before pairing there is no key to match.
  const { kioskId: unpaired } = await create()
  await assert.rejects(identify(`${workspaceId}.${unpaired}.${'A'.repeat(43)}`, pin), reason('kioskDisconnected'))
})

test('members set only their own PIN, and managers anyone’s', async () => {
  await pinFor('ada', { by: 'ada' })
  await assert.rejects(pinFor('ben', { by: 'ada' }), reason('kioskManagersOnly'))
  await assert.rejects(pinFor('stranger'), reason('memberNotFound'))
  await assert.rejects(pinFor('stranger', { by: 'stranger' }), reason('notWorkspaceMember'))
})

test('PINs are unique, stored only as hashes, and a new one replaces the old', async () => {
  const { token } = await pairedKiosk()
  assert.equal(await pinFor('ada', { pins: ['111111'] }), '111111')
  assert.equal(await pinFor('ben', { pins: ['111111', '222222'] }), '222222')
  assert.equal(await pinFor('ada', { pins: ['333333'] }), '333333')
  await assert.rejects(identify(token, '111111'), reason('kioskWrongPin'))
  assert.equal((await identify(token, '333333')).name, 'Ada')
  assert.equal((await identify(token, '222222')).name, 'Ben')
  const stored = [
    ...(await workspaceRef.collection('attendanceSecrets').get()).docs,
    ...(await workspaceRef.collection('attendancePins').get()).docs,
  ].map((item) => [item.id, item.data()])
  assert.equal(/"(111111|222222|333333)"/.test(JSON.stringify(stored)), false)
})

test('two people who get a PIN at the same moment never share one', async () => {
  const pins = await Promise.all([
    pinFor('ada', { pins: ['111111', '222222', '333333'] }),
    pinFor('ben', { pins: ['111111', '444444', '555555'] }),
  ])
  assert.equal(new Set(pins).size, 2)
})

test('ten wrong PINs lock the tablet, also when they are sent at once, and time unlocks it', async () => {
  const { token } = await pairedKiosk()
  await pinFor('ada', { pins: ['111111'] })
  const guesses = await Promise.allSettled(
    Array.from({ length: 12 }, (_, index) => identify(token, String(900000 + index))),
  )
  const reasons = guesses.map((guess) => guess.reason?.details?.reason ?? guess.reason?.code)
  assert.equal(reasons.filter((value) => value === 'kioskWrongPin').length <= 10, true, reasons.join())
  // Fill up whatever contention left, then even the right PIN waits, and a correct one does not reset the count.
  for (let index = reasons.filter((value) => value === 'kioskWrongPin').length; index < 10; index += 1) {
    if (index === 9) assert.equal((await identify(token, '111111')).name, 'Ada')
    await assert.rejects(identify(token, '999999'), reason('kioskWrongPin'))
  }
  await assert.rejects(identify(token, '111111'), (error) => {
    assert.deepEqual(error.details, { reason: 'kioskTooManyPins', minutes: 10 })
    return true
  })
  await assert.rejects(clock(token, '111111', 'in', later(3)), reason('kioskTooManyPins'))
  assert.equal((await identify(token, '111111', later(12))).name, 'Ada')
})

test('someone whose PIN outlived their membership is not let in', async () => {
  const { token } = await pairedKiosk()
  const pin = await pinFor('ada')
  await workspaceRef.collection('members').doc('ada').update({ status: 'removed' })
  await assert.rejects(identify(token, pin), reason('kioskWrongPin'))
  await assert.rejects(clock(token, pin, 'in', later(3)), { code: 'permission-denied' })
})

/** The code a tablet shows at `now`, as `src/lib/kiosk.ts` makes it. */
function qrCode(token, now) {
  const [workspace, kioskId, secret] = token.split('.')
  const step = Math.floor(now.getTime() / 30_000)
  const key = createHash('sha256').update(secret).digest()
  const signature = createHmac('sha256', key).update(`kiosk-qr.${workspace}.${kioskId}.${step}`).digest('base64url')
  return `${kioskId}.${step}.${signature.slice(0, 22)}`
}
const scan = (code, direction, now, uid = 'ada', inWorkspace = workspaceId) =>
  clockWithKioskQr(db, { workspaceId: inWorkspace, uid, code, direction, timeZone: 'UTC' }, now)

test('a code scanned from a tablet clocks in for two minutes, and the shift says how', async () => {
  const { token, kioskId } = await pairedKiosk()
  const code = qrCode(token, later(5))
  assert.equal((await scan(code, 'in', later(7))).status, 'in')
  assert.equal((await scan(code, 'in', later(7), 'ben')).status, 'in')
  await assert.rejects(scan(code, 'out', later(8)), reason('kioskQrExpired'))
  assert.equal((await scan(qrCode(token, later(60)), 'out', later(60))).status, 'out')

  const shifts = await workspaceRef.collection('attendance').where('uid', '==', 'ada').get()
  assert.deepEqual(
    shifts.docs.map((item) => [item.data().startSource, item.data().endSource]),
    [['kiosk-qr', 'kiosk-qr']],
  )
  assert.notEqual((await workspaceRef.collection('kiosks').doc(kioskId).get()).data().lastUsedAt, null)
})

test('a made-up, changed or foreign code clocks nobody in', async () => {
  const { token, kioskId } = await pairedKiosk()
  const now = later(5)
  const code = qrCode(token, now)
  const [, step, signature] = code.split('.')
  const unpaired = (await create()).kioskId
  for (const bad of [
    'nonsense',
    `${kioskId}.${step}.${'A'.repeat(22)}`,
    `${kioskId}.${Number(step) + 1}.${signature}`,
    `${unpaired}.${step}.${signature}`,
    `missing.${step}.${signature}`,
    qrCode(token, later(10)),
  ]) {
    await assert.rejects(scan(bad, 'in', now), reason('kioskQrExpired'), bad)
  }
  await assert.rejects(scan(code, 'in', now, 'ada', 'other'), reason('kioskQrExpired'))
  await assert.rejects(scan(code, 'in', now, 'stranger'), { code: 'permission-denied' })
  assert.equal((await workspaceRef.collection('attendance').get()).size, 0)
})

test('a disconnected tablet gets no time, and its codes stop working', async () => {
  const { token, kioskId } = await pairedKiosk()
  assert.deepEqual(await syncKiosk(db, token, later(5)), { now: later(5).getTime() })
  await removeKiosk(db, { workspaceId, uid: 'mia', kioskId })
  await assert.rejects(syncKiosk(db, token, later(5)), reason('kioskDisconnected'))
  await assert.rejects(scan(qrCode(token, later(5)), 'in', later(5)), reason('kioskQrExpired'))
})
