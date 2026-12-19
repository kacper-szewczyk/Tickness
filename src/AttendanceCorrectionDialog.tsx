import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { type FormEvent, useState } from 'react'
import { MAX_REASON_LENGTH, shiftStatus } from '../shared/attendance'
import { useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import { correctAttendance, type Shift } from './lib/attendance'
import { localDateTimeValue } from './lib/dates'
import { readableError } from './lib/errors'
import { testIdProps } from './lib/testIds'
import { FormMessage } from './ui'

/**
 * The time in a field, in epoch milliseconds. An untouched field keeps the exact recorded time, which the field shows
 * without its seconds.
 */
function fieldMillis(value: string, recordedMs: number | null): number | null {
  if (recordedMs !== null && value === localDateTimeValue(new Date(recordedMs))) return recordedMs
  return value ? new Date(value).getTime() : null
}

/** Lets an owner or manager change a shift's times, with the reason they give. */
export function AttendanceCorrectionDialog({
  workspaceId,
  shift,
  onClose,
  onSaved,
}: {
  workspaceId: string
  /** The shift as it was when the dialog opened; the server refuses the correction if it changed since. */
  shift: Shift
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const { t: tMain } = useTranslation()
  const [start, setStart] = useState(() => localDateTimeValue(new Date(shift.startMs)))
  const [end, setEnd] = useState(() => (shift.endMs === null ? '' : localDateTimeValue(new Date(shift.endMs))))
  const [reason, setReason] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [running] = useState(() => shiftStatus(shift, Date.now()) === 'open')

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setError('')
    try {
      await correctAttendance(
        workspaceId,
        shift,
        { startMs: fieldMillis(start, shift.startMs) ?? shift.startMs, endMs: fieldMillis(end, shift.endMs) },
        reason,
      )
      onSaved()
    } catch (issue) {
      setError(readableError(issue))
      setPending(false)
    }
  }

  return (
    <Dialog
      open
      onClose={pending ? undefined : onClose}
      maxWidth="sm"
      fullWidth
      aria-labelledby="attendance-correct-title"
      slotProps={{ paper: { ...testIdProps('attendance-correct-dialog') } }}
    >
      <Box component="form" onSubmit={handleSubmit} aria-busy={pending}>
        <DialogTitle id="attendance-correct-title" sx={{ overflowWrap: 'anywhere' }}>
          {t('correct.title', { name: shift.userDisplayName })}
        </DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 2, pt: '8px !important' }}>
          <Typography variant="body2" color="text.secondary">
            {t('correct.intro')}
          </Typography>
          {error && <FormMessage severity="error">{error}</FormMessage>}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
            <TextField
              label={t('correct.start')}
              type="datetime-local"
              value={start}
              onChange={(event) => setStart(event.target.value)}
              required
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { 'data-testid': 'attendance-correct-start' } }}
            />
            <TextField
              label={t('correct.end')}
              type="datetime-local"
              value={end}
              onChange={(event) => setEnd(event.target.value)}
              required={!running}
              helperText={running ? t('correct.endRunning') : undefined}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { 'data-testid': 'attendance-correct-end' } }}
            />
          </Box>
          <TextField
            label={t('correct.reason')}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            required
            multiline
            minRows={2}
            helperText={t('correct.reasonHint')}
            slotProps={{
              htmlInput: { maxLength: MAX_REASON_LENGTH, 'data-testid': 'attendance-correct-reason' },
            }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button onClick={onClose} disabled={pending}>
            {tMain('common.cancel')}
          </Button>
          <Button
            variant="contained"
            type="submit"
            disabled={pending || !reason.trim()}
            data-testid="attendance-correct-save"
          >
            {pending ? tMain('common.saving') : t('correct.save')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  )
}
