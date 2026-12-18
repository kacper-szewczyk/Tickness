// @vitest-environment jsdom
import { ThemeProvider } from '@mui/material/styles'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClockBar } from '../../src/ClockBar'
import { PALETTES } from '../../src/palettes'
import { createAppTheme } from '../../src/theme'

const mocks = vi.hoisted(() => ({ emit: (() => {}) as (startMs: number | null) => void, clockAttendance: vi.fn() }))

vi.mock('../../src/lib/attendance', () => ({
  subscribeToOpenShift: (_w: string, _u: string, onChange: (startMs: number | null) => void) => {
    mocks.emit = onChange
    return () => {}
  },
  clockAttendance: mocks.clockAttendance,
}))

const HOUR = 60 * 60 * 1000

function renderBar(openSince: number | null, enabled = true) {
  render(
    <ThemeProvider theme={createAppTheme(PALETTES.forest)}>
      <ClockBar workspaceId="ws" userId="ada" enabled={enabled} />
    </ThemeProvider>,
  )
  act(() => mocks.emit(openSince))
}

beforeEach(() => {
  mocks.clockAttendance.mockReset()
})
afterEach(cleanup)

describe('ClockBar', () => {
  it('clocks in, then offers to clock out', async () => {
    const startAt = Date.now()
    mocks.clockAttendance.mockResolvedValue({ status: 'in', changed: true, startAt, endAt: null, missedStartAt: null })
    renderBar(null)
    await userEvent.click(screen.getByTestId('clock-in'))
    expect(mocks.clockAttendance).toHaveBeenCalledExactlyOnceWith('ws', 'in', 'app')
    expect(await screen.findByTestId('clock-out')).toBeTruthy()
  })

  it('sends one request for a double tap', async () => {
    mocks.clockAttendance.mockReturnValue(new Promise(() => {}))
    renderBar(null)
    await userEvent.dblClick(screen.getByTestId('clock-in'))
    expect(mocks.clockAttendance).toHaveBeenCalledOnce()
  })

  it('keeps the button and shows the error when saving fails', async () => {
    mocks.clockAttendance.mockRejectedValue(new Error('offline'))
    renderBar(Date.now() - HOUR)
    await userEvent.click(screen.getByTestId('clock-out'))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByTestId('clock-out')).toBeTruthy()
  })

  it('warns about a forgotten clock-out and offers to clock in', () => {
    renderBar(Date.now() - 20 * HOUR)
    expect(screen.getByTestId('clock-missed')).toBeTruthy()
    expect(screen.getByTestId('clock-in')).toBeTruthy()
  })

  it('shows only to someone still clocked in when attendance is off', () => {
    renderBar(null, false)
    expect(screen.queryByTestId('clock')).toBeNull()
    act(() => mocks.emit(Date.now() - HOUR))
    expect(screen.getByTestId('clock-out')).toBeTruthy()
  })
})
