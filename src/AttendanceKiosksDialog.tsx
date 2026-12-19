import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { type FormEvent, useEffect, useState } from 'react'
import { MAX_KIOSK_NAME_LENGTH } from '../shared/attendance'
import { AttendancePinDialog } from './AttendancePinDialog'
import { useAppLanguage, useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import { readableError } from './lib/errors'
import {
  createKiosk,
  type Kiosk,
  kioskUrl,
  type PairingCode,
  removeKiosk,
  subscribeToKiosks,
  subscribeToPins,
} from './lib/kiosk'
import { subscribeToWorkspaceMembers, type WorkspaceMember } from './lib/workspaces'
import { EmptyText, FormMessage, ListRow, LoadingState } from './ui'

/** Owners and managers: the tablets people clock in on, and everyone's PINs. */
export function AttendanceKiosksDialog({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth aria-labelledby="attendance-kiosks-title">
      <DialogTitle id="attendance-kiosks-title">{t('kiosks.title')}</DialogTitle>
      {/* Focusable, so the keyboard can scroll a long list. */}
      <DialogContent tabIndex={0} role="region" aria-labelledby="attendance-kiosks-title">
        <Typography variant="body2" sx={{ lineHeight: 1.6 }}>
          {t('kiosks.intro')}
        </Typography>
        <KioskList workspaceId={workspaceId} />
        <PinList workspaceId={workspaceId} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} data-testid="attendance-kiosks-close">
          {t('history.close')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

function SubHeading({ children }: { children: string }) {
  return (
    <Typography variant="h3" sx={{ fontSize: '1.05rem', fontWeight: 700, mt: 3, mb: 0.5 }}>
      {children}
    </Typography>
  )
}

function KioskList({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const language = useAppLanguage()
  const [kiosks, setKiosks] = useState<Kiosk[] | null>(null)
  const [name, setName] = useState('')
  const [pairing, setPairing] = useState<PairingCode | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => subscribeToKiosks(workspaceId, setKiosks, (issue) => setError(readableError(issue))), [workspaceId])
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(interval)
  }, [])

  async function run(action: () => Promise<void>) {
    if (pending) return
    setPending(true)
    setError('')
    try {
      await action()
    } catch (issue) {
      setError(readableError(issue))
    }
    setPending(false)
  }

  function handleAdd(event: FormEvent) {
    event.preventDefault()
    void run(async () => {
      setPairing(await createKiosk(workspaceId, name.trim()))
      setName('')
      setNow(Date.now())
    })
  }

  function handleRemove(kiosk: Kiosk) {
    if (!window.confirm(t('kiosks.confirmRemove', { name: kiosk.name }))) return
    void run(() => removeKiosk(workspaceId, kiosk.id))
  }

  const dateTime = (ms: number) =>
    new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(ms)

  function statusOf(kiosk: Kiosk): string {
    if (kiosk.codeExpiresMs !== null) return t(kiosk.codeExpiresMs > now ? 'kiosks.waiting' : 'kiosks.expired')
    return kiosk.lastUsedMs === null ? t('kiosks.unused') : t('kiosks.lastUsed', { time: dateTime(kiosk.lastUsedMs) })
  }

  // The code shows until a tablet used it, it expires or the kiosk is removed.
  const waiting = pairing && kiosks?.find((kiosk) => kiosk.id === pairing.kioskId && kiosk.codeExpiresMs !== null)
  const shownCode = waiting && pairing.expiresAt > now ? pairing : null

  return (
    <section>
      <SubHeading>{t('kiosks.tablets')}</SubHeading>
      {error && <FormMessage severity="error">{error}</FormMessage>}
      {kiosks === null && !error && <LoadingState label={t('screen.loading')} sx={{ py: 2 }} />}
      {kiosks?.length === 0 && <EmptyText>{t('kiosks.empty')}</EmptyText>}
      {kiosks?.map((kiosk) => (
        <ListRow key={kiosk.id} testId="attendance-kiosk">
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
              {kiosk.name}
            </Typography>
            <Typography variant="caption" color="text.secondary" component="p" data-testid="attendance-kiosk-status">
              {statusOf(kiosk)}
            </Typography>
          </Box>
          <Button
            size="small"
            color="error"
            onClick={() => handleRemove(kiosk)}
            aria-disabled={pending}
            aria-label={t('kiosks.removeFor', { name: kiosk.name })}
            data-testid="attendance-kiosk-remove"
            sx={{ flexShrink: 0 }}
          >
            {t('kiosks.remove')}
          </Button>
        </ListRow>
      ))}
      {shownCode && (
        <Alert severity="info" role="status" data-testid="attendance-kiosk-pairing" sx={{ mt: 2 }}>
          {t('kiosks.open', { url: kioskUrl(window.location.origin) })}
          <Typography
            component="p"
            data-testid="attendance-kiosk-code"
            sx={{ my: 0.5, fontSize: 30, fontWeight: 700, letterSpacing: 3 }}
          >
            {`${shownCode.code.slice(0, 4)}-${shownCode.code.slice(4)}`}
          </Typography>
          {t('kiosks.codeExpires', {
            time: new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit' }).format(shownCode.expiresAt),
          })}
        </Alert>
      )}
      <Box
        component="form"
        onSubmit={handleAdd}
        sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, mt: 2 }}
      >
        <TextField
          size="small"
          label={t('kiosks.name')}
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          slotProps={{ htmlInput: { maxLength: MAX_KIOSK_NAME_LENGTH, 'data-testid': 'attendance-kiosk-name' } }}
          sx={{ flex: '1 1 200px' }}
        />
        <Button variant="outlined" type="submit" disabled={pending || !name.trim()} data-testid="attendance-kiosk-add">
          {t('kiosks.add')}
        </Button>
      </Box>
    </section>
  )
}

function PinList({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const language = useAppLanguage()
  const [members, setMembers] = useState<WorkspaceMember[] | null>(null)
  const [pins, setPins] = useState<Map<string, number> | null>(null)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<{ uid: string; name: string } | null>(null)

  useEffect(() => {
    const handleError = (issue: Error) => setError(readableError(issue))
    const stops = [
      subscribeToWorkspaceMembers(workspaceId, setMembers, handleError),
      subscribeToPins(workspaceId, setPins, handleError),
    ]
    return () => stops.forEach((stop) => stop())
  }, [workspaceId])

  const people = (members ?? [])
    .filter((member) => member.status !== 'removed')
    .map((member) => ({ uid: member.uid, name: member.displayName || member.email }))
    .sort((a, b) => a.name.localeCompare(b.name, language))

  return (
    <section>
      <SubHeading>{t('kiosks.pins')}</SubHeading>
      {error && <FormMessage severity="error">{error}</FormMessage>}
      {(!members || !pins) && !error && <LoadingState label={t('screen.loading')} sx={{ py: 2 }} />}
      {members &&
        pins &&
        people.map((person) => {
          const setMs = pins.get(person.uid)
          const label = setMs === undefined ? 'pin.create' : 'pin.replace'
          return (
            <ListRow key={person.uid} testId="attendance-pin-row" sx={{ py: 1 }}>
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
                  {person.name}
                </Typography>
                <Typography variant="caption" color="text.secondary" component="p">
                  {setMs === undefined
                    ? t('kiosks.noPin')
                    : t('kiosks.pinSet', {
                        date: new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(setMs),
                      })}
                </Typography>
              </Box>
              <Button
                size="small"
                onClick={() => setEditing(person)}
                aria-label={`${t(label)}: ${person.name}`}
                data-testid="attendance-pin-set"
                sx={{ flexShrink: 0 }}
              >
                {t(label)}
              </Button>
            </ListRow>
          )
        })}
      {editing && (
        <AttendancePinDialog
          workspaceId={workspaceId}
          member={editing}
          hasPin={pins?.has(editing.uid) === true}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  )
}
