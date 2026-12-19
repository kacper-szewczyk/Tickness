// Attendance rules shared by the web app and Cloud Functions. Pure: no Firebase, no i18n.

/**
 * How long a shift can stay open. After this the clock-out counts as forgotten: the shift gets no end time and no
 * hours, rather than a made-up end. Not midnight, so a night shift is one shift.
 */
export const MAX_OPEN_SHIFT_MS = 16 * 60 * 60 * 1000

/** How a member clocked in or out. `removed` ends the shift of someone removed from the workspace. */
export type ClockSource = 'app' | 'printed-qr'
export type ClockOutSource = ClockSource | 'removed'

export const CLOCK_SOURCES: readonly ClockSource[] = ['app', 'printed-qr']

/** Whether a shift that started at `startMs` and has no end is too old to still be running. */
export function isClockOutOverdue(startMs: number, nowMs: number): boolean {
  return nowMs - startMs >= MAX_OPEN_SHIFT_MS
}

export type ShiftStatus = 'open' | 'ended' | 'missing-clock-out'

type ShiftTimes = { startMs: number; endMs: number | null; missingClockOut: boolean }

/** The state of a shift at `nowMs`. A forgotten clock-out is derived from the start, so no scheduled job is needed. */
export function shiftStatus(shift: ShiftTimes, nowMs: number): ShiftStatus {
  if (shift.endMs !== null) return 'ended'
  return shift.missingClockOut || isClockOutOverdue(shift.startMs, nowMs) ? 'missing-clock-out' : 'open'
}

/** The time worked in a shift: up to now while it is open, and none when the clock-out is missing. */
export function shiftMillis(shift: ShiftTimes, nowMs: number): number {
  const status = shiftStatus(shift, nowMs)
  if (status === 'missing-clock-out') return 0
  return Math.max(0, (shift.endMs ?? nowMs) - shift.startMs)
}
