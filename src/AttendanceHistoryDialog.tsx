import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Typography from '@mui/material/Typography'
import { useEffect, useState } from 'react'
import { useAppLanguage, useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import { loadShiftChanges, type Shift, type ShiftChange } from './lib/attendance'
import { readableError } from './lib/errors'
import { FormMessage, LoadingState } from './ui'

/** Every correction of a shift: the old and new times, who made it, when and why. */
export function AttendanceHistoryDialog({
  workspaceId,
  shift,
  onClose,
}: {
  workspaceId: string
  shift: Shift
  onClose: () => void
}) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const language = useAppLanguage()
  const [changes, setChanges] = useState<ShiftChange[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    loadShiftChanges(workspaceId, shift.id).then(
      (loaded) => current && setChanges(loaded),
      (issue: unknown) => current && setError(readableError(issue)),
    )
    return () => {
      current = false
    }
  }, [workspaceId, shift.id])

  const dateTime = (ms: number | null) =>
    ms === null
      ? t('page.noEnd')
      : new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(ms)

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth aria-labelledby="attendance-history-title">
      <DialogTitle id="attendance-history-title" sx={{ overflowWrap: 'anywhere' }}>
        {t('history.title', { name: shift.userDisplayName })}
      </DialogTitle>
      {/* Focusable, so the keyboard can scroll a long history. */}
      <DialogContent tabIndex={0} role="region" aria-labelledby="attendance-history-title">
        {error && <FormMessage severity="error">{error}</FormMessage>}
        {!changes && !error && <LoadingState label={t('history.loading')} sx={{ py: 4 }} />}
        {changes?.map((change) => (
          <Box
            key={change.id}
            component="article"
            data-testid="attendance-change"
            sx={{ py: 1.5, borderBottom: 1, borderColor: 'divider', overflowWrap: 'anywhere' }}
          >
            <Typography variant="body2" sx={{ fontWeight: 700 }}>
              {t('history.by', { name: change.changedByName, time: dateTime(change.createdMs) })}
            </Typography>
            {change.fromStartMs !== change.toStartMs && (
              <Typography variant="body2">
                {t('history.start', { from: dateTime(change.fromStartMs), to: dateTime(change.toStartMs) })}
              </Typography>
            )}
            {change.fromEndMs !== change.toEndMs && (
              <Typography variant="body2">
                {t('history.end', { from: dateTime(change.fromEndMs), to: dateTime(change.toEndMs) })}
              </Typography>
            )}
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
              {t('history.reason', { reason: change.reason })}
            </Typography>
          </Box>
        ))}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} data-testid="attendance-history-close">
          {t('history.close')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
