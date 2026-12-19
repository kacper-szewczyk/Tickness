import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import { useEffect, useEffectEvent, useState } from 'react'
import { KIOSK_QR_STEP_MS, kioskQrStep } from '../shared/attendance'
import { useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import { clockUrl } from './lib/clockLink'
import { readableError, sentErrorReason } from './lib/errors'
import { createKioskQrSigner, syncKiosk } from './lib/kiosk'
import { QrCode } from './QrCode'
import { SectionCard } from './ui'

const SYNC_MS = 60 * 60 * 1000
const RETRY_MS = 30_000

/**
 * The changing QR code on a kiosk. The tablet signs each code itself, so it keeps changing without any requests. It
 * asks the server only for the time, because tablets with a wrong clock would show codes that never work.
 */
export function KioskQr({ token, onDisconnected }: { token: string; onDisconnected: (message: string) => void }) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  // How far the server's clock is ahead of this one; null until the server has answered.
  const [offsetMs, setOffsetMs] = useState<number | null>(null)
  const [url, setUrl] = useState('')

  const disconnected = useEffectEvent((issue: unknown) => onDisconnected(readableError(issue)))
  useEffect(() => {
    let active = true
    let timer: number | undefined
    async function sync() {
      let nextMs = SYNC_MS
      try {
        const offset = await syncKiosk(token)
        if (active) setOffsetMs(offset)
      } catch (issue) {
        if (active && sentErrorReason(issue) === 'kioskDisconnected') return disconnected(issue)
        nextMs = RETRY_MS
      }
      if (active) timer = window.setTimeout(() => void sync(), nextMs)
    }
    void sync()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [token])

  useEffect(() => {
    if (offsetMs === null) return
    let active = true
    let shownStep = -1
    const sign = createKioskQrSigner(token)
    async function refresh(offset: number) {
      const step = kioskQrStep(Date.now() + offset)
      if (step === shownStep) return
      shownStep = step
      // Without WebCrypto (a page not served over HTTPS) there is no code, and PINs still work.
      const signed = await sign(step).catch(() => null)
      if (active) setUrl(signed ? clockUrl(window.location.origin, signed.workspaceId, signed.code) : '')
    }
    void refresh(offsetMs)
    const interval = window.setInterval(() => void refresh(offsetMs), 1_000)
    return () => {
      active = false
      window.clearInterval(interval)
    }
  }, [token, offsetMs])

  if (!url) return null
  return (
    <SectionCard labelledBy="kiosk-qr-heading" sx={{ flex: '0 1 320px', m: 0, p: { xs: 2 }, textAlign: 'center' }}>
      <Typography variant="h3" component="h2" id="kiosk-qr-heading">
        {t('kiosk.qrTitle')}
      </Typography>
      <Box data-testid="kiosk-qr" data-url={url} sx={{ my: 0.5, borderRadius: '12px', overflow: 'hidden' }}>
        <QrCode url={url} label={t('kiosk.qrImage')} sx={{ maxWidth: 250 }} />
      </Box>
      <Typography variant="body2" color="text.secondary">
        {t('kiosk.qrHint', { seconds: KIOSK_QR_STEP_MS / 1000 })}
      </Typography>
    </SectionCard>
  )
}
