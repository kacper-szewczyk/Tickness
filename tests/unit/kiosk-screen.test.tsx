// @vitest-environment jsdom
import { ThemeProvider } from '@mui/material/styles'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { User } from 'firebase/auth'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KioskScreen } from '../../src/KioskScreen'
import { PALETTES } from '../../src/palettes'
import { createAppTheme } from '../../src/theme'

const mocks = vi.hoisted(() => ({ callFunction: vi.fn(), syncKiosk: vi.fn(), signOut: vi.fn() }))
vi.mock('../../src/lib/firebase', () => ({
  auth: {},
  db: {},
  // The tablet also asks for the time by itself, for its QR codes.
  callFunction: (name: string, data: unknown) =>
    name === 'syncKiosk' ? mocks.syncKiosk(data) : mocks.callFunction(name, data),
}))
vi.mock('firebase/auth', () => ({ signOut: mocks.signOut }))

const DEVICE = { token: 'ws.k1.secret', kioskName: 'Entrance', workspaceName: 'Studio' }
const START = new Date(2026, 2, 2, 8, 0).getTime()

function renderKiosk(user: User | null = null) {
  render(
    <ThemeProvider theme={createAppTheme(PALETTES.forest)}>
      <KioskScreen user={user} />
    </ThemeProvider>,
  )
}

/** Types on a hardware keyboard, and lets the request that follows finish. */
async function typeKeys(keys: string) {
  for (const key of keys) fireEvent.keyDown(window, { key })
  await act(async () => {})
}

async function click(testId: string) {
  fireEvent.click(screen.getByTestId(testId))
  await act(async () => {})
}

const failure = (reason: string) => Object.assign(new Error(reason), { details: { reason } })
const filledDigits = () => screen.getByTestId('kiosk-digits').getAttribute('aria-label')

beforeEach(() => {
  vi.useFakeTimers()
  mocks.callFunction.mockReset()
  mocks.syncKiosk.mockReset().mockImplementation(async () => ({ now: Date.now() }))
  window.localStorage.setItem('ticknest:kiosk', JSON.stringify(DEVICE))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  window.localStorage.clear()
})

describe('KioskScreen', () => {
  it('connects with a code and remembers the key', async () => {
    window.localStorage.clear()
    mocks.callFunction.mockResolvedValueOnce(DEVICE)
    renderKiosk()
    fireEvent.change(screen.getByTestId('kiosk-code'), { target: { value: 'abcd-2345' } })
    await click('kiosk-pair')
    expect(mocks.callFunction).toHaveBeenCalledExactlyOnceWith('pairKiosk', { code: 'abcd-2345' })
    expect(screen.getByTestId('kiosk-digits')).toBeTruthy()
    expect(JSON.parse(window.localStorage.getItem('ticknest:kiosk')!)).toEqual(DEVICE)
  })

  it('clocks in after a PIN and a tap, then waits for the next person', async () => {
    mocks.callFunction
      .mockResolvedValueOnce({ name: 'Ada', startAt: null, missedStartAt: null })
      .mockResolvedValueOnce({ status: 'in', changed: true, startAt: START, endAt: null, missedStartAt: null })
    renderKiosk()
    for (const digit of '012345') await click(`kiosk-key-${digit}`)
    expect(mocks.callFunction).toHaveBeenLastCalledWith('identifyOnKiosk', { token: DEVICE.token, pin: '012345' })
    expect(screen.getByTestId('kiosk-confirm').textContent).toContain('Ada')
    expect(mocks.callFunction).toHaveBeenCalledOnce()

    await click('kiosk-clock-in')
    expect(mocks.callFunction).toHaveBeenLastCalledWith(
      'clockOnKiosk',
      expect.objectContaining({ token: DEVICE.token, pin: '012345', direction: 'in' }),
    )
    expect(screen.getByTestId('kiosk-notice')).toBeTruthy()
    await act(async () => vi.advanceTimersByTime(8_000))
    expect(screen.queryByText('Ada')).toBeNull()
    expect(filledDigits()).toContain('0')
  })

  it('offers only Clock out to someone who is clocked in', async () => {
    mocks.callFunction.mockResolvedValueOnce({ name: 'Ada', startAt: Date.now() - 60_000, missedStartAt: null })
    renderKiosk()
    await typeKeys('123456')
    expect(screen.getByTestId('kiosk-clock-out')).toBeTruthy()
    expect(screen.queryByTestId('kiosk-clock-in')).toBeNull()
  })

  it('empties the keypad after a wrong PIN and takes the next one', async () => {
    mocks.callFunction
      .mockRejectedValueOnce(failure('kioskWrongPin'))
      .mockResolvedValueOnce({ name: 'Ada', startAt: null, missedStartAt: START })
    renderKiosk()
    await typeKeys('111111')
    expect(screen.getByTestId('message-error')).toBeTruthy()
    expect(filledDigits()).toMatch(/^0 /)
    await typeKeys('222222')
    expect(screen.getByTestId('kiosk-confirm')).toBeTruthy()
    expect(screen.getByTestId('kiosk-missed')).toBeTruthy()
  })

  it('leaves no digits or name behind when someone walks away', async () => {
    mocks.callFunction.mockResolvedValueOnce({ name: 'Ada', startAt: null, missedStartAt: null })
    renderKiosk()
    await typeKeys('12')
    fireEvent.keyDown(window, { key: 'Backspace' })
    expect(filledDigits()).toMatch(/^1 /)
    await act(async () => vi.advanceTimersByTime(20_000))
    expect(filledDigits()).toMatch(/^0 /)
    await typeKeys('123456')
    await act(async () => vi.advanceTimersByTime(20_000))
    expect(screen.queryByTestId('kiosk-confirm')).toBeNull()
  })

  it('asks for a new code once it was disconnected', async () => {
    mocks.callFunction.mockRejectedValueOnce(failure('kioskDisconnected'))
    renderKiosk()
    await typeKeys('123456')
    expect(screen.getByTestId('kiosk-code')).toBeTruthy()
    expect(screen.getByTestId('message-error')).toBeTruthy()
    expect(window.localStorage.getItem('ticknest:kiosk')).toBeNull()
  })

  it('shows a QR code by the server’s clock, and a new one every 30 seconds', async () => {
    // This tablet is ten minutes behind.
    const ahead = 10 * 60_000
    vi.setSystemTime(START)
    mocks.syncKiosk.mockImplementation(async () => ({ now: Date.now() + ahead }))
    renderKiosk()
    const step = () => {
      const url = new URL(screen.getByTestId('kiosk-qr').getAttribute('data-url')!)
      expect(url.searchParams.get('clock')).toBe('ws')
      return Number(url.searchParams.get('kiosk-code')!.split('.')[1])
    }
    // Signing runs outside the fake timers.
    await vi.waitFor(() => screen.getByTestId('kiosk-qr'))
    expect(step()).toBe((START + ahead) / 30_000)
    act(() => vi.advanceTimersByTime(30_000))
    await vi.waitFor(() => expect(step()).toBe((START + ahead) / 30_000 + 1))
  })

  it('shows no QR code until the server has answered, and PINs still work', async () => {
    mocks.syncKiosk.mockRejectedValue(new Error('offline'))
    mocks.callFunction.mockResolvedValueOnce({ name: 'Ada', startAt: null, missedStartAt: null })
    renderKiosk()
    await typeKeys('123456')
    expect(screen.getByTestId('kiosk-confirm')).toBeTruthy()
    expect(screen.queryByTestId('kiosk-qr')).toBeNull()
  })

  it('asks for a new code when it was disconnected before anyone typed a PIN', async () => {
    mocks.syncKiosk.mockRejectedValue(failure('kioskDisconnected'))
    renderKiosk()
    await act(async () => {})
    expect(screen.getByTestId('kiosk-code')).toBeTruthy()
  })

  it('warns when someone’s account is open in the same browser', async () => {
    renderKiosk({ email: 'mia@example.com' } as User)
    expect(screen.getByTestId('kiosk-signed-in').textContent).toContain('mia@example.com')
    await click('kiosk-sign-out')
    expect(mocks.signOut).toHaveBeenCalledOnce()
  })
})
