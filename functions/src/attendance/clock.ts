import {
  FieldValue,
  Timestamp,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore'
import { type ClockOutSource, type ClockSource, isClockOutOverdue } from '../../../shared/attendance'
import { appError } from '../errors'

export type ClockDirection = 'in' | 'out'

export type ClockInput = {
  workspaceId: string
  uid: string
  /** What the member asked for, never a toggle, so a double tap or a retry cannot reverse itself. */
  direction: ClockDirection
  source: ClockSource
  timeZone: string
}

export type ClockResult = {
  /** `missed`: the shift had been open too long to end now, so it was closed without an end time. */
  status: 'in' | 'out' | 'missed'
  /** False when the member was already clocked in or out, and nothing was written. */
  changed: boolean
  /** The start of the running or just ended shift, in epoch milliseconds. */
  startAt: number | null
  endAt: number | null
  /** The start of an earlier shift that this clock-in closed without an end time. */
  missedStartAt: number | null
}

type OpenShift = { stateRef: DocumentReference; shiftRef: DocumentReference; startMs: number }

function openShiftFrom(workspaceRef: DocumentReference, state: DocumentSnapshot): OpenShift | null {
  const shiftId: unknown = state.data()?.shiftId
  const startAt: unknown = state.data()?.startAt
  if (typeof shiftId !== 'string' || !shiftId || !(startAt instanceof Timestamp)) return null
  return {
    stateRef: state.ref,
    shiftRef: workspaceRef.collection('attendance').doc(shiftId),
    startMs: startAt.toMillis(),
  }
}

/** Reads the member's running shift. Call it before the transaction's first write. */
export async function readOpenShift(
  transaction: Transaction,
  workspaceRef: DocumentReference,
  uid: string,
): Promise<OpenShift | null> {
  return openShiftFrom(workspaceRef, await transaction.get(workspaceRef.collection('attendanceState').doc(uid)))
}

/**
 * Closes a running shift at `nowMs`. One open for too long gets no end time and is marked as missing its clock-out.
 * Returns the end, or null for a missed one.
 */
export function closeShift(
  transaction: Transaction,
  shift: OpenShift,
  end: { nowMs: number; source: ClockOutSource; timeZone: string | null },
): number | null {
  const missed = isClockOutOverdue(shift.startMs, end.nowMs)
  // Two servers' clocks can differ a little, so a quick clock-out never ends before its start.
  const endMs = missed ? null : Math.max(end.nowMs, shift.startMs)
  transaction.update(shift.shiftRef, {
    ...(endMs === null
      ? { missingClockOut: true }
      : { endAt: Timestamp.fromMillis(endMs), endSource: end.source, endTimeZone: end.timeZone }),
    updatedAt: FieldValue.serverTimestamp(),
  })
  transaction.delete(shift.stateRef)
  return endMs
}

/**
 * Clocks a member in or out. `attendanceState/{uid}` names the running shift, so two devices tapping at the same time
 * contend on one document and only one shift opens. Clocking out still works after the owner turns attendance off.
 */
export async function clockAttendance(db: Firestore, input: ClockInput, now: Date): Promise<ClockResult> {
  const workspaceRef = db.collection('workspaces').doc(input.workspaceId)
  const nowMs = now.getTime()

  return db.runTransaction(async (transaction): Promise<ClockResult> => {
    const [workspace, member, open] = await Promise.all([
      transaction.get(workspaceRef),
      transaction.get(workspaceRef.collection('members').doc(input.uid)),
      readOpenShift(transaction, workspaceRef, input.uid),
    ])
    const memberData = member.data()
    if (!workspace.exists || !memberData || memberData.status === 'removed') {
      throw appError('permission-denied', 'notWorkspaceMember')
    }

    if (input.direction === 'out') {
      if (!open) return { status: 'out', changed: false, startAt: null, endAt: null, missedStartAt: null }
      const endAt = closeShift(transaction, open, { nowMs, source: input.source, timeZone: input.timeZone })
      return {
        status: endAt === null ? 'missed' : 'out',
        changed: true,
        startAt: open.startMs,
        endAt,
        missedStartAt: null,
      }
    }

    if (workspace.data()?.attendanceEnabled !== true) throw appError('failed-precondition', 'attendanceOff')
    if (open && !isClockOutOverdue(open.startMs, nowMs)) {
      return { status: 'in', changed: false, startAt: open.startMs, endAt: null, missedStartAt: null }
    }

    const name = [memberData.displayName, memberData.email].find(
      (value): value is string => typeof value === 'string' && value.trim() !== '',
    )
    const shiftRef = workspaceRef.collection('attendance').doc()
    const startAt = Timestamp.fromMillis(nowMs)
    if (open) closeShift(transaction, open, { nowMs, source: input.source, timeZone: input.timeZone })
    transaction.create(shiftRef, {
      uid: input.uid,
      userDisplayName: (name ?? input.uid).trim().slice(0, 80),
      startAt,
      startTimeZone: input.timeZone,
      startSource: input.source,
      endAt: null,
      endTimeZone: null,
      endSource: null,
      missingClockOut: false,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.set(workspaceRef.collection('attendanceState').doc(input.uid), { shiftId: shiftRef.id, startAt })
    return { status: 'in', changed: true, startAt: nowMs, endAt: null, missedStartAt: open?.startMs ?? null }
  })
}
