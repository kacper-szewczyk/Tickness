// The limit on wrong PINs at one kiosk. Pure, so it is tested without the emulators.
//
// A kiosk starts with 10 wrong PINs and earns one back every 10 minutes: at most 154 guesses in a day among a million
// PINs. A correct PIN does not reset it, or anyone with a PIN of their own could keep guessing other people's.

const MAX_WRONG_PINS = 10
const REFILL_MS = 10 * 60 * 1000

/** How many wrong PINs count against the kiosk, as of `atMs`. The count falls with time, so it can be a fraction. */
export type WrongPins = { count: number; atMs: number }

function currentCount(wrong: WrongPins | null | undefined, nowMs: number): number {
  if (!wrong) return 0
  // Two servers' clocks can differ a little, so time never counts backwards.
  return Math.max(0, wrong.count - Math.max(0, nowMs - wrong.atMs) / REFILL_MS)
}

/** How long until the kiosk accepts a PIN again: 0 when it does now. */
export function wrongPinWaitMs(wrong: WrongPins | null | undefined, nowMs: number): number {
  return Math.max(0, Math.ceil((currentCount(wrong, nowMs) - (MAX_WRONG_PINS - 1)) * REFILL_MS))
}

export function addWrongPin(wrong: WrongPins | null | undefined, nowMs: number): WrongPins {
  return { count: currentCount(wrong, nowMs) + 1, atMs: Math.max(nowMs, wrong?.atMs ?? 0) }
}
