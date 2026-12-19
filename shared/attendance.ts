// Attendance rules shared by the web app and Cloud Functions. Pure: no Firebase, no i18n.

/**
 * How long a shift can stay open. After this the clock-out counts as forgotten: the shift gets no end time and no
 * hours, rather than a made-up end. Not midnight, so a night shift is one shift.
 */
export const MAX_OPEN_SHIFT_MS = 16 * 60 * 60 * 1000

/** The longest shift a correction can make, and how far it can move a start: it fixes a shift, not adds another day. */
export const MAX_CORRECTED_SHIFT_MS = 24 * 60 * 60 * 1000
export const MAX_START_MOVE_MS = 24 * 60 * 60 * 1000

/** The longest reason for a correction. */
export const MAX_REASON_LENGTH = 500

/** A kiosk PIN is this many digits, generated so that no two members of a workspace share one. */
export const PIN_LENGTH = 6

/** The code that connects a tablet. Without characters that look alike: 0 and O, 1, I and L. */
export const PAIRING_CODE_LENGTH = 8
export const PAIRING_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
export const PAIRING_CODE_TTL_MS = 15 * 60 * 1000

export const MAX_KIOSKS = 20
export const MAX_KIOSK_NAME_LENGTH = 60

/** How a signed-in member clocked in or out, as their browser reports it. */
export type BrowserClockSource = 'app' | 'printed-qr'
/** How a member clocked in or out. `kiosk` is set by the server, after it checked the tablet and the PIN. */
export type ClockSource = BrowserClockSource | 'kiosk'
/** Where a shift's start came from. `correction` is a time set by an owner or manager. */
export type ShiftStartSource = ClockSource | 'correction'
/** Where a shift's end came from. `removed` ends the shift of someone removed from the workspace. */
export type ShiftEndSource = ShiftStartSource | 'removed'

export const BROWSER_CLOCK_SOURCES: readonly BrowserClockSource[] = ['app', 'printed-qr']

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
