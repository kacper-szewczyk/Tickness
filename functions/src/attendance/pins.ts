import { createHmac, randomBytes, randomInt } from 'node:crypto'
import {
  FieldValue,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore'
import { PIN_LENGTH } from '../../../shared/attendance'
import { appError } from '../errors'

/**
 * PINs are never stored. `attendanceSecrets`, which no client can read, holds an HMAC of each:
 * - `pinKey`: the workspace's random HMAC key
 * - `pin-<hash>`: whose PIN it is, which also keeps PINs unique in the workspace
 * - `member-<uid>`: the hash of a member's PIN, to delete it when it is replaced
 *
 * `attendancePins/{uid}` says only that the member has a PIN, and who set it when.
 */
const MAX_PIN_TRIES = 20

export function secretsOf(workspaceRef: DocumentReference) {
  return workspaceRef.collection('attendanceSecrets')
}

function hashPin(key: string, pin: string): string {
  return createHmac('sha256', Buffer.from(key, 'hex')).update(pin).digest('hex')
}

function randomPin(): string {
  return String(randomInt(10 ** PIN_LENGTH)).padStart(PIN_LENGTH, '0')
}

/** An active member's data, or null. */
export function activeMember(snapshot: DocumentSnapshot): Record<string, unknown> | null {
  const data = snapshot.data()
  return data && data.status !== 'removed' ? data : null
}

export function managesAttendance(member: Record<string, unknown> | null): boolean {
  return member?.role === 'owner' || member?.role === 'manager'
}

export function nameOf(member: Record<string, unknown>, fallback: string): string {
  const name = [member.displayName, member.email].find(
    (value): value is string => typeof value === 'string' && value.trim() !== '',
  )
  return (name ?? fallback).trim().slice(0, 80)
}

/**
 * Gives a member a new PIN, which replaces their old one, and returns it: the only time it is known. Owners and
 * managers can do this for everyone, and members for themselves.
 */
export async function setPin(
  db: Firestore,
  input: { workspaceId: string; uid: string; memberUid: string },
  generate: () => string = randomPin,
): Promise<string> {
  const workspaceRef = db.collection('workspaces').doc(input.workspaceId)
  const members = workspaceRef.collection('members')
  const secrets = secretsOf(workspaceRef)
  const keyRef = secrets.doc('pinKey')
  const memberPinRef = secrets.doc(`member-${input.memberUid}`)

  return db.runTransaction(async (transaction) => {
    const [caller, member, storedKey, memberPin] = await Promise.all([
      transaction.get(members.doc(input.uid)),
      transaction.get(members.doc(input.memberUid)),
      transaction.get(keyRef),
      transaction.get(memberPinRef),
    ])
    const callerData = activeMember(caller)
    if (!callerData) throw appError('permission-denied', 'notWorkspaceMember')
    if (input.memberUid !== input.uid && !managesAttendance(callerData)) {
      throw appError('permission-denied', 'kioskManagersOnly')
    }
    if (!activeMember(member)) throw appError('not-found', 'memberNotFound')

    const key = (storedKey.data()?.key as string | undefined) ?? randomBytes(32).toString('hex')
    // A taken PIN is skipped silently: saying so would tell the caller that it is someone's.
    for (let tries = 0; tries < MAX_PIN_TRIES; tries += 1) {
      const pin = generate()
      const pinHash = hashPin(key, pin)
      const pinRef = secrets.doc(`pin-${pinHash}`)
      if ((await transaction.get(pinRef)).exists) continue

      if (!storedKey.exists) transaction.create(keyRef, { key })
      const oldHash: unknown = memberPin.data()?.pinHash
      if (typeof oldHash === 'string') transaction.delete(secrets.doc(`pin-${oldHash}`))
      transaction.create(pinRef, { uid: input.memberUid })
      transaction.set(memberPinRef, { pinHash })
      transaction.set(workspaceRef.collection('attendancePins').doc(input.memberUid), {
        uid: input.memberUid,
        setBy: input.uid,
        setByName: nameOf(callerData, input.uid),
        setAt: FieldValue.serverTimestamp(),
      })
      return pin
    }
    throw appError('resource-exhausted', 'kioskNoFreePin')
  })
}

/** The documents that make up a member's PIN, to delete with the member. Call it before the first write. */
export async function readPinDocuments(
  transaction: Transaction,
  workspaceRef: DocumentReference,
  uid: string,
): Promise<DocumentReference[]> {
  const memberPin = await transaction.get(secretsOf(workspaceRef).doc(`member-${uid}`))
  const pinHash: unknown = memberPin.data()?.pinHash
  if (typeof pinHash !== 'string') return []
  return [
    memberPin.ref,
    secretsOf(workspaceRef).doc(`pin-${pinHash}`),
    workspaceRef.collection('attendancePins').doc(uid),
  ]
}

/** Whose PIN this is, or null. */
export async function findPinOwner(
  transaction: Transaction,
  workspaceRef: DocumentReference,
  pin: string,
): Promise<string | null> {
  const key: unknown = (await transaction.get(secretsOf(workspaceRef).doc('pinKey'))).data()?.key
  if (typeof key !== 'string') return null
  const owner = await transaction.get(secretsOf(workspaceRef).doc(`pin-${hashPin(key, pin)}`))
  return (owner.data()?.uid as string | undefined) ?? null
}
