import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import { readableError } from './lib/errors'
import { setAttendancePin } from './lib/kiosk'
import { FormMessage } from './ui'

/** Creates a kiosk PIN and shows it, the only time it can be seen. */
export function AttendancePinDialog({
  workspaceId,
  member,
  hasPin,
  onClose,
}: {
  workspaceId: string
  /** `name` is null for one's own PIN. */
  member: { uid: string; name: string | null }
  hasPin: boolean
  onClose: () => void
}) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const { t: tMain } = useTranslation()
  const [pin, setPin] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  // The list behind the dialog follows the new PIN, but this text is about the one it replaced.
  const [replaces] = useState(hasPin)

  async function create() {
    if (pending) return
    setPending(true)
    setError('')
    try {
      setPin(await setAttendancePin(workspaceId, member.uid))
    } catch (issue) {
      setError(readableError(issue))
    }
    setPending(false)
  }

  return (
    <Dialog
      open
      // Not by a stray tap beside the dialog, which would lose a PIN nobody wrote down.
      onClose={(_, reason) => !pending && !(pin && reason === 'backdropClick') && onClose()}
      maxWidth="xs"
      fullWidth
      aria-labelledby="attendance-pin-title"
    >
      <DialogTitle id="attendance-pin-title" sx={{ overflowWrap: 'anywhere' }}>
        {member.name === null ? t('pin.ownTitle') : t('pin.title', { name: member.name })}
      </DialogTitle>
      <DialogContent>
        {pin ? (
          <div role="status">
            <Typography
              component="p"
              data-testid="attendance-pin"
              sx={{
                my: 1,
                textAlign: 'center',
                fontSize: 44,
                fontWeight: 700,
                letterSpacing: 8,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {pin}
            </Typography>
            <Alert severity="warning" role="note">
              {member.name === null ? t('pin.onceOwn') : t('pin.once')}
            </Alert>
          </div>
        ) : (
          <>
            <Typography variant="body2" sx={{ lineHeight: 1.6 }}>
              {t('pin.intro')}
            </Typography>
            {replaces && (
              <Typography variant="body2" sx={{ mt: 1, lineHeight: 1.6, fontWeight: 650 }}>
                {t('pin.replaces')}
              </Typography>
            )}
          </>
        )}
        {error && <FormMessage severity="error">{error}</FormMessage>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        {pin ? (
          <Button variant="contained" onClick={onClose} data-testid="attendance-pin-close">
            {t('pin.done')}
          </Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={pending}>
              {tMain('common.cancel')}
            </Button>
            <Button
              variant="contained"
              onClick={() => void create()}
              disabled={pending}
              data-testid="attendance-pin-create"
            >
              {replaces ? t('pin.replace') : t('pin.create')}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  )
}
