import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import GlobalStyles from '@mui/material/GlobalStyles'
import Typography from '@mui/material/Typography'
import { useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import { clockUrl } from './lib/clockLink'
import { QrCode } from './QrCode'

// Printing leaves only the poster: the rest of the page is hidden, and the dialog around it becomes plain paper.
const printStyles = {
  '@media print': {
    'body > *:not(.attendance-qr-dialog)': { display: 'none !important' },
    '.attendance-qr-dialog': { position: 'static !important' },
    '.attendance-qr-dialog *': { boxShadow: 'none !important', overflow: 'visible !important' },
    '.attendance-qr-dialog .MuiBackdrop-root, .attendance-qr-screen-only': { display: 'none !important' },
    '.attendance-qr-dialog .MuiPaper-root': {
      background: '#fff !important',
      border: '0 !important',
      margin: '0 !important',
      maxWidth: 'none !important',
      maxHeight: 'none !important',
      width: '100%',
    },
  },
}

/** The QR code to put up by the entrance, and a button to print it. */
export function AttendanceQrDialog({
  workspaceId,
  workspaceName,
  onClose,
}: {
  workspaceId: string
  workspaceName: string
  onClose: () => void
}) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const url = clockUrl(window.location.origin, workspaceId)

  return (
    <Dialog open onClose={onClose} className="attendance-qr-dialog" aria-labelledby="attendance-qr-title">
      <GlobalStyles styles={printStyles} />
      <DialogTitle id="attendance-qr-title" className="attendance-qr-screen-only">
        {t('qr.title')}
      </DialogTitle>
      {/* Focusable, so the keyboard can scroll it on a small screen. */}
      <DialogContent tabIndex={0} role="region" aria-labelledby="attendance-qr-title">
        <div className="attendance-qr-screen-only">
          <Typography variant="body2" sx={{ lineHeight: 1.6 }}>
            {t('qr.intro')}
          </Typography>
          <Alert severity="info" role="note" sx={{ my: 2 }}>
            {t('qr.caveat')}
          </Alert>
        </div>
        <Box
          data-testid="attendance-qr"
          data-url={url}
          sx={{ p: 2, textAlign: 'center', bgcolor: '#fff', color: '#000', borderRadius: '12px' }}
        >
          <Typography sx={{ fontSize: 24, fontWeight: 700, overflowWrap: 'anywhere' }}>{workspaceName}</Typography>
          <QrCode
            url={url}
            label={t('qr.image', { url })}
            sx={{ maxWidth: 260, '@media print': { maxWidth: '14cm' } }}
          />
          <Typography sx={{ fontSize: 18 }}>{t('qr.poster')}</Typography>
        </Box>
      </DialogContent>
      <DialogActions className="attendance-qr-screen-only">
        <Button onClick={onClose} data-testid="attendance-qr-close">
          {t('qr.close')}
        </Button>
        <Button variant="contained" onClick={() => window.print()} data-testid="attendance-qr-print">
          {t('qr.print')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
