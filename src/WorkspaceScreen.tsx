import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { type Theme, alpha } from '@mui/material/styles'
import type { User } from 'firebase/auth'
import { type FormEvent, lazy, Suspense, useEffect, useRef, useState } from 'react'
import { deleteCurrentAccount, getReauthMethod, sendVerificationEmail } from './lib/auth'
import { type Catalog, subscribeToCatalog } from './lib/catalog'
import { localeWeekStart, type WeekStart, weekdayName } from './lib/dates'
import { setPageTitle } from './lib/documentTitle'
import { readableError } from './lib/errors'
import { isFeatureEnabled } from './lib/featureFlags'
import { usePendingLeaveCount } from './usePendingLeaveCount'
import { clearInviteParamsFromAddressBar, hasInviteParams } from './lib/inviteLink'
import {
  type SetupItem,
  type SetupStep,
  type TeamSize,
  dismissSetupReminder,
  isSetupReminderDismissed,
  setupItemsLeft,
} from './lib/onboarding'
import {
  type Workspace,
  acceptWorkspaceInvitation,
  canSeeAllEntries,
  createWorkspace,
  getSavedWorkspaceId,
  loadWorkspaces,
  saveActiveWorkspaceId,
  subscribeToMembershipStatus,
  subscribeToTeamSize,
} from './lib/workspaces'
import { type WorkspaceView, DEFAULT_VIEW, canOpenView, isWorkspaceView, resolveView } from './lib/workspaceViews'
import { AccountMenu } from './AccountMenu'
import { type SettingsSection, settingsSectionFromHash } from './lib/settingsSections'
import { AppShell, NavIcon, type NavItem } from './AppShell'
import { ICON_PATHS } from './iconPaths'
import { ProfileLanguageMenu } from './ProfileLanguageMenu'
import { i18n, useAppLanguage, useTranslation } from './i18n'
import { Brand } from './Brand'
import { CatalogPanel } from './CatalogPanel'
import type { SetupSummary } from './SetupWizard'
import { TimeEntriesPanel } from './TimeEntriesPanel'
import { TimerBar } from './TimerBar'
import { TimesheetDashboard } from './TimesheetDashboard'
import { SettingsView } from './SettingsView'
import { CompactWorkspaceSwitcher, WorkspaceSwitcher } from './WorkspaceSwitcher'
import { FormMessage, LoadingState } from './ui'
import { useEmailVerified } from './useEmailVerified'
import { useFocusViewHeading } from './useFocusViewHeading'

// Reports, budgets, and member management are visited less often, so they load on demand to keep the initial bundle small.
const ClockBar = lazy(() => import('./ClockBar').then((module) => ({ default: module.ClockBar })))
const AttendancePanel = lazy(() => import('./AttendancePanel').then((module) => ({ default: module.AttendancePanel })))
const ReportsPanel = lazy(() => import('./ReportsPanel').then((module) => ({ default: module.ReportsPanel })))
const MemberManagementPanel = lazy(() =>
  import('./MemberManagementPanel').then((module) => ({ default: module.MemberManagementPanel })),
)
const BudgetsPanel = lazy(() => import('./BudgetsPanel').then((module) => ({ default: module.BudgetsPanel })))
const MyBudgetsPanel = lazy(() => import('./MyBudgetsPanel').then((module) => ({ default: module.MyBudgetsPanel })))
const TeamBudgetsPanel = lazy(() =>
  import('./TeamBudgetsPanel').then((module) => ({ default: module.TeamBudgetsPanel })),
)
const TimeOffPanel = lazy(() => import('./TimeOffPanel').then((module) => ({ default: module.TimeOffPanel })))
const TeamTimeOffPanel = lazy(() =>
  import('./TeamTimeOffPanel').then((module) => ({ default: module.TeamTimeOffPanel })),
)
const TimeOffApprovalsPanel = lazy(() =>
  import('./TimeOffApprovalsPanel').then((module) => ({ default: module.TimeOffApprovalsPanel })),
)
const RatesPanel = lazy(() => import('./RatesPanel').then((module) => ({ default: module.RatesPanel })))
const InvoicesPanel = lazy(() => import('./InvoicesPanel').then((module) => ({ default: module.InvoicesPanel })))
// Setup runs once per workspace, right after it is created.
const SetupWizard = lazy(() => import('./SetupWizard').then((module) => ({ default: module.SetupWizard })))

// Reports holds wide filter rows and an entries table, so it gets the most room; the cap keeps
// rows readable on ultra-wide monitors.
function mainMaxWidth(view: WorkspaceView | null): number {
  if (view === 'reports') return 1440
  if (view === 'dashboard' || view === 'team-budgets') return 1120
  return 960
}

// Target of the "Skip to main content" link.
const MAIN_ID = 'main-content'

// The current page lives in the URL hash so refreshes and the back button keep it.
// A view may carry a sub-page after a '/', e.g. #settings/integrations, and its own state after a '?',
// e.g. #reports?group=client.
function viewFromHash(): WorkspaceView | null {
  const hash = window.location.hash.slice(1).split('?')[0].split('/')[0]
  return isWorkspaceView(hash) ? hash : null
}

export function WorkspaceScreen({ user }: { user: User }) {
  const { t } = useTranslation()
  const language = useAppLanguage()
  // undefined until the first membership read finishes, so an empty list really means "no workspace yet".
  const [workspaces, setWorkspaces] = useState<Workspace[] | undefined>()
  const [activeId, setActiveId] = useState<string | null>(getSavedWorkspaceId(user.uid))
  const [workspaceName, setWorkspaceName] = useState('')
  const [weekStartsOn, setWeekStartsOn] = useState<WeekStart>(() => localeWeekStart(navigator.language))
  // Opened from an invitation email: onboarding leads with joining, and the link is filled in.
  const [arrivedWithInvite] = useState(() => hasInviteParams(window.location.href))
  const [inviteLink, setInviteLink] = useState(() => (arrivedWithInvite ? window.location.href : ''))
  const [showCreateWorkspace, setShowCreateWorkspace] = useState(false)
  const emailVerified = useEmailVerified(user)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // The latest catalog snapshot, tagged with the workspace it belongs to.
  const [loadedCatalog, setLoadedCatalog] = useState<{ workspaceId: string; catalog: Catalog } | null>(null)
  // False until the active workspace's catalog has loaded, so an empty catalog really means "nothing added yet".
  const catalogReady = !!activeId && loadedCatalog?.workspaceId === activeId
  const catalog = catalogReady ? loadedCatalog.catalog : EMPTY_CATALOG
  // The workspace whose guided setup is showing, if any.
  const [setupWorkspaceId, setSetupWorkspaceId] = useState<string | null>(null)
  const [setupStartStep, setSetupStartStep] = useState<SetupStep>('client')
  // The latest member and invitation counts, tagged with the workspace they belong to.
  const [loadedTeam, setLoadedTeam] = useState<{ workspaceId: string; team: TeamSize } | null>(null)
  const [dismissedReminders, setDismissedReminders] = useState<string[]>([])
  const [view, setView] = useState<WorkspaceView>(() => viewFromHash() ?? (inviteLink ? 'settings' : DEFAULT_VIEW))
  // An invitation link lands on Settings › Workspace, where the join form is.
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(
    () => settingsSectionFromHash(window.location.hash) ?? (inviteLink && !viewFromHash() ? 'workspace' : null),
  )
  // Bumped on every navigation (not on first load), which moves focus to the new view's heading.
  const [navigationCount, setNavigationCount] = useState(0)
  const mainRef = useRef<HTMLElement>(null)
  useFocusViewHeading(mainRef, navigationCount)

  useEffect(() => {
    // Back and forward buttons; navigate() below also changes the hash, which lands here as well.
    let previousView = viewFromHash()
    const syncView = () => {
      const next = viewFromHash()
      setView(next ?? DEFAULT_VIEW)
      setSettingsSection(settingsSectionFromHash(window.location.hash))
      // Switching between Settings tabs keeps focus on the tab bar instead of jumping to the page heading.
      if (next !== previousView) setNavigationCount((count) => count + 1)
      previousView = next
    }
    window.addEventListener('hashchange', syncView)
    return () => window.removeEventListener('hashchange', syncView)
  }, [])

  useEffect(() => {
    if (!activeId) return
    return subscribeToCatalog(
      activeId,
      (next) => setLoadedCatalog({ workspaceId: activeId, catalog: next }),
      (loadError) => setError(readableError(loadError)),
    )
  }, [activeId])

  async function refreshWorkspaces() {
    const found = await loadWorkspaces(user)
    setWorkspaces(found)
    const requestedId = getSavedWorkspaceId(user.uid)
    if (requestedId && found.some((workspace) => workspace.id === requestedId)) setActiveId(requestedId)
    else if (found[0]) {
      setActiveId(found[0].id)
      saveActiveWorkspaceId(user.uid, found[0].id)
    } else setActiveId(null)
  }

  useEffect(() => {
    if (!activeId) return
    return subscribeToMembershipStatus(activeId, user.uid, () => {
      void refreshWorkspaces().catch((loadError: unknown) => setError(readableError(loadError)))
    })
    // Follow the currently selected workspace membership.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, user.uid])

  useEffect(() => {
    // refreshWorkspaces awaits the load before it sets any state, so nothing here renders synchronously.
    // oxlint-disable-next-line react/set-state-in-effect
    void refreshWorkspaces().catch((loadError: unknown) => {
      setError(readableError(loadError))
      setWorkspaces((current) => current ?? [])
    })
    // Initial membership load for this authenticated account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.uid])

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setError('')
    try {
      const id = await createWorkspace(user, workspaceName, weekStartsOn)
      setWorkspaceName('')
      setActiveId(id)
      setSetupStartStep('client')
      setSetupWorkspaceId(id)
      await refreshWorkspaces()
    } catch (requestError) {
      setError(readableError(requestError))
    } finally {
      setPending(false)
    }
  }

  async function handleAcceptInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setError('')
    setNotice('')
    try {
      const url = new URL(inviteLink)
      const workspaceId = url.searchParams.get('workspace')
      const invitationId = url.searchParams.get('invite')
      const token = url.searchParams.get('token')
      if (!workspaceId || !invitationId || !token) throw new Error(t('errors.invalidInviteLink'))
      await acceptWorkspaceInvitation(user, workspaceId, invitationId, token)
      // The token is single-use and secret, so it should not stay in the address bar or browser history.
      clearInviteParamsFromAddressBar()
      setInviteLink('')
      await refreshWorkspaces()
      setNotice(t('workspace.joined'))
    } catch (requestError) {
      setError(readableError(requestError))
    } finally {
      setPending(false)
    }
  }

  async function handleDeleteAccount() {
    const method = getReauthMethod(user)
    setError('')
    if (!method) {
      setError(t('workspace.deleteAccount.needsReauthMethod'))
      return
    }
    const confirmed = window.confirm(
      `${t('workspace.deleteAccount.confirm')}\n\n${method === 'google' ? t('workspace.deleteAccount.confirmGoogle') : t('workspace.deleteAccount.confirmPassword')}`,
    )
    if (!confirmed) return
    let password: string | undefined
    if (method === 'password') {
      const entered = window.prompt(t('workspace.deleteAccount.enterPassword'))
      if (entered === null) return
      if (!entered) {
        setError(t('workspace.deleteAccount.enterPassword'))
        return
      }
      password = entered
    }
    setPending(true)
    try {
      await deleteCurrentAccount(user, method, password)
    } catch (requestError) {
      setError(t('workspace.deleteAccount.failed', { reason: readableError(requestError) }))
    } finally {
      setPending(false)
    }
  }

  const activeWorkspace = workspaces?.find((workspace) => workspace.id === activeId)
  const isOwner = activeWorkspace?.role === 'owner'

  useEffect(() => {
    if (!activeId || !isOwner) return
    return subscribeToTeamSize(
      activeId,
      (next) => setLoadedTeam({ workspaceId: activeId, team: next }),
      (loadError) => setError(readableError(loadError)),
    )
  }, [activeId, isOwner])
  // The active workspace's member and invitation counts, for owners; undefined until loaded.
  const team = isOwner && loadedTeam?.workspaceId === activeId ? loadedTeam.team : undefined
  const seesAllEntries = canSeeAllEntries(activeWorkspace?.role)
  const budgetsEnabled = isFeatureEnabled('budgets')
  const timeOffEnabled = isFeatureEnabled('timeOff')
  const invoicingEnabled = isFeatureEnabled('invoicing')
  const attendanceFlag = isFeatureEnabled('attendance')
  const attendanceEnabled = attendanceFlag && activeWorkspace?.attendanceEnabled === true
  const viewAccess = { isOwner, seesAllEntries, budgetsEnabled, timeOffEnabled, invoicingEnabled, attendanceEnabled }
  // Requests the signed-in owner or manager can decide, for the badge on Time-off approvals.
  const pendingLeaveCount = usePendingLeaveCount(
    timeOffEnabled && seesAllEntries ? activeWorkspace?.id : undefined,
    user.uid,
  )
  const currentView = resolveView(view, viewAccess)
  const allNavItems: NavItem<WorkspaceView>[] = [
    {
      value: 'timesheet',
      label: t('nav.timesheet'),
      icon: <NavIcon>{ICON_PATHS.timesheet}</NavIcon>,
      section: t('nav.sectionTrack'),
    },
    {
      value: 'attendance',
      label: t('nav.attendance'),
      icon: <NavIcon>{ICON_PATHS.attendance}</NavIcon>,
      section: t('nav.sectionTrack'),
    },
    {
      value: 'dashboard',
      label: seesAllEntries ? t('nav.teamDashboard') : t('nav.dashboard'),
      icon: <NavIcon>{ICON_PATHS.dashboard}</NavIcon>,
      section: t('nav.sectionAnalyze'),
    },
    {
      value: 'reports',
      label: t('nav.reports'),
      icon: <NavIcon>{ICON_PATHS.reports}</NavIcon>,
      section: t('nav.sectionAnalyze'),
    },
    {
      value: 'my-budgets',
      label: t('nav.myBudgets'),
      icon: <NavIcon>{ICON_PATHS.myBudgets}</NavIcon>,
      section: t('nav.sectionAnalyze'),
    },
    {
      value: 'team-budgets',
      label: t('nav.budgetProgress'),
      icon: <NavIcon>{ICON_PATHS.teamBudgets}</NavIcon>,
      section: t('nav.sectionAnalyze'),
    },
    {
      value: 'time-off',
      label: t('nav.timeOff'),
      icon: <NavIcon>{ICON_PATHS.timeOff}</NavIcon>,
      section: t('nav.sectionTrack'),
    },
    {
      value: 'time-off-approvals',
      label: t('nav.timeOffApprovals'),
      icon: <NavIcon>{ICON_PATHS.timeOffApprovals}</NavIcon>,
      section: t('nav.sectionManage'),
      badgeLabel: t('nav.pendingCount', { count: pendingLeaveCount }),
      badge: pendingLeaveCount > 0 && (
        <Box
          component="span"
          sx={{
            display: 'inline-flex',
            minWidth: 20,
            height: 20,
            px: 0.75,
            borderRadius: '10px',
            alignItems: 'center',
            justifyContent: 'center',
            bgcolor: 'warning.main',
            color: 'warning.contrastText',
            fontSize: 12,
            fontWeight: 700,
          }}
        >
          {pendingLeaveCount}
        </Box>
      ),
    },
    {
      value: 'team-time-off',
      label: t('nav.teamTimeOff'),
      icon: <NavIcon>{ICON_PATHS.teamTimeOff}</NavIcon>,
      section: t('nav.sectionManage'),
    },
    {
      value: 'budgets',
      label: t('nav.budgets'),
      icon: <NavIcon>{ICON_PATHS.budgets}</NavIcon>,
      section: t('nav.sectionManage'),
    },
    {
      value: 'catalog',
      label: t('nav.catalog'),
      icon: <NavIcon>{ICON_PATHS.catalog}</NavIcon>,
      section: t('nav.sectionManage'),
    },
    {
      value: 'rates',
      label: t('nav.rates'),
      icon: <NavIcon>{ICON_PATHS.rates}</NavIcon>,
      section: t('nav.sectionManage'),
    },
    {
      value: 'invoices',
      label: t('nav.invoices'),
      icon: <NavIcon>{ICON_PATHS.invoices}</NavIcon>,
      section: t('nav.sectionManage'),
    },
    {
      value: 'members',
      label: t('nav.members'),
      icon: <NavIcon>{ICON_PATHS.members}</NavIcon>,
      section: t('nav.sectionManage'),
    },
    {
      value: 'settings',
      label: t('nav.settings'),
      icon: <NavIcon>{ICON_PATHS.settings}</NavIcon>,
      section: t('nav.sectionAccount'),
    },
  ]
  const navItems = activeWorkspace ? allNavItems.filter((item) => canOpenView(item.value, viewAccess)) : []

  function navigate(next: WorkspaceView, section?: SettingsSection) {
    setError('')
    setNotice('')
    // Leaving setup through the sidebar counts as skipping it; the reminder card offers it again.
    setSetupWorkspaceId(null)
    window.location.hash = section ? `${next}/${section}` : next
    setView(next)
    setSettingsSection(section ?? null)
    setNavigationCount((count) => count + 1)
  }

  function openSettingsSection(section: SettingsSection) {
    setError('')
    setNotice('')
    window.location.hash = `settings/${section}`
    setSettingsSection(section)
  }

  const isShowingView = activeWorkspace !== undefined && setupWorkspaceId !== activeWorkspace.id
  const viewLabel = isShowingView ? allNavItems.find((item) => item.value === currentView)?.label : undefined
  const documentTitle =
    viewLabel && activeWorkspace ? t('shell.documentTitle', { view: viewLabel, workspace: activeWorkspace.name }) : null
  useEffect(() => {
    setPageTitle(documentTitle)
  }, [documentTitle])
  useEffect(() => () => setPageTitle(null), [])

  const setupItems: SetupItem[] =
    activeWorkspace && catalogReady ? setupItemsLeft(activeWorkspace.role, catalog, team) : []
  const showSetupReminder =
    activeWorkspace !== undefined &&
    setupItems.length > 0 &&
    !dismissedReminders.includes(activeWorkspace.id) &&
    !isSetupReminderDismissed(user.uid, activeWorkspace.id)

  function finishSetup(summary: SetupSummary) {
    navigate('dashboard')
    setNotice(setupNotice(summary))
  }

  const createWorkspaceCard = (
    <Paper
      id="create-workspace-card"
      component="form"
      variant="outlined"
      onSubmit={handleCreate}
      aria-busy={pending}
      sx={onboardingCardSx}
    >
      <Box
        component="span"
        aria-hidden="true"
        sx={{ ...cardIconSx, bgcolor: 'app.accentSoft', color: 'app.accentSoftText' }}
      >
        ✳
      </Box>
      <Typography variant="h2" data-testid="onboarding-heading" sx={{ fontSize: 23 }}>
        {t('workspace.createTitle')}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {t('workspace.createIntro')}
      </Typography>
      <TextField
        label={t('workspace.name')}
        value={workspaceName}
        onChange={(event) => setWorkspaceName(event.target.value)}
        required
        placeholder={t('workspace.namePlaceholder')}
        slotProps={{ htmlInput: { maxLength: 80, 'data-testid': 'onboarding-workspace-name' } }}
      />
      <div>
        <Typography id="week-start-label" variant="body2" color="text.secondary" sx={{ mb: 0.75 }}>
          {t('workspace.weekStartsOn')}
        </Typography>
        <ToggleButtonGroup
          aria-labelledby="week-start-label"
          exclusive
          size="small"
          color="primary"
          value={weekStartsOn}
          onChange={(_, value: WeekStart | null) => {
            // Ignore clicks on the selected button so one option always stays chosen.
            if (value !== null) setWeekStartsOn(value)
          }}
          disabled={pending}
        >
          <ToggleButton value={1} sx={{ px: 2 }}>
            {weekdayName('mon', 'long', language)}
          </ToggleButton>
          <ToggleButton value={0} sx={{ px: 2 }}>
            {weekdayName('sun', 'long', language)}
          </ToggleButton>
        </ToggleButtonGroup>
      </div>
      <Button variant="contained" type="submit" disabled={pending} data-testid="onboarding-submit">
        {t('workspace.create')}
      </Button>
    </Paper>
  )

  const joinInvitationCard = (
    <Paper component="form" variant="outlined" onSubmit={handleAcceptInvite} aria-busy={pending} sx={onboardingCardSx}>
      <Box
        component="span"
        aria-hidden="true"
        sx={{ ...cardIconSx, bgcolor: 'app.warmSoft', color: 'app.warmSoftText' }}
      >
        ↗
      </Box>
      <Typography variant="h2" sx={{ fontSize: 23 }}>
        {arrivedWithInvite ? t('workspace.joinTeamTitle') : t('workspace.joinTitle')}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {arrivedWithInvite ? t('workspace.joinInvitedIntro') : t('workspace.joinIntro')}
      </Typography>
      <TextField
        label={t('workspace.invitationLink')}
        type="url"
        value={inviteLink}
        onChange={(event) => setInviteLink(event.target.value)}
        required
        placeholder="https://…?workspace=…&invite=…&token=…"
        helperText={emailVerified ? undefined : t('workspace.verifyBeforeAccepting')}
      />
      <Button variant={arrivedWithInvite ? 'contained' : 'outlined'} type="submit" disabled={pending || !emailVerified}>
        {t('workspace.acceptInvitation')}
      </Button>
    </Paper>
  )

  const joinWorkspaceForm = (
    <Paper
      component="form"
      variant="outlined"
      onSubmit={handleAcceptInvite}
      sx={{
        display: 'grid',
        gap: 1.5,
        maxWidth: 750,
        mx: 'auto',
        mt: 2.25,
        p: { xs: 2.25, sm: 4 },
        borderRadius: '18px',
      }}
    >
      <div>
        <Typography variant="h2" sx={{ fontSize: 22 }}>
          {t('workspace.joinAnotherTitle')}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {t('workspace.joinAnotherIntro')}
        </Typography>
      </div>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
        <TextField
          type="url"
          value={inviteLink}
          onChange={(event) => setInviteLink(event.target.value)}
          required
          placeholder="https://…?workspace=…&invite=…&token=…"
          slotProps={{ htmlInput: { 'aria-label': t('workspace.invitationLink') } }}
        />
        <Button variant="outlined" type="submit" disabled={pending || !emailVerified} sx={{ flex: '0 0 auto' }}>
          {t('workspace.acceptInvitation')}
        </Button>
      </Stack>
    </Paper>
  )

  const workspaceSwitcher = workspaces ? (
    <WorkspaceSwitcher
      workspaces={workspaces}
      activeId={activeId}
      onChange={(workspaceId) => {
        setSetupWorkspaceId(null)
        setActiveId(workspaceId)
        saveActiveWorkspaceId(user.uid, workspaceId)
      }}
    />
  ) : null

  const compactWorkspaceSwitcher =
    workspaces && workspaces.length > 0 ? (
      <CompactWorkspaceSwitcher name={activeWorkspace?.name} canSwitch={workspaces.length > 1} />
    ) : null

  const compactSidebarFooter = (
    <>
      <AccountMenu user={user} compact />
      <ProfileLanguageMenu
        user={user}
        iconOnly
        sx={{
          color: 'app.sidebar.text',
          '&:hover': { bgcolor: (theme) => alpha(theme.palette.app.sidebar.strong, 0.09) },
        }}
      />
    </>
  )

  const sidebarFooter = (
    <Stack spacing={1.25}>
      <AccountMenu user={user} />
      <ProfileLanguageMenu
        user={user}
        sx={{
          minHeight: 36,
          color: 'app.sidebar.text',
          justifyContent: 'flex-start',
          px: 1,
          '&:hover': { bgcolor: (theme) => alpha(theme.palette.app.sidebar.strong, 0.09) },
        }}
      />
    </Stack>
  )

  return (
    <AppShell
      brand={<Brand tone="light" />}
      header={workspaceSwitcher}
      topBar={
        activeWorkspace && (
          <>
            <TimerBar key={activeWorkspace.id} user={user} workspaceId={activeWorkspace.id} catalog={catalog} />
            {attendanceFlag && (
              <Suspense fallback={null}>
                <ClockBar
                  key={activeWorkspace.id}
                  workspaceId={activeWorkspace.id}
                  userId={user.uid}
                  enabled={attendanceEnabled}
                />
              </Suspense>
            )}
          </>
        )
      }
      items={navItems}
      active={activeWorkspace && setupWorkspaceId !== activeWorkspace.id ? currentView : null}
      onNavigate={navigate}
      footer={sidebarFooter}
      compactBrand={<Brand tone="light" compact />}
      compactHeader={compactWorkspaceSwitcher}
      compactFooter={compactSidebarFooter}
      mainId={MAIN_ID}
    >
      <Box
        component="main"
        id={MAIN_ID}
        ref={mainRef}
        data-testid="main"
        data-view={activeWorkspace ? currentView : undefined}
        tabIndex={-1}
        sx={{
          // Focus lands here (and on the view's h1) only from the skip link or after navigating, never by Tab.
          '&:focus, & h1:focus': { outline: 'none' },
          width: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 36px)', md: 'calc(100% - 64px)' },
          maxWidth: mainMaxWidth(activeWorkspace ? currentView : null),
          mx: 'auto',
          pt: { xs: 3, md: 5 },
          pb: 5,
        }}
      >
        {error && <FormMessage severity="error">{error}</FormMessage>}
        {notice && (
          <FormMessage severity="success" testId="workspace-notice">
            {notice}
          </FormMessage>
        )}
        {!emailVerified && <EmailVerificationNotice user={user} />}
        {activeWorkspace && setupWorkspaceId === activeWorkspace.id ? (
          <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
            <SetupWizard
              workspaceId={activeWorkspace.id}
              workspaceName={activeWorkspace.name}
              catalog={catalog}
              initialStep={setupStartStep}
              onFinish={finishSetup}
            />
          </Suspense>
        ) : activeWorkspace ? (
          <>
            {showSetupReminder && (currentView === 'timesheet' || currentView === 'dashboard') && (
              <SetupReminder
                items={setupItems}
                onContinue={(item) => {
                  setNotice('')
                  setSetupStartStep(item === 'invite' ? 'invite' : 'client')
                  setSetupWorkspaceId(activeWorkspace.id)
                }}
                onDismiss={() => {
                  dismissSetupReminder(user.uid, activeWorkspace.id)
                  setDismissedReminders((current) => [...current, activeWorkspace.id])
                }}
              />
            )}
            {currentView === 'timesheet' && (
              <TimeEntriesPanel
                user={user}
                workspaceId={activeWorkspace.id}
                isOwner={isOwner}
                weekStartsOn={activeWorkspace.weekStartsOn}
                catalog={catalog}
              />
            )}
            {currentView === 'attendance' && (
              <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
                <AttendancePanel
                  key={activeWorkspace.id}
                  workspaceId={activeWorkspace.id}
                  workspaceName={activeWorkspace.name}
                  userId={user.uid}
                  seesAllEntries={seesAllEntries}
                  weekStartsOn={activeWorkspace.weekStartsOn}
                />
              </Suspense>
            )}
            {currentView === 'dashboard' && (
              <TimesheetDashboard
                key={activeWorkspace.id}
                user={user}
                workspaceId={activeWorkspace.id}
                canSeeAllEntries={seesAllEntries}
                isOwner={isOwner}
                weekStartsOn={activeWorkspace.weekStartsOn}
                catalog={catalog}
              />
            )}
            {currentView === 'reports' && (
              <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
                <ReportsPanel
                  user={user}
                  workspaceId={activeWorkspace.id}
                  workspaceName={activeWorkspace.name}
                  canSeeAllEntries={seesAllEntries}
                  catalog={catalog}
                />
              </Suspense>
            )}
            {currentView === 'my-budgets' && (
              <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
                <MyBudgetsPanel
                  key={activeWorkspace.id}
                  workspaceId={activeWorkspace.id}
                  userId={user.uid}
                  memberTimeZone={activeWorkspace.timezone}
                  weekStartsOn={activeWorkspace.weekStartsOn}
                  timeOffEnabled={timeOffEnabled}
                  onManageBudgets={seesAllEntries ? () => navigate('budgets') : undefined}
                />
              </Suspense>
            )}
            {currentView === 'team-budgets' && (
              <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
                <TeamBudgetsPanel
                  key={activeWorkspace.id}
                  workspaceId={activeWorkspace.id}
                  weekStartsOn={activeWorkspace.weekStartsOn}
                  timeOffEnabled={timeOffEnabled}
                  onManageBudgets={() => navigate('budgets')}
                />
              </Suspense>
            )}
            {currentView === 'budgets' && (
              <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
                <BudgetsPanel key={activeWorkspace.id} workspaceId={activeWorkspace.id} catalog={catalog} />
              </Suspense>
            )}
            {currentView === 'time-off' && (
              <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
                <TimeOffPanel
                  key={activeWorkspace.id}
                  workspaceId={activeWorkspace.id}
                  userId={user.uid}
                  memberTimeZone={activeWorkspace.timezone}
                />
              </Suspense>
            )}
            {currentView === 'time-off-approvals' && (
              <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
                <TimeOffApprovalsPanel
                  key={activeWorkspace.id}
                  workspaceId={activeWorkspace.id}
                  userId={user.uid}
                  role={activeWorkspace.role}
                  memberTimeZone={activeWorkspace.timezone}
                />
              </Suspense>
            )}
            {currentView === 'team-time-off' && (
              <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
                <TeamTimeOffPanel
                  key={activeWorkspace.id}
                  workspaceId={activeWorkspace.id}
                  memberTimeZone={activeWorkspace.timezone}
                  pendingCount={pendingLeaveCount}
                  onOpenApprovals={() => navigate('time-off-approvals')}
                />
              </Suspense>
            )}
            {currentView === 'catalog' && <CatalogPanel workspaceId={activeWorkspace.id} />}
            {currentView === 'rates' && (
              <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
                <RatesPanel
                  key={activeWorkspace.id}
                  workspaceId={activeWorkspace.id}
                  currentUserId={user.uid}
                  catalog={catalog}
                />
              </Suspense>
            )}
            {currentView === 'invoices' && (
              <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
                <InvoicesPanel
                  key={activeWorkspace.id}
                  workspaceId={activeWorkspace.id}
                  catalog={catalog}
                  onOpenSettings={() => navigate('settings', 'integrations')}
                />
              </Suspense>
            )}
            {currentView === 'members' && (
              <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
                <MemberManagementPanel
                  key={activeWorkspace.id}
                  workspaceId={activeWorkspace.id}
                  currentUserId={user.uid}
                />
              </Suspense>
            )}
            {currentView === 'settings' && (
              <SettingsView
                user={user}
                workspace={activeWorkspace}
                workspaceCount={workspaces?.length ?? 0}
                catalog={catalog}
                requestedSection={settingsSection}
                onSectionChange={openSettingsSection}
                onWorkspaceSaved={refreshWorkspaces}
                joinWorkspaceForm={joinWorkspaceForm}
                deleteAccount={
                  <Stack
                    direction={{ xs: 'column', sm: 'row' }}
                    sx={{
                      maxWidth: 750,
                      mx: 'auto',
                      alignItems: { xs: 'flex-start', sm: 'center' },
                      justifyContent: 'space-between',
                      gap: { xs: 0.75, sm: 2 },
                      mt: 4,
                      pt: 2,
                      borderTop: 1,
                      borderColor: 'divider',
                    }}
                  >
                    <Button size="small" color="error" onClick={() => void handleDeleteAccount()} disabled={pending}>
                      {t('workspace.deleteAccount.action')}
                    </Button>
                    <Typography variant="caption" color="text.secondary">
                      {t('workspace.deleteAccount.dataStays')}
                    </Typography>
                  </Stack>
                }
              />
            )}
          </>
        ) : workspaces === undefined ? (
          <LoadingState label={t('workspace.loading')} sx={{ py: 8 }} />
        ) : (
          <Box component="section" sx={{ maxWidth: 860, mx: 'auto', mt: 3 }}>
            <Box sx={{ mb: 3.75 }}>
              <Typography variant="overline" component="p">
                {t('workspace.setupKicker')}
              </Typography>
              <Typography variant="h1" sx={{ my: 1.5 }}>
                {t('workspace.setupTitle')}
              </Typography>
              <Typography color="text.secondary" sx={{ maxWidth: 530, lineHeight: 1.6 }}>
                Hi {user.displayName?.trim().split(/\s+/)[0] || 'there'} —{' '}
                {arrivedWithInvite
                  ? 'you’ve been invited to join a workspace.'
                  : 'create a new workspace or join one you’ve been invited to.'}
              </Typography>
            </Box>
            {arrivedWithInvite ? (
              <Box sx={{ display: 'grid', gap: 2, maxWidth: 560 }}>
                {joinInvitationCard}
                <Button
                  variant="text"
                  onClick={() => setShowCreateWorkspace((shown) => !shown)}
                  aria-expanded={showCreateWorkspace}
                  aria-controls="create-workspace-card"
                  sx={{ justifySelf: 'start' }}
                >
                  or create your own workspace {showCreateWorkspace ? '▾' : '▸'}
                </Button>
                {showCreateWorkspace && createWorkspaceCard}
              </Box>
            ) : (
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
                {createWorkspaceCard}
                {joinInvitationCard}
              </Box>
            )}
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              sx={{
                alignItems: { xs: 'flex-start', sm: 'center' },
                justifyContent: 'space-between',
                gap: { xs: 0.75, sm: 2 },
                mt: 6,
                pt: 2,
                borderTop: 1,
                borderColor: 'divider',
              }}
            >
              <Button size="small" color="error" onClick={() => void handleDeleteAccount()} disabled={pending}>
                {t('workspace.deleteAccount.action')}
              </Button>
              <Typography variant="caption" color="text.secondary">
                {t('workspace.deleteAccount.dataStays')}
              </Typography>
            </Stack>
          </Box>
        )}
      </Box>
    </AppShell>
  )
}

const EMPTY_CATALOG: Catalog = { clients: [], projects: [], tasks: [] }

// Without a project there is nothing to track yet; the setup reminder covers that case instead.
function setupNotice({ projectName, taskName, invitedCount = 0 }: SetupSummary): string {
  const target = taskName ?? projectName
  const { t } = i18n
  const invited = invitedCount > 0 ? t('workspace.invitationsPending', { count: invitedCount }) : ''
  const tracking = target ? t('workspace.setupDone', { target }) : ''
  return [tracking, invited].filter(Boolean).join(' ')
}

function SetupReminder({
  items,
  onContinue,
  onDismiss,
}: {
  items: SetupItem[]
  onContinue: (item: SetupItem) => void
  onDismiss: () => void
}) {
  const { t } = useTranslation()
  return (
    <Alert
      severity="info"
      sx={{ maxWidth: 750, mx: 'auto', mb: 2.25, '& .MuiAlert-message': { flex: 1, minWidth: 0 } }}
      action={
        <Button size="small" color="inherit" onClick={onDismiss}>
          {t('workspace.dismiss')}
        </Button>
      }
    >
      {/* Not a heading: the reminder sits above the view's h1, which has to lead the outline. */}
      <Typography component="p" sx={{ fontWeight: 700, fontSize: 'inherit', mb: 0.75 }}>
        {t('workspace.finishSetup')}
      </Typography>
      <Box component="ul" sx={{ display: 'grid', gap: 1, m: 0, p: 0, listStyle: 'none' }}>
        {items.map((item) => (
          <Stack
            component="li"
            key={item}
            direction={{ xs: 'column', sm: 'row' }}
            sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between', gap: 1 }}
          >
            <span>{t(`workspace.setupItem.${item}Text`)}</span>
            <Button
              size="small"
              variant="outlined"
              color="inherit"
              onClick={() => onContinue(item)}
              sx={{ flex: '0 0 auto', alignSelf: { xs: 'flex-start', sm: 'center' } }}
            >
              {t(`workspace.setupItem.${item}Action`)}
            </Button>
          </Stack>
        ))}
      </Box>
    </Alert>
  )
}

const onboardingCardSx = {
  display: 'grid',
  alignContent: 'start',
  gap: 2,
  p: 3,
  borderRadius: '16px',
  bgcolor: (theme: Theme) => alpha(theme.palette.background.paper, 0.8),
}

const cardIconSx = { display: 'grid', width: 34, height: 34, placeItems: 'center', borderRadius: '11px', fontSize: 17 }

function EmailVerificationNotice({ user }: { user: User }) {
  const { t } = useTranslation()
  // Null shows the default prompt, so it follows a change of language.
  const [message, setMessage] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  return (
    <Alert
      severity="warning"
      role="status"
      sx={{ mb: 2.5, alignItems: 'center' }}
      action={
        <Button
          size="small"
          color="inherit"
          disabled={pending}
          onClick={() => {
            setPending(true)
            void sendVerificationEmail(user)
              .then(() => setMessage(t('workspace.verification.resent')))
              .catch((error: unknown) => setMessage(readableError(error)))
              .finally(() => setPending(false))
          }}
        >
          {t('workspace.verification.resend')}
        </Button>
      }
    >
      {message ?? t('workspace.verification.sent')}
    </Alert>
  )
}
