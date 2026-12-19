import { encode } from 'uqr'
import { describe, expect, it, vi } from 'vitest'
import { MAX_OPEN_SHIFT_MS, shiftMillis, shiftStatus } from '../../shared/attendance'
import { type Shift, shiftsByDay, totalsByPerson } from '../../src/lib/attendance'
import { clockUrl, qrPath, withoutClockLink } from '../../src/lib/clockLink'
import { localDayString } from '../../src/lib/dates'

vi.mock('../../src/lib/firebase', () => ({ db: {}, callFunction: vi.fn() }))

const HOUR = 60 * 60 * 1000
const START = new Date(2026, 2, 2, 9).getTime()

function shift(overrides: Partial<Shift> = {}): Shift {
  return {
    id: 's1',
    uid: 'ada',
    userDisplayName: 'Ada',
    startMs: START,
    startSource: 'app',
    endMs: START + 8 * HOUR,
    endSource: 'app',
    missingClockOut: false,
    corrected: false,
    ...overrides,
  }
}

describe('shift status and time', () => {
  it('counts an ended shift, and an open one up to now', () => {
    expect(shiftStatus(shift(), START)).toBe('ended')
    expect(shiftMillis(shift(), START)).toBe(8 * HOUR)
    const open = shift({ endMs: null })
    expect(shiftStatus(open, START + HOUR)).toBe('open')
    expect(shiftMillis(open, START + HOUR)).toBe(HOUR)
  })

  it('gives a shift with no clock-out after 16 hours no time', () => {
    const open = shift({ endMs: null })
    expect(shiftStatus(open, START + MAX_OPEN_SHIFT_MS - 1)).toBe('open')
    expect(shiftStatus(open, START + MAX_OPEN_SHIFT_MS)).toBe('missing-clock-out')
    expect(shiftMillis(open, START + MAX_OPEN_SHIFT_MS)).toBe(0)
    expect(shiftStatus(shift({ endMs: null, missingClockOut: true }), START + HOUR)).toBe('missing-clock-out')
  })

  it('is never negative when the browser clock is behind the server', () => {
    expect(shiftMillis(shift({ endMs: null }), START - 1000)).toBe(0)
  })
})

describe('attendance totals', () => {
  it('adds up each person, by name, and counts missing clock-outs', () => {
    const shifts = [
      shift({ id: 'z', uid: 'zoe', userDisplayName: 'Zoe', endMs: null, missingClockOut: true }),
      shift(),
      shift({ id: 's2', startMs: START + 9 * HOUR, endMs: START + 10 * HOUR }),
    ]
    expect(totalsByPerson(shifts, START)).toEqual([
      { uid: 'ada', name: 'Ada', millis: 9 * HOUR, missing: 0 },
      { uid: 'zoe', name: 'Zoe', millis: 0, missing: 1 },
    ])
  })

  it('groups a night shift under the day it started', () => {
    const night = shift({ startMs: new Date(2026, 2, 2, 22).getTime(), endMs: new Date(2026, 2, 3, 6).getTime() })
    expect(shiftsByDay([night])).toEqual([[localDayString(new Date(2026, 2, 2)), [night]]])
  })
})

describe('the printed QR link', () => {
  it('opens the workspace clock and is removed without touching other parameters', () => {
    expect(clockUrl('https://time.example.com', 'ws1')).toBe('https://time.example.com/?clock=ws1')
    expect(withoutClockLink('https://time.example.com/?clock=ws1&a=b#x')).toBe('https://time.example.com/?a=b#x')
  })

  it('draws one square per dark module', () => {
    expect(
      qrPath([
        [true, false],
        [false, true],
      ]),
    ).toBe('M0 0h1v1h-1zM1 1h1v1h-1z')
    const { data, size } = encode('https://time.example.com/?clock=ws1', { ecc: 'M', border: 4 })
    expect(data).toHaveLength(size)
    expect(data.slice(0, 4).flat()).not.toContain(true)
  })
})
