import Box from '@mui/material/Box'
import Chip from '@mui/material/Chip'
import Paper from '@mui/material/Paper'
import Tab from '@mui/material/Tab'
import Tabs from '@mui/material/Tabs'
import Typography from '@mui/material/Typography'
import { alpha } from '@mui/material/styles'
import type { User } from 'firebase/auth'
import { lazy, type ReactNode, Suspense } from 'react'
import { AppearancePanel } from './AppearancePanel'
import { LanguagePanel } from './LanguagePanel'
import { WorkspaceSettingsPanel } from './WorkspaceSettingsPanel'
import { useTranslation } from './i18n'
import type { Catalog } from './lib/catalog'
import { isFeatureEnabled } from './lib/featureFlags'
import { isGoogleCalendarAvailable } from './lib/googleCalendarConfig'
import { type SettingsSection, resolveSettingsSection, visibleSettingsSections } from './lib/settingsSections'
import { canSeeAllEntries, type Workspace } from './lib/workspaces'

// Integrations, the import and leave types are opened rarely, so they load on demand.
const GoogleCalendarPanel = lazy(() =>
  import('./GoogleCalendarPanel').then((module) => ({ default: module.GoogleCalendarPanel })),
)
const ClockifyImportPanel = lazy(() =>
  import('./ClockifyImportPanel').then((module) => ({ default: module.ClockifyImportPanel })),
)
const ConnectedAppsPanel = lazy(() =>
  import('./ConnectedAppsPanel').then((module) => ({ default: module.ConnectedAppsPanel })),
)
const InvoicingConnectionsCard = lazy(() =>
  import('./InvoicingConnectionsCard').then((module) => ({ default: module.InvoicingConnectionsCard })),
)
const AttendanceSettingsCard = lazy(() =>
  import('./AttendanceSettingsCard').then((module) => ({ default: module.AttendanceSettingsCard })),
)
const LeaveTypesPanel = lazy(() => import('./LeaveTypesPanel').then((module) => ({ default: module.LeaveTypesPanel })))

type Props = {
  user: User
  workspace: Workspace
  /** How many workspaces the user belongs to, to hint at the switcher when there is more than one. */
  workspaceCount: number
  catalog: Catalog
  /** The sub-page asked for in the address bar, if any. */
  requestedSection: SettingsSection | null
  onSectionChange: (section: SettingsSection) => void
  onWorkspaceSaved: () => Promise<void>
  /** The "Join another workspace" form, which shares its state with onboarding. */
  joinWorkspaceForm: ReactNode
  /** The "Delete account" row, which shares its state with the workspace screen. */
  deleteAccount: ReactNode
}

/** Settings, split into sub-pages behind a tab bar: Profile, Workspace, Integrations and Import. */
export function SettingsView({
  user,
  workspace,
  workspaceCount,
  catalog,
  requestedSection,
  onSectionChange,
  onWorkspaceSaved,
  joinWorkspaceForm,
  deleteAccount,
}: Props) {
  const { t } = useTranslation()
  const isOwner = workspace.role === 'owner'
  const seesAllEntries = canSeeAllEntries(workspace.role)
  const showInvoicing = isOwner && isFeatureEnabled('invoicing')
  const showLeaveTypes = isOwner && isFeatureEnabled('timeOff')
  const showAttendance = isOwner && isFeatureEnabled('attendance')
  const showGoogleCalendar = isGoogleCalendarAvailable()
  const showConnectedApps = isFeatureEnabled('mcp')
  const sections = visibleSettingsSections({
    seesAllEntries,
    hasIntegrations: showInvoicing || showGoogleCalendar || showConnectedApps,
  })
  const section = resolveSettingsSection(requestedSection, sections)

  return (
    <>
      <Box sx={{ maxWidth: 750, mx: 'auto', mt: 2.25 }}>
        <Typography variant="h2" component="h1">
          {t('settings.title')}
        </Typography>
        <Tabs
          value={section}
          onChange={(_, next: SettingsSection) => onSectionChange(next)}
          variant="scrollable"
          scrollButtons="auto"
          allowScrollButtonsMobile
          aria-label={t('settings.tabsLabel')}
          sx={{ mt: 1.5, borderBottom: 1, borderColor: 'divider' }}
        >
          {sections.map((value) => (
            <Tab
              key={value}
              value={value}
              label={t(`settings.tabs.${value}`)}
              id={`settings-tab-${value}`}
              aria-controls={`settings-panel-${value}`}
              data-testid={`settings-tab-${value}`}
            />
          ))}
        </Tabs>
      </Box>
      <Box
        role="tabpanel"
        id={`settings-panel-${section}`}
        aria-labelledby={`settings-tab-${section}`}
        data-testid={`settings-panel-${section}`}
      >
        {section === 'profile' && (
          <>
            <AppearancePanel user={user} />
            <LanguagePanel user={user} />
            {deleteAccount}
          </>
        )}
        {section === 'workspace' && (
          <>
            <WorkspaceSummary user={user} workspace={workspace} workspaceCount={workspaceCount} />
            <WorkspaceSettingsPanel key={workspace.id} workspace={workspace} onSaved={onWorkspaceSaved} />
            {showAttendance && (
              <Suspense fallback={null}>
                <AttendanceSettingsCard key={workspace.id} workspace={workspace} onSaved={onWorkspaceSaved} />
              </Suspense>
            )}
            {showLeaveTypes && (
              <Suspense fallback={null}>
                <LeaveTypesPanel key={workspace.id} workspaceId={workspace.id} />
              </Suspense>
            )}
            {joinWorkspaceForm}
          </>
        )}
        {section === 'integrations' && (
          <Suspense fallback={null}>
            {showGoogleCalendar && (
              <GoogleCalendarPanel key={workspace.id} user={user} workspaceId={workspace.id} catalog={catalog} />
            )}
            {showInvoicing && <InvoicingConnectionsCard key={workspace.id} workspaceId={workspace.id} />}
            {showConnectedApps && <ConnectedAppsPanel />}
          </Suspense>
        )}
        {section === 'import' && (
          <Suspense fallback={null}>
            <ClockifyImportPanel
              key={workspace.id}
              workspaceId={workspace.id}
              currentUserId={user.uid}
              catalog={catalog}
              defaultTimeZone={workspace.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'}
            />
          </Suspense>
        )}
      </Box>
    </>
  )
}

function WorkspaceSummary({
  user,
  workspace,
  workspaceCount,
}: {
  user: User
  workspace: Workspace
  workspaceCount: number
}) {
  const { t } = useTranslation()
  return (
    <Paper
      component="section"
      variant="outlined"
      aria-labelledby="workspace-summary-heading"
      sx={{ maxWidth: 750, mx: 'auto', mt: 2.25, p: { xs: 2.25, sm: 4 }, borderRadius: '18px' }}
    >
      <Typography variant="overline" component="p">
        {t('workspace.kicker')}
      </Typography>
      <Typography id="workspace-summary-heading" variant="h2" sx={{ my: 1, overflowWrap: 'anywhere' }}>
        {workspace.name}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.6 }}>
        {t('workspace.signedInAs', { email: user.email ?? '' })}
        {workspaceCount > 1 && ` ${t('workspace.switchHint')}`}
      </Typography>
      <Chip
        variant="outlined"
        color="success"
        icon={
          <Box
            component="span"
            sx={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              bgcolor: 'success.main',
              boxShadow: (theme) => `0 0 0 3px ${alpha(theme.palette.success.main, 0.13)}`,
            }}
          />
        }
        label={t(`workspace.role.${workspace.role}`)}
        sx={{ mt: 2, pl: 0.75 }}
      />
    </Paper>
  )
}
