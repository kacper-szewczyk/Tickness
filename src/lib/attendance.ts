import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  Timestamp,
  where,
  type QueryConstraint,
  type Unsubscribe,
} from 'firebase/firestore'
import {
  type BrowserClockSource,
  shiftMillis,
  type ShiftEndSource,
  type ShiftStartSource,
  shiftStatus,
} from '../../shared/attendance'
import { localDayBounds, localDayString, shiftDayString } from './dates'
import { callFunction, db } from './firebase'

/** One stretch between clocking in and out, with times in epoch milliseconds. */
export type Shift = {
  id: string
  uid: string
  userDisplayName: string
  startMs: number
  startSource: ShiftStartSource
  /** Null while the shift is running, and for good when the member forgot to clock out. */
  endMs: number | null
  endSource: ShiftEndSource | null
  missingClockOut: boolean
  /** Whether an owner or manager changed the times; `loadShiftChanges` has the details. */
  corrected: boolean
}

/** Follows when the member's running shift started, or null when they are not clocked in. */
export function subscribeToOpenShift(
  workspaceId: string,
  uid: string,
  onChange: (startMs: number | null) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    doc(db, 'workspaces', workspaceId, 'attendanceState', uid),
    (snapshot) => {
      const startAt: unknown = snapshot.data()?.startAt
      onChange(startAt instanceof Timestamp ? startAt.toMillis() : null)
    },
    onError,
  )
}

/** Follows the shifts that start in the week from `weekStart`. Members must pass their own `uid`. */
export function subscribeToWeekShifts(
  workspaceId: string,
  uid: string | null,
  weekStart: string,
  onChange: (shifts: Shift[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  const [start] = localDayBounds(weekStart)
  const [end] = localDayBounds(shiftDayString(weekStart, 7))
  const filters: QueryConstraint[] = [
    ...(uid === null ? [] : [where('uid', '==', uid)]),
    where('startAt', '>=', Timestamp.fromDate(start)),
    where('startAt', '<', Timestamp.fromDate(end)),
    orderBy('startAt', 'desc'),
  ]
  return onSnapshot(
    query(collection(db, 'workspaces', workspaceId, 'attendance'), ...filters),
    (snapshot) =>
      onChange(
        snapshot.docs.map((item) => {
          const data = item.data()
          return {
            id: item.id,
            uid: data.uid as string,
            userDisplayName: data.userDisplayName as string,
            startMs: (data.startAt as Timestamp).toMillis(),
            startSource: data.startSource as ShiftStartSource,
            endMs: data.endAt instanceof Timestamp ? data.endAt.toMillis() : null,
            endSource: (data.endSource ?? null) as ShiftEndSource | null,
            missingClockOut: data.missingClockOut === true,
            corrected: data.correctedAt != null,
          }
        }),
      ),
    onError,
  )
}

export type ClockDirection = 'in' | 'out'

export type ClockResult = {
  status: 'in' | 'out' | 'missed'
  changed: boolean
  startAt: number | null
  endAt: number | null
  missedStartAt: number | null
}

/** How the member clocks in: where they tapped, or the code they scanned from a tablet. */
export type ClockVia = BrowserClockSource | { kioskCode: string }

export async function clockAttendance(
  workspaceId: string,
  direction: ClockDirection,
  via: ClockVia,
): Promise<ClockResult> {
  return callFunction<
    {
      workspaceId: string
      direction: ClockDirection
      source?: BrowserClockSource
      kioskCode?: string
      timezone: string
    },
    ClockResult
  >('clockAttendance', {
    workspaceId,
    direction,
    ...(typeof via === 'string' ? { source: via } : via),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  })
}

/** Owners and managers only. `shift` holds the times they saw, so a correction never overwrites a newer change. */
export async function correctAttendance(
  workspaceId: string,
  shift: Shift,
  times: { startMs: number; endMs: number | null },
  reason: string,
): Promise<void> {
  await callFunction<Record<string, string | number | null>, unknown>('correctAttendance', {
    workspaceId,
    shiftId: shift.id,
    fromStartAt: shift.startMs,
    fromEndAt: shift.endMs,
    startAt: times.startMs,
    endAt: times.endMs,
    reason,
  })
}

/** One correction of a shift, with times in epoch milliseconds. */
export type ShiftChange = {
  id: string
  changedByName: string
  reason: string
  createdMs: number
  fromStartMs: number
  fromEndMs: number | null
  toStartMs: number
  toEndMs: number | null
}

/** A shift's corrections, newest first. */
export async function loadShiftChanges(workspaceId: string, shiftId: string): Promise<ShiftChange[]> {
  const changes = collection(db, 'workspaces', workspaceId, 'attendance', shiftId, 'changes')
  const snapshot = await getDocs(query(changes, orderBy('createdAt', 'desc')))
  return snapshot.docs.map((item) => {
    const data = item.data()
    return {
      id: item.id,
      changedByName: data.changedByName as string,
      reason: data.reason as string,
      createdMs: (data.createdAt as Timestamp).toMillis(),
      fromStartMs: (data.fromStartAt as Timestamp).toMillis(),
      fromEndMs: (data.fromEndAt as Timestamp | null)?.toMillis() ?? null,
      toStartMs: (data.toStartAt as Timestamp).toMillis(),
      toEndMs: (data.toEndAt as Timestamp | null)?.toMillis() ?? null,
    }
  })
}

/** Owner-only. */
export async function saveAttendanceSettings(workspaceId: string, enabled: boolean): Promise<void> {
  await callFunction<{ workspaceId: string; enabled: boolean }, unknown>('saveAttendanceSettings', {
    workspaceId,
    enabled,
  })
}

export type PersonTotal = { uid: string; name: string; millis: number; missing: number }

/** Each person's worked time and forgotten clock-outs, by name. */
export function totalsByPerson(shifts: readonly Shift[], nowMs: number): PersonTotal[] {
  const totals = new Map<string, PersonTotal>()
  for (const shift of shifts) {
    const total = totals.get(shift.uid) ?? { uid: shift.uid, name: shift.userDisplayName, millis: 0, missing: 0 }
    total.millis += shiftMillis(shift, nowMs)
    if (shiftStatus(shift, nowMs) === 'missing-clock-out') total.missing += 1
    totals.set(shift.uid, total)
  }
  return [...totals.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Shifts grouped by the local day they started, keeping their order. */
export function shiftsByDay(shifts: readonly Shift[]): [day: string, shifts: Shift[]][] {
  const days = new Map<string, Shift[]>()
  for (const shift of shifts) {
    const day = localDayString(new Date(shift.startMs))
    days.set(day, [...(days.get(day) ?? []), shift])
  }
  return [...days]
}
