import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import { FormMessage, LiveStatus } from './ui'
import { useClock } from './useClock'

/**
 * Clock in and Clock out, under the timer on every workspace page. Attendance is separate from the project timer.
 * Someone still clocked in when the owner turns attendance off keeps the bar until they clock out.
 */
export function ClockBar({ workspaceId, userId, enabled }: { workspaceId: string; userId: string; enabled: boolean }) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const { isLoaded, isClockedIn, statusText, pending, error, notice, warning, clock } = useClock(
    workspaceId,
    userId,
    'app',
  )
  if (!enabled && !isClockedIn && !notice) return null

  return (
    <Box
      component="section"
      aria-label={t('clock.region')}
      data-testid="clock"
      sx={{ px: { xs: 1.5, sm: 2.25, md: 4 }, py: 0.75, borderTop: 1, borderColor: 'divider' }}
    >
      {error && <FormMessage severity="error">{error}</FormMessage>}
      {warning && (
        <Alert severity="warning" data-testid="clock-missed" sx={{ my: 1 }}>
          {warning}
        </Alert>
      )}
      <LiveStatus>{notice}</LiveStatus>
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'flex-end', gap: 1.5, minHeight: 36 }}>
        <Typography variant="body2" color="text.secondary" data-testid="clock-status" sx={{ minWidth: 0 }}>
          {isLoaded ? statusText : t('screen.loading')}
        </Typography>
        {(enabled || isClockedIn) && (
          <Button
            size="small"
            variant="outlined"
            onClick={() => void clock(isClockedIn ? 'out' : 'in')}
            disabled={!isLoaded}
            // Not `disabled` while saving, which would drop keyboard focus; the request guards itself.
            aria-disabled={pending}
            data-testid={isClockedIn ? 'clock-out' : 'clock-in'}
            sx={{ flexShrink: 0 }}
          >
            {pending ? t('clock.saving') : isClockedIn ? t('clock.out') : t('clock.in')}
          </Button>
        )}
      </Stack>
    </Box>
  )
}
