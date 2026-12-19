import { describe, expect, it } from 'vitest'
import { addWrongPin, type WrongPins, wrongPinWaitMs } from '../../functions/src/attendance/wrongPins'

const MINUTE = 60_000

function afterWrongPins(count: number, nowMs: number): WrongPins | null {
  let wrong: WrongPins | null = null
  for (let index = 0; index < count; index += 1) wrong = addWrongPin(wrong, nowMs)
  return wrong
}

describe('the limit on wrong kiosk PINs', () => {
  it('allows ten, then one more every ten minutes', () => {
    expect(wrongPinWaitMs(null, 0)).toBe(0)
    expect(wrongPinWaitMs(afterWrongPins(9, 0), 0)).toBe(0)
    const locked = afterWrongPins(10, 0)
    expect(wrongPinWaitMs(locked, 0)).toBe(10 * MINUTE)
    expect(wrongPinWaitMs(locked, 4 * MINUTE)).toBe(6 * MINUTE)
    expect(wrongPinWaitMs(locked, 10 * MINUTE)).toBe(0)
    expect(wrongPinWaitMs(addWrongPin(locked, 10 * MINUTE), 10 * MINUTE)).toBe(10 * MINUTE)
  })

  it('forgets everything after a quiet while', () => {
    const later = 200 * MINUTE
    expect(addWrongPin(afterWrongPins(10, 0), later)).toEqual({ count: 1, atMs: later })
  })

  it('allows at most 154 guesses in a day', () => {
    let wrong: WrongPins | null = null
    let guesses = 0
    for (let now = 0; now < 24 * 60 * MINUTE; now += MINUTE / 2) {
      while (wrongPinWaitMs(wrong, now) === 0) {
        wrong = addWrongPin(wrong, now)
        guesses += 1
      }
    }
    expect(guesses).toBeLessThanOrEqual(154)
  })

  it('does not refill when a server’s clock is behind', () => {
    const locked = afterWrongPins(10, 5 * MINUTE)
    expect(wrongPinWaitMs(locked, 0)).toBe(10 * MINUTE)
  })
})
