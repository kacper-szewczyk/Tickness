// @vitest-environment jsdom
import { ThemeProvider } from '@mui/material/styles'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AttendanceCorrectionDialog } from '../../src/AttendanceCorrectionDialog'
import type { Shift } from '../../src/lib/attendance'
import { PALETTES } from '../../src/palettes'
import { createAppTheme } from '../../src/theme'

const mocks = vi.hoisted(() => ({ correctAttendance: vi.fn() }))
vi.mock('../../src/lib/attendance', () => ({ correctAttendance: mocks.correctAttendance }))

// With seconds, which the fields do not show.
const START = new Date(2026, 2, 2, 8, 0, 42).getTime()
const onSaved = vi.fn()

function renderDialog(overrides: Partial<Shift> = {}) {
  const shift: Shift = {
    id: 's1',
    uid: 'ada',
    userDisplayName: 'Ada',
    startMs: START,
    startSource: 'app',
    endMs: null,
    endSource: null,
    missingClockOut: true,
    corrected: false,
    ...overrides,
  }
  render(
    <ThemeProvider theme={createAppTheme(PALETTES.forest)}>
      <AttendanceCorrectionDialog workspaceId="ws" shift={shift} onClose={() => {}} onSaved={onSaved} />
    </ThemeProvider>,
  )
  return shift
}

const field = (name: string) => screen.getByTestId<HTMLInputElement>(`attendance-correct-${name}`)

beforeEach(() => {
  mocks.correctAttendance.mockReset()
  onSaved.mockReset()
})
afterEach(cleanup)

describe('AttendanceCorrectionDialog', () => {
  it('needs a reason, and keeps the exact start when only the end is entered', async () => {
    mocks.correctAttendance.mockResolvedValue(undefined)
    const shift = renderDialog()
    expect(field('end').required).toBe(true)
    fireEvent.change(field('end'), { target: { value: '2026-03-02T16:30' } })
    await userEvent.type(field('reason'), '  ')
    expect(field('save').disabled).toBe(true)
    await userEvent.type(field('reason'), 'Forgot')
    await userEvent.click(field('save'))
    expect(mocks.correctAttendance).toHaveBeenCalledExactlyOnceWith(
      'ws',
      shift,
      { startMs: START, endMs: new Date(2026, 2, 2, 16, 30).getTime() },
      '  Forgot',
    )
    expect(onSaved).toHaveBeenCalledOnce()
  })

  it('lets a running shift stay without an end', () => {
    renderDialog({ startMs: Date.now() - 60_000, missingClockOut: false })
    expect(field('end').required).toBe(false)
  })

  it('stays open and shows why a correction was refused', async () => {
    mocks.correctAttendance.mockRejectedValue(new Error('overlap'))
    renderDialog({ endMs: START + 3_600_000 })
    await userEvent.type(field('reason'), 'Typo')
    await userEvent.click(field('save'))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(onSaved).not.toHaveBeenCalled()
    expect(field('save').disabled).toBe(false)
  })
})
