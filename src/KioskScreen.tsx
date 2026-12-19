import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { type User, signOut } from 'firebase/auth'
import { type FormEvent, useEffect, useEffectEvent, useState } from 'react'
import { PIN_LENGTH } from '../shared/attendance'
import { Brand } from './Brand'
import { useAppLanguage, useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import type { ClockDirection, ClockResult } from './lib/attendance'
import { readableError, sentErrorReason } from './lib/errors'
import { auth } from './lib/firebase'
import {
  clockOnKiosk,
  identifyOnKiosk,
  type KioskDevice,
  type KioskMember,
  loadKioskDevice,
  pairKiosk,
  saveKioskDevice,
} from './lib/kiosk'
import { KioskQr } from './KioskQr'
import { LanguageMenu } from './LanguageMenu'
import { FormMessage, SectionCard } from './ui'
import { missedStartOf, useClockMessages } from './useClockMessages'

// Someone who walks away leaves no PIN or name on the screen for the next person.
const IDLE_MS = 20_000
const RESULT_MS = 8_000

/**
 * The shared tablet at the entrance, opened at `/?kiosk`. It is signed in as nobody: after pairing it holds a key that
 * can only send PINs and sign the QR codes it shows, and it learns a person's name only from their own PIN.
 */
export function KioskScreen({ user }: { user: User | null }) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const [device, setDevice] = useState(loadKioskDevice)
  const [problem, setProblem] = useState('')

  function connect(next: KioskDevice) {
    saveKioskDevice(next)
    setProblem('')
    setDevice(next)
  }

  function disconnect(message: string) {
    saveKioskDevice(null)
    setProblem(message)
    setDevice(null)
  }

  // The QR code goes beside the keypad on a wide screen, and below it on a tall one, where both fit on an iPad.
  const width = device ? { xs: 480, md: 840 } : 480
  return (
    <Box component="main" data-testid="kiosk" sx={{ minHeight: '100vh', px: 2, py: { xs: 2, sm: 2.5 } }}>
      <Stack
        direction="row"
        sx={{ alignItems: 'center', justifyContent: 'space-between', maxWidth: width, mx: 'auto', mb: 2 }}
      >
        <Brand />
        <LanguageMenu />
      </Stack>
      {user && (
        <Alert
          severity="warning"
          data-testid="kiosk-signed-in"
          sx={{ maxWidth: width, mx: 'auto', mb: 2, overflowWrap: 'anywhere' }}
          action={
            <Button color="inherit" size="small" onClick={() => void signOut(auth)} data-testid="kiosk-sign-out">
              {t('kiosk.signOut')}
            </Button>
          }
        >
          {t('kiosk.signedIn', { email: user.email ?? '' })}
        </Alert>
      )}
      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'center',
          alignItems: 'flex-start',
          gap: 2,
          maxWidth: width,
          mx: 'auto',
        }}
      >
        <SectionCard labelledBy="kiosk-heading" sx={{ flex: '1 1 320px', maxWidth: 480, m: 0 }}>
          {device ? (
            <KioskClock device={device} onDisconnected={disconnect} />
          ) : (
            <PairingForm problem={problem} onPaired={connect} />
          )}
        </SectionCard>
        {device && <KioskQr key={device.token} token={device.token} onDisconnected={disconnect} />}
      </Box>
    </Box>
  )
}

function PairingForm({ problem, onPaired }: { problem: string; onPaired: (device: KioskDevice) => void }) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(problem)

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError('')
    try {
      onPaired(await pairKiosk(code))
    } catch (issue) {
      setError(readableError(issue))
      setPending(false)
    }
  }

  return (
    <Box component="form" onSubmit={handleSubmit} aria-busy={pending} sx={{ display: 'grid', gap: 2 }}>
      <Typography variant="h2" component="h1" id="kiosk-heading">
        {t('kiosk.pairTitle')}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.6 }}>
        {t('kiosk.pairIntro')}
      </Typography>
      {error && <FormMessage severity="error">{error}</FormMessage>}
      <TextField
        label={t('kiosk.code')}
        value={code}
        onChange={(event) => setCode(event.target.value)}
        required
        autoComplete="off"
        slotProps={{
          htmlInput: {
            maxLength: 20,
            autoCapitalize: 'characters',
            spellCheck: false,
            'data-testid': 'kiosk-code',
            style: { fontSize: 24, letterSpacing: 4, textTransform: 'uppercase' },
          },
        }}
      />
      <Button variant="contained" size="large" type="submit" disabled={pending} data-testid="kiosk-pair">
        {t('kiosk.pair')}
      </Button>
    </Box>
  )
}

type Step =
  | { name: 'pin' }
  | { name: 'confirm'; pin: string; member: KioskMember }
  | { name: 'done'; memberName: string; result: ClockResult }

const PIN_STEP: Step = { name: 'pin' }

function KioskClock({ device, onDisconnected }: { device: KioskDevice; onDisconnected: (message: string) => void }) {
  const [step, setStep] = useState<Step>(PIN_STEP)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  /** Sends a request about a PIN. A failure goes back to the keypad with the reason. */
  async function send(request: () => Promise<Step>) {
    if (pending) return
    setPending(true)
    setError('')
    try {
      setStep(await request())
    } catch (issue) {
      if (sentErrorReason(issue) === 'kioskDisconnected') return onDisconnected(readableError(issue))
      setStep(PIN_STEP)
      setError(readableError(issue))
    }
    setPending(false)
  }

  function restart() {
    setError('')
    setStep(PIN_STEP)
  }

  if (step.name === 'confirm') {
    const { pin, member } = step
    return (
      <ConfirmStep
        member={member}
        pending={pending}
        onCancel={restart}
        onClock={(direction) =>
          void send(async () => ({
            name: 'done',
            memberName: member.name,
            result: await clockOnKiosk(device.token, pin, direction),
          }))
        }
      />
    )
  }
  if (step.name === 'done') return <DoneStep memberName={step.memberName} result={step.result} onDone={restart} />
  return (
    <PinStep
      device={device}
      pending={pending}
      error={error}
      onPin={(pin) =>
        void send(async () => ({ name: 'confirm', pin, member: await identifyOnKiosk(device.token, pin) }))
      }
    />
  )
}

/** Runs `onElapsed` after `ms`, or never when it is null. */
function useTimeout(onElapsed: () => void, ms: number | null) {
  const elapsed = useEffectEvent(onElapsed)
  useEffect(() => {
    if (ms === null) return
    const timer = window.setTimeout(() => elapsed(), ms)
    return () => window.clearTimeout(timer)
  }, [ms])
}

/** Runs `onIdle` after a while. Give it a `key` to start over. */
function IdleTimer({ onIdle }: { onIdle: () => void }) {
  useTimeout(onIdle, IDLE_MS)
  return null
}

function PinStep({
  device,
  pending,
  error,
  onPin,
}: {
  device: KioskDevice
  pending: boolean
  error: string
  onPin: (pin: string) => void
}) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const [digits, setDigits] = useState('')

  function press(digit: string) {
    if (pending || digits.length === PIN_LENGTH) return
    const next = digits + digit
    setDigits(next)
    if (next.length === PIN_LENGTH) onPin(next)
  }
  const erase = () => !pending && setDigits(digits.slice(0, -1))

  // After a refused PIN this step stays on the screen, so it empties itself for the next try.
  const [lastPending, setLastPending] = useState(pending)
  if (lastPending !== pending) {
    setLastPending(pending)
    if (!pending) setDigits('')
  }

  // A tablet with a keyboard, or a USB number pad, types anywhere on the page.
  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return
    if (/^\d$/.test(event.key)) press(event.key)
    else if (event.key === 'Backspace') erase()
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKey(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  return (
    <Box aria-busy={pending} sx={{ textAlign: 'center' }}>
      <Typography variant="overline" component="p" sx={{ overflowWrap: 'anywhere' }}>
        {[device.workspaceName, device.kioskName].filter(Boolean).join(' · ')}
      </Typography>
      <CurrentTime />
      {digits && !pending && <IdleTimer key={digits} onIdle={() => setDigits('')} />}
      <Typography variant="h2" component="h1" id="kiosk-heading" sx={{ mt: 1 }}>
        {t('kiosk.enterPin')}
      </Typography>
      {error && <FormMessage severity="error">{error}</FormMessage>}
      <Stack
        direction="row"
        role="status"
        aria-label={pending ? t('kiosk.checking') : t('kiosk.entered', { count: digits.length, total: PIN_LENGTH })}
        data-testid="kiosk-digits"
        sx={{ justifyContent: 'center', gap: 1.5, my: 2.5 }}
      >
        {Array.from({ length: PIN_LENGTH }, (_, index) => (
          <Box
            key={index}
            sx={{
              width: 18,
              height: 18,
              borderRadius: '50%',
              border: 2,
              borderColor: 'primary.main',
              bgcolor: index < digits.length ? 'primary.main' : 'transparent',
            }}
          />
        ))}
      </Stack>
      <Box
        role="group"
        aria-label={t('kiosk.keypad')}
        sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 1.5, maxWidth: 360, mx: 'auto' }}
      >
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
          <Key key={digit} label={digit} onPress={() => press(digit)} />
        ))}
        <Box />
        <Key label="0" onPress={() => press('0')} />
        <Key label="⌫" name={t('kiosk.erase')} testId="kiosk-erase" onPress={erase} />
      </Box>
    </Box>
  )
}

function Key({ label, name, testId, onPress }: { label: string; name?: string; testId?: string; onPress: () => void }) {
  return (
    <Button
      variant="outlined"
      onClick={onPress}
      aria-label={name}
      data-testid={testId ?? `kiosk-key-${label}`}
      sx={{ minHeight: { xs: 60, sm: 72 }, fontSize: 28, fontVariantNumeric: 'tabular-nums' }}
    >
      {label}
    </Button>
  )
}

function CurrentTime() {
  const language = useAppLanguage()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(interval)
  }, [])
  return (
    <>
      <Typography
        component="p"
        sx={{ fontSize: 44, fontWeight: 700, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}
      >
        {new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit' }).format(now)}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {new Intl.DateTimeFormat(language, { weekday: 'long', day: 'numeric', month: 'long' }).format(now)}
      </Typography>
    </>
  )
}

function ConfirmStep({
  member,
  pending,
  onCancel,
  onClock,
}: {
  member: KioskMember
  pending: boolean
  onCancel: () => void
  onClock: (direction: ClockDirection) => void
}) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const messages = useClockMessages()
  const [shownAt] = useState(() => Date.now())
  useTimeout(onCancel, pending ? null : IDLE_MS)
  const isClockedIn = member.startAt !== null

  return (
    <Box aria-busy={pending} data-testid="kiosk-confirm" sx={{ textAlign: 'center' }}>
      <Typography variant="h2" component="h1" id="kiosk-heading" sx={{ overflowWrap: 'anywhere' }}>
        {t('kiosk.hello', { name: member.name })}
      </Typography>
      <Typography id="kiosk-status" sx={{ mt: 1 }}>
        {member.startAt === null ? t('clock.notIn') : messages.since(member.startAt, shownAt)}
      </Typography>
      {member.missedStartAt !== null && (
        <Alert severity="warning" data-testid="kiosk-missed" sx={{ my: 1.5, textAlign: 'start' }}>
          {messages.missed(member.missedStartAt)}
        </Alert>
      )}
      {/* Focused, so a screen reader reads the name and state after a PIN, and Enter finishes it. */}
      <Button
        variant="contained"
        fullWidth
        autoFocus
        onClick={() => onClock(isClockedIn ? 'out' : 'in')}
        aria-disabled={pending}
        aria-describedby="kiosk-heading kiosk-status"
        data-testid={isClockedIn ? 'kiosk-clock-out' : 'kiosk-clock-in'}
        sx={{ mt: 3, minHeight: 88, fontSize: 26 }}
      >
        {pending ? t('clock.saving') : isClockedIn ? t('clock.out') : t('clock.in')}
      </Button>
      <Button
        size="large"
        fullWidth
        onClick={onCancel}
        disabled={pending}
        data-testid="kiosk-cancel"
        sx={{ mt: 1.5, minHeight: 56 }}
      >
        {t('kiosk.notMe')}
      </Button>
    </Box>
  )
}

function DoneStep({ memberName, result, onDone }: { memberName: string; result: ClockResult; onDone: () => void }) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const messages = useClockMessages()
  const missedStart = missedStartOf(result)
  const done = messages.done(result)
  // A missed clock-out is more to read.
  useTimeout(onDone, missedStart === null ? RESULT_MS : IDLE_MS)

  return (
    <Box data-testid="kiosk-done" sx={{ textAlign: 'center' }}>
      <Typography variant="h2" component="h1" id="kiosk-heading" sx={{ overflowWrap: 'anywhere' }}>
        {memberName}
      </Typography>
      {done && (
        <FormMessage severity="success" testId="kiosk-notice">
          {done}
        </FormMessage>
      )}
      {missedStart !== null && (
        <Alert severity="warning" data-testid="kiosk-missed" sx={{ my: 1.5, textAlign: 'start' }}>
          {messages.missed(missedStart)}
        </Alert>
      )}
      <Button
        variant="outlined"
        size="large"
        fullWidth
        autoFocus
        onClick={onDone}
        data-testid="kiosk-next"
        sx={{ mt: 2, minHeight: 64 }}
      >
        {t('kiosk.next')}
      </Button>
    </Box>
  )
}
