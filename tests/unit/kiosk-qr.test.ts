import { createHash, createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { isKioskQrStepCurrent, KIOSK_QR_STEP_MS } from '../../shared/attendance'
import { clockUrl, withoutClockLink } from '../../src/lib/clockLink'
import { createKioskQrSigner } from '../../src/lib/kiosk'

vi.mock('../../src/lib/firebase', () => ({ auth: {}, db: {}, callFunction: vi.fn() }))

describe('the changing QR code on a kiosk', () => {
  it('is signed with the hash of the tablet’s key', async () => {
    const secret = 'a-_'.repeat(14) + 'b'
    const key = createHash('sha256').update(secret).digest()
    const sign = createKioskQrSigner(`ws-1.kiosk-1.${secret}`)
    // Several steps, so that the characters which differ between base64 and base64url turn up.
    for (let step = 100; step < 130; step += 1) {
      const signature = createHmac('sha256', key).update(`kiosk-qr.ws-1.kiosk-1.${step}`).digest('base64url')
      expect(await sign(step)).toEqual({ workspaceId: 'ws-1', code: `kiosk-1.${step}.${signature.slice(0, 22)}` })
    }
  })

  it('works for two minutes after it left the screen, and one step early', () => {
    const start = 100 * KIOSK_QR_STEP_MS
    expect(isKioskQrStepCurrent(100, start)).toBe(true)
    expect(isKioskQrStepCurrent(100, start + 5 * KIOSK_QR_STEP_MS - 1)).toBe(true)
    expect(isKioskQrStepCurrent(100, start + 5 * KIOSK_QR_STEP_MS)).toBe(false)
    expect(isKioskQrStepCurrent(101, start)).toBe(true)
    expect(isKioskQrStepCurrent(102, start)).toBe(false)
  })

  it('travels in the clock link and goes away with it', () => {
    const url = clockUrl('https://app.example', 'ws-1', 'kiosk-1.100.sig')
    expect(url).toBe('https://app.example/?clock=ws-1&kiosk-code=kiosk-1.100.sig')
    expect(withoutClockLink(url)).toBe('https://app.example/')
  })
})
