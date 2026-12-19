import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Link from '@mui/material/Link'
import Typography from '@mui/material/Typography'
import { type User, signOut } from 'firebase/auth'
import { useEffect, useState } from 'react'
import { Brand } from './Brand'
import { useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import type { ClockVia } from './lib/attendance'
import { withoutClockLink } from './lib/clockLink'
import { readableError } from './lib/errors'
import { auth } from './lib/firebase'
import { loadWorkspaces, saveActiveWorkspaceId, type Workspace } from './lib/workspaces'
import { FormMessage, LoadingState, SectionCard } from './ui'
import { useClock } from './useClock'

/**
 * What an attendance QR code opens: the printed one, or with a `kioskCode` the changing one on a tablet. Opening it never clocks anyone in by itself, so a phone that reopens the
 * tab, or a link preview, changes nothing.
 */
export function ClockScreen({
  user,
  workspaceId,
  kioskCode,
}: {
  user: User
  workspaceId: string
  kioskCode: string | null
}) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  // undefined while loading, null when the user is not a member.
  const [workspace, setWorkspace] = useState<Workspace | null | undefined>()
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    loadWorkspaces(user)
      .then((found) => {
        if (active) setWorkspace(found.find((item) => item.id === workspaceId) ?? null)
      })
      .catch((loadError: unknown) => {
        if (active) setError(readableError(loadError))
      })
    return () => {
      active = false
    }
  }, [user, workspaceId])

  function openApp() {
    if (workspace) saveActiveWorkspaceId(user.uid, workspace.id)
    window.location.assign(withoutClockLink(window.location.href))
  }

  const email = user.email ?? ''
  const problem =
    workspace === null
      ? t('screen.notMember', { email })
      : workspace && !workspace.attendanceEnabled
        ? t('screen.off', { workspace: workspace.name })
        : ''

  return (
    <Box component="main" data-testid="clock-screen" sx={{ minHeight: '100vh', px: 2, py: { xs: 3, sm: 6 } }}>
      <Box sx={{ maxWidth: 480, mx: 'auto', mb: 2 }}>
        <Brand />
      </Box>
      <SectionCard labelledBy="clock-screen-heading" sx={{ maxWidth: 480 }}>
        <Typography variant="overline" component="p">
          {t('clock.region')}
        </Typography>
        <Typography
          variant="h2"
          component="h1"
          id="clock-screen-heading"
          sx={{ mt: 0.5, mb: 1.5, overflowWrap: 'anywhere' }}
        >
          {problem ? t('screen.problemTitle') : (workspace?.name ?? t('page.title'))}
        </Typography>
        {error && <FormMessage severity="error">{error}</FormMessage>}
        {problem && (
          <FormMessage severity="error" testId="clock-screen-problem">
            {problem}
          </FormMessage>
        )}
        {workspace === undefined && !error && <LoadingState label={t('screen.loading')} sx={{ py: 4 }} />}
        {workspace && !problem && (
          <ClockControls workspaceId={workspace.id} userId={user.uid} via={kioskCode ? { kioskCode } : 'printed-qr'} />
        )}
        <Button variant="text" onClick={openApp} data-testid="clock-screen-open-app" sx={{ mt: 2 }}>
          {t('screen.open')}
        </Button>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5, overflowWrap: 'anywhere' }}>
          {t('screen.signedInAs', { email })}{' '}
          <Link component="button" type="button" onClick={() => void signOut(auth)}>
            {t('screen.signOut')}
          </Link>
        </Typography>
      </SectionCard>
    </Box>
  )
}

function ClockControls({ workspaceId, userId, via }: { workspaceId: string; userId: string; via: ClockVia }) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const { isLoaded, isClockedIn, statusText, pending, error, notice, warning, clock } = useClock(
    workspaceId,
    userId,
    via,
  )
  if (!isLoaded && !error) return <LoadingState label={t('screen.loading')} sx={{ py: 4 }} />
  return (
    <>
      <Typography data-testid="clock-status">{statusText}</Typography>
      {error && <FormMessage severity="error">{error}</FormMessage>}
      {warning && (
        <Alert severity="warning" data-testid="clock-missed" sx={{ my: 1.5 }}>
          {warning}
        </Alert>
      )}
      {notice && (
        <FormMessage severity="success" testId="clock-notice">
          {notice}
        </FormMessage>
      )}
      <Button
        variant="contained"
        size="large"
        fullWidth
        onClick={() => void clock(isClockedIn ? 'out' : 'in')}
        disabled={!isLoaded}
        aria-disabled={pending}
        data-testid={isClockedIn ? 'clock-out' : 'clock-in'}
        sx={{ mt: 2, minHeight: 64, fontSize: 20 }}
      >
        {pending ? t('clock.saving') : isClockedIn ? t('clock.out') : t('clock.in')}
      </Button>
    </>
  )
}
