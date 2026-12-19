import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { FieldValue, Timestamp, type DocumentReference, type Firestore } from 'firebase-admin/firestore'
import {
  isClockOutOverdue,
  isKioskQrStepCurrent,
  KIOSK_QR_SIGNATURE_LENGTH,
  kioskQrMessage,
  MAX_KIOSKS,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  PAIRING_CODE_TTL_MS,
} from '../../../shared/attendance'
import { appError } from '../errors'
import { clockAttendance, type ClockDirection, type ClockResult, readOpenShift } from './clock'
import { activeMember, findPinOwner, managesAttendance, nameOf, secretsOf } from './pins'
import { addWrongPin, type WrongPins, wrongPinWaitMs } from './wrongPins'

/**
 * A kiosk is a shared tablet that holds a device key instead of signing in as anyone, so it has no access to
 * Firestore. `kiosks/{id}` is what owners and managers see; `attendanceSecrets/kiosk-<id>` holds the key's hash and
 * the wrong PINs; `kioskPairings/<hash of the code>` finds the workspace while the tablet has only a pairing code.
 */
type KioskSecret = { pairingHash?: string | null; tokenHash?: string | null; wrongPins?: WrongPins | null }

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function isSameHash(a: string, b: string): boolean {
  const [first, second] = [Buffer.from(a, 'hex'), Buffer.from(b, 'hex')]
  return first.length === second.length && timingSafeEqual(first, second)
}

function pairingRef(db: Firestore, codeHash: string): DocumentReference {
  return db.collection('kioskPairings').doc(codeHash)
}

/** Adds a kiosk and returns the one-time code to type on the tablet. Only its hash is stored. */
export async function createKiosk(
  db: Firestore,
  input: { workspaceId: string; uid: string; name: string },
  now: Date,
): Promise<{ kioskId: string; code: string; expiresAt: number }> {
  const workspaceRef = db.collection('workspaces').doc(input.workspaceId)
  const kiosks = workspaceRef.collection('kiosks')
  const kioskRef = kiosks.doc()
  const code = Array.from(
    { length: PAIRING_CODE_LENGTH },
    () => PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)],
  ).join('')
  const pairingHash = sha256(code)
  const expiresAt = Timestamp.fromMillis(now.getTime() + PAIRING_CODE_TTL_MS)

  await db.runTransaction(async (transaction) => {
    const [caller, existing] = await Promise.all([
      transaction.get(workspaceRef.collection('members').doc(input.uid)),
      transaction.get(kiosks.limit(MAX_KIOSKS)),
    ])
    const callerData = activeMember(caller)
    if (!callerData || !managesAttendance(callerData)) throw appError('permission-denied', 'kioskManagersOnly')
    if (existing.size >= MAX_KIOSKS) throw appError('failed-precondition', 'kioskLimit', { max: MAX_KIOSKS })
    transaction.create(kioskRef, {
      name: input.name,
      createdBy: input.uid,
      createdByName: nameOf(callerData, input.uid),
      createdAt: FieldValue.serverTimestamp(),
      codeExpiresAt: expiresAt,
      pairedAt: null,
      lastUsedAt: null,
    })
    transaction.create(secretsOf(workspaceRef).doc(`kiosk-${kioskRef.id}`), { pairingHash, tokenHash: null })
    transaction.create(pairingRef(db, pairingHash), {
      workspaceId: input.workspaceId,
      kioskId: kioskRef.id,
      expiresAt,
    })
  })
  return { kioskId: kioskRef.id, code, expiresAt: expiresAt.toMillis() }
}

/** Disconnects a tablet, or withdraws a pairing code. The tablet's key stops working at once. */
export async function removeKiosk(
  db: Firestore,
  input: { workspaceId: string; uid: string; kioskId: string },
): Promise<void> {
  const workspaceRef = db.collection('workspaces').doc(input.workspaceId)
  const secretRef = secretsOf(workspaceRef).doc(`kiosk-${input.kioskId}`)
  await db.runTransaction(async (transaction) => {
    const [caller, secret] = await Promise.all([
      transaction.get(workspaceRef.collection('members').doc(input.uid)),
      transaction.get(secretRef),
    ])
    if (!managesAttendance(activeMember(caller))) throw appError('permission-denied', 'kioskManagersOnly')
    const pairingHash = (secret.data() as KioskSecret | undefined)?.pairingHash
    if (pairingHash) transaction.delete(pairingRef(db, pairingHash))
    transaction.delete(secretRef)
    transaction.delete(workspaceRef.collection('kiosks').doc(input.kioskId))
  })
}

/** Trades a pairing code for the tablet's key. The code works once, and has no signed-in user behind it. */
export async function pairKiosk(
  db: Firestore,
  typedCode: string,
  now: Date,
): Promise<{ token: string; kioskName: string; workspaceName: string }> {
  // People type it in lower case or with the dash it is shown with.
  const codeRef = pairingRef(db, sha256(typedCode.toUpperCase().replace(/[^A-Z0-9]/g, '')))
  const secret = randomBytes(32).toString('base64url')

  return db.runTransaction(async (transaction) => {
    const pairing = (await transaction.get(codeRef)).data()
    if (!pairing || (pairing.expiresAt as Timestamp).toMillis() <= now.getTime()) {
      throw appError('not-found', 'kioskCodeInvalid')
    }
    const { workspaceId, kioskId } = pairing as { workspaceId: string; kioskId: string }
    const workspaceRef = db.collection('workspaces').doc(workspaceId)
    const kioskRef = workspaceRef.collection('kiosks').doc(kioskId)
    const [workspace, kiosk] = await Promise.all([transaction.get(workspaceRef), transaction.get(kioskRef)])
    if (!workspace.exists || !kiosk.exists) throw appError('not-found', 'kioskCodeInvalid')

    transaction.update(secretsOf(workspaceRef).doc(`kiosk-${kioskId}`), {
      pairingHash: null,
      tokenHash: sha256(secret),
    })
    transaction.update(kioskRef, { codeExpiresAt: null, pairedAt: FieldValue.serverTimestamp() })
    transaction.delete(codeRef)
    return {
      token: `${workspaceId}.${kioskId}.${secret}`,
      kioskName: kiosk.data()?.name as string,
      workspaceName: workspace.data()?.name as string,
    }
  })
}

/** The parts of a tablet's key. Throws when it is not shaped like one. */
function parseToken(db: Firestore, token: string) {
  const [, workspaceId, kioskId, secret] = /^([\w-]{1,128})\.([\w-]{1,128})\.([\w-]{43})$/.exec(token) ?? []
  if (!workspaceId || !kioskId || !secret) throw appError('permission-denied', 'kioskDisconnected')
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  return {
    workspaceRef,
    kioskRef: workspaceRef.collection('kiosks').doc(kioskId),
    secretRef: secretsOf(workspaceRef).doc(`kiosk-${kioskId}`),
    tokenHash: sha256(secret),
  }
}

function assertConnected(kiosk: KioskSecret | undefined, tokenHash: string): asserts kiosk is KioskSecret {
  if (!kiosk?.tokenHash || !isSameHash(kiosk.tokenHash, tokenHash)) {
    throw appError('permission-denied', 'kioskDisconnected')
  }
}

/** The server's time, which the tablet's QR codes need, for a tablet that is still connected. */
export async function syncKiosk(db: Firestore, token: string, now: Date): Promise<{ now: number }> {
  const { secretRef, tokenHash } = parseToken(db, token)
  assertConnected((await secretRef.get()).data(), tokenHash)
  return { now: now.getTime() }
}

/**
 * Checks a code scanned from a tablet and returns the tablet. The tablet signs its codes with the hash of its key, the
 * one thing both sides know, so it can make them without asking the server.
 */
export async function checkKioskQr(
  db: Firestore,
  workspaceId: string,
  code: string,
  now: Date,
): Promise<DocumentReference> {
  const [, kioskId, stepText, signature] = /^([\w-]{1,128})\.(\d{1,12})\.([\w-]{22})$/.exec(code) ?? []
  const step = Number(stepText)
  if (!kioskId || !signature || !isKioskQrStepCurrent(step, now.getTime())) {
    throw appError('failed-precondition', 'kioskQrExpired')
  }
  const workspaceRef = db.collection('workspaces').doc(workspaceId)
  const secret = (await secretsOf(workspaceRef).doc(`kiosk-${kioskId}`).get()).data() as KioskSecret | undefined
  // The same answer for a disconnected tablet as for an old code.
  if (!secret?.tokenHash) throw appError('failed-precondition', 'kioskQrExpired')
  const expected = createHmac('sha256', Buffer.from(secret.tokenHash, 'hex'))
    .update(kioskQrMessage(workspaceId, kioskId, step))
    .digest('base64url')
    .slice(0, KIOSK_QR_SIGNATURE_LENGTH)
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) {
    throw appError('failed-precondition', 'kioskQrExpired')
  }
  return workspaceRef.collection('kiosks').doc(kioskId)
}

/** Clocks a signed-in member in or out with a code scanned from a tablet. */
export async function clockWithKioskQr(
  db: Firestore,
  input: { workspaceId: string; uid: string; code: string; direction: ClockDirection; timeZone: string },
  now: Date,
): Promise<ClockResult> {
  const { workspaceId, uid, code, direction, timeZone } = input
  const kioskRef = await checkKioskQr(db, workspaceId, code, now)
  const result = await clockAttendance(db, { workspaceId, uid, direction, source: 'kiosk-qr', timeZone }, now)
  await noteKioskUse(kioskRef)
  return result
}

/** Only for the list in the app: the shift is saved, so a kiosk removed meanwhile must not turn this into an error. */
async function noteKioskUse(kioskRef: DocumentReference): Promise<void> {
  await kioskRef.update({ lastUsedAt: FieldValue.serverTimestamp() }).catch(() => undefined)
}

type KioskCaller = { workspaceRef: DocumentReference; kioskRef: DocumentReference; uid: string }

/**
 * Checks the tablet's key and whose PIN was typed. Wrong PINs are counted in the same transaction that checks them, so
 * sending many at once cannot outrun the limit.
 */
async function checkPin(db: Firestore, token: string, pin: string, now: Date): Promise<KioskCaller> {
  const { workspaceRef, kioskRef, secretRef, tokenHash } = parseToken(db, token)
  const nowMs = now.getTime()

  // A wrong PIN must be returned, not thrown: throwing would undo the write that counts it.
  const result = await db.runTransaction(async (transaction) => {
    const kiosk = (await transaction.get(secretRef)).data() as KioskSecret | undefined
    assertConnected(kiosk, tokenHash)
    const waitMs = wrongPinWaitMs(kiosk.wrongPins, nowMs)
    if (waitMs > 0) {
      throw appError('resource-exhausted', 'kioskTooManyPins', { minutes: Math.ceil(waitMs / 60_000) })
    }
    const uid = await findPinOwner(transaction, workspaceRef, pin)
    if (!uid) transaction.update(secretRef, { wrongPins: addWrongPin(kiosk.wrongPins, nowMs) })
    return uid
  })
  if (!result) throw appError('not-found', 'kioskWrongPin')
  return { workspaceRef, kioskRef, uid: result }
}

export type KioskMember = {
  name: string
  /** When the running shift started, in epoch milliseconds, or null when not clocked in. */
  startAt: number | null
  /** The start of a shift that was never clocked out, which the next clock-in closes. */
  missedStartAt: number | null
}

/** Who typed this PIN and whether they are clocked in: the only thing a tablet can learn about a member. */
export async function identifyOnKiosk(
  db: Firestore,
  input: { token: string; pin: string },
  now: Date,
): Promise<KioskMember> {
  const { workspaceRef, uid } = await checkPin(db, input.token, input.pin, now)
  return db.runTransaction(
    async (transaction) => {
      const [member, open] = await Promise.all([
        transaction.get(workspaceRef.collection('members').doc(uid)),
        readOpenShift(transaction, workspaceRef, uid),
      ])
      const data = activeMember(member)
      if (!data) throw appError('not-found', 'kioskWrongPin')
      const missed = open !== null && isClockOutOverdue(open.startMs, now.getTime())
      return {
        name: nameOf(data, uid),
        startAt: open && !missed ? open.startMs : null,
        missedStartAt: open && missed ? open.startMs : null,
      }
    },
    { readOnly: true },
  )
}

/** Clocks in or out whoever typed this PIN. The PIN is checked again, so a name on the screen gives no access. */
export async function clockOnKiosk(
  db: Firestore,
  input: { token: string; pin: string; direction: ClockDirection; timeZone: string },
  now: Date,
): Promise<ClockResult> {
  const { workspaceRef, kioskRef, uid } = await checkPin(db, input.token, input.pin, now)
  const result = await clockAttendance(
    db,
    { workspaceId: workspaceRef.id, uid, direction: input.direction, source: 'kiosk', timeZone: input.timeZone },
    now,
  )
  await noteKioskUse(kioskRef)
  return result
}
