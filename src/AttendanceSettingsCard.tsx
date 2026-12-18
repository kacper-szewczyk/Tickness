import FormControlLabel from '@mui/material/FormControlLabel'
import Switch from '@mui/material/Switch'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import { saveAttendanceSettings } from './lib/attendance'
import { readableError } from './lib/errors'
import type { Workspace } from './lib/workspaces'
import { FormMessage, SectionCard, SectionHeading } from './ui'

/** The owner's switch for clocking in and out in this workspace. */
export function AttendanceSettingsCard({ workspace, onSaved }: { workspace: Workspace; onSaved: () => Promise<void> }) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const [enabled, setEnabled] = useState(workspace.attendanceEnabled)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function handleChange(next: boolean) {
    if (pending) return
    setPending(true)
    setError('')
    setNotice('')
    setEnabled(next)
    try {
      await saveAttendanceSettings(workspace.id, next)
      setNotice(next ? t('settings.turnedOn') : t('settings.turnedOff'))
    } catch (saveError) {
      setEnabled(!next)
      setError(readableError(saveError))
      setPending(false)
      return
    }
    // The setting is saved by now, so a failed refresh must not put the switch back.
    await onSaved().catch((refreshError: unknown) => setError(readableError(refreshError)))
    setPending(false)
  }

  return (
    <SectionCard labelledBy="attendance-settings-heading" testId="attendance-settings">
      <SectionHeading id="attendance-settings-heading" kicker={t('settings.kicker')} title={t('settings.title')} />
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1, mb: 1.5, lineHeight: 1.6 }}>
        {t('settings.intro')}
      </Typography>
      <FormControlLabel
        control={
          <Switch
            checked={enabled}
            onChange={(_, next) => void handleChange(next)}
            slotProps={{ input: { 'aria-busy': pending, 'data-testid': 'attendance-enabled' } as object }}
          />
        }
        label={t('settings.toggle')}
      />
      <Typography variant="caption" color="text.secondary" component="p">
        {t('settings.reload')}
      </Typography>
      {error && <FormMessage severity="error">{error}</FormMessage>}
      {notice && (
        <FormMessage severity="success" testId="attendance-settings-notice">
          {notice}
        </FormMessage>
      )}
    </SectionCard>
  )
}
