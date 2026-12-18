import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore'
import { isClockOutOverdue, MAX_CORRECTED_SHIFT_MS, MAX_START_MOVE_MS } from '../../../shared/attendance'
import { appError } from '../errors'

const HOUR_MS = 60 * 60 * 1000

/** A shift's times in epoch milliseconds. A null end is a running shift or a missing clock-out. */
export type ShiftTimes = { startMs: number; endMs: number | null }

export type CorrectionInput = {
  workspaceId: string
  shiftId: string
  /** The owner or manager who makes the correction. */
  uid: string
  /** The times the corrector saw, so a correction never overwrites a change they did not see. */
  from: ShiftTimes
  to: ShiftTimes
  reason: string
}

function endMillis(value: unknown): number | null {
  return value instanceof Timestamp ? value.toMillis() : null
}

/** Checks everything about the new times that needs no other shift. */
function checkTimes({ startMs, endMs }: ShiftTimes, from: ShiftTimes, running: boolean, nowMs: number): void {
  if (startMs === from.startMs && endMs === from.endMs) throw appError('invalid-argument', 'attendanceNothingChanged')
  if (startMs > nowMs || (endMs !== null && endMs > nowMs)) throw appError('invalid-argument', 'attendanceInFuture')
  if (Math.abs(startMs - from.startMs) > MAX_START_MOVE_MS) {
    throw appError('invalid-argument', 'attendanceMovedTooFar', { max: MAX_START_MOVE_MS / HOUR_MS })
  }
  if (endMs === null) {
    // Only a shift that is still running may stay without an end.
    if (!running || isClockOutOverdue(startMs, nowMs)) throw appError('invalid-argument', 'attendanceEndRequired')
    return
  }
  if (endMs <= startMs) throw appError('invalid-argument', 'attendanceEndBeforeStart')
  if (endMs - startMs > MAX_CORRECTED_SHIFT_MS) {
    throw appError('invalid-argument', 'attendanceTooLong', { max: MAX_CORRECTED_SHIFT_MS / HOUR_MS })
  }
}

/**
 * Changes a shift's times for an owner or manager and records the old and new times with the reason under the shift,
 * in one transaction, so no correction is ever saved without its record. Giving a running shift an end also clocks the
 * member out. Works while attendance is off too, as recorded shifts are kept.
 */
export async function correctAttendance(db: Firestore, input: CorrectionInput, now: Date): Promise<void> {
  const workspaceRef = db.collection('workspaces').doc(input.workspaceId)
  const shiftsRef = workspaceRef.collection('attendance')
  const shiftRef = shiftsRef.doc(input.shiftId)
  const nowMs = now.getTime()
  const { from, to } = input

  await db.runTransaction(async (transaction) => {
    const [caller, shift] = await Promise.all([
      transaction.get(workspaceRef.collection('members').doc(input.uid)),
      transaction.get(shiftRef),
    ])
    const callerData = caller.data()
    if (
      !callerData ||
      callerData.status === 'removed' ||
      (callerData.role !== 'owner' && callerData.role !== 'manager')
    ) {
      throw appError('permission-denied', 'attendanceManagersOnly')
    }
    const data = shift.data()
    if (!data) throw appError('not-found', 'attendanceShiftNotFound')
    const uid = data.uid as string
    if ((data.startAt as Timestamp).toMillis() !== from.startMs || endMillis(data.endAt) !== from.endMs) {
      throw appError('aborted', 'attendanceShiftChanged')
    }

    const stateRef = workspaceRef.collection('attendanceState').doc(uid)
    const running = (await transaction.get(stateRef)).data()?.shiftId === shift.id
    checkTimes(to, from, running, nowMs)

    // No shift is longer than MAX_CORRECTED_SHIFT_MS, so one that overlaps cannot have started before this window.
    const nearby = await transaction.get(
      shiftsRef
        .where('uid', '==', uid)
        .where('startAt', '>', Timestamp.fromMillis(to.startMs - MAX_CORRECTED_SHIFT_MS))
        .where('startAt', '<', Timestamp.fromMillis(to.endMs ?? nowMs))
        .orderBy('startAt', 'desc'),
    )
    const overlaps = nearby.docs.some((item) => {
      if (item.id === shift.id) return false
      const other = item.data()
      const otherStart = (other.startAt as Timestamp).toMillis()
      const missing = other.missingClockOut === true || isClockOutOverdue(otherStart, nowMs)
      // A missing clock-out has no length, but its start still cannot fall inside another shift.
      const otherEnd = endMillis(other.endAt) ?? (missing ? otherStart : Infinity)
      return otherEnd > to.startMs
    })
    if (overlaps) throw appError('failed-precondition', 'attendanceOverlap')

    const toStartAt = Timestamp.fromMillis(to.startMs)
    const toEndAt = to.endMs === null ? null : Timestamp.fromMillis(to.endMs)
    const name = [callerData.displayName, callerData.email].find(
      (value): value is string => typeof value === 'string' && value.trim() !== '',
    )
    transaction.create(shiftRef.collection('changes').doc(), {
      changedBy: input.uid,
      changedByName: (name ?? input.uid).trim().slice(0, 80),
      reason: input.reason,
      fromStartAt: data.startAt,
      fromStartSource: data.startSource,
      fromEndAt: data.endAt,
      fromEndSource: data.endSource,
      toStartAt,
      toEndAt,
      createdAt: FieldValue.serverTimestamp(),
    })
    transaction.update(shiftRef, {
      ...(to.startMs === from.startMs ? {} : { startAt: toStartAt, startSource: 'correction' }),
      ...(to.endMs === from.endMs
        ? {}
        : {
            endAt: toEndAt,
            endSource: 'correction',
            endTimeZone: data.endTimeZone ?? data.startTimeZone,
            missingClockOut: false,
          }),
      correctedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })
    if (running) {
      if (to.endMs === null) transaction.update(stateRef, { startAt: toStartAt })
      else transaction.delete(stateRef)
    }
  })
}
