import Box from '@mui/material/Box'
import { type User, onAuthStateChanged } from 'firebase/auth'
import { Suspense, lazy, useEffect, useState } from 'react'
import { auth } from './lib/firebase'
import { changeAppLanguage, currentLanguage, useAppLanguage, useTranslation } from './i18n'
import { isFeatureEnabled } from './lib/featureFlags'
import { subscribeToUserPreferences } from './lib/userPreferences'
import { AppVersionFooter } from './AppVersionFooter'
import { AuthScreen } from './AuthScreen'
import { WorkspaceScreen } from './WorkspaceScreen'
import { usePalette } from './paletteContext'
import { LoadingState } from './ui'

const McpConsentScreen = lazy(() =>
  import('./McpConsentScreen').then((module) => ({ default: module.McpConsentScreen })),
)

const KioskScreen = lazy(() => import('./KioskScreen').then((module) => ({ default: module.KioskScreen })))

const ClockScreen = lazy(() => import('./ClockScreen').then((module) => ({ default: module.ClockScreen })))

function App() {
  const [user, setUser] = useState<User | null>(auth.currentUser)
  const [authReady, setAuthReady] = useState(false)
  // An AI app sent the user here to approve a connection: after sign-in they see that instead of the workspace.
  // The consent screen validates the value, so the initial bundle only reads it.
  const [mcpRequestId] = useState(() => new URLSearchParams(window.location.search).get('mcpAuthRequest'))
  // The printed attendance QR code: after sign-in the user sees the clock-in screen of that workspace.
  const [clockWorkspaceId] = useState(() =>
    isFeatureEnabled('attendance') ? new URLSearchParams(window.location.search).get('clock') : null,
  )
  // A shared tablet, which is signed in as nobody.
  const [isKiosk] = useState(
    () => isFeatureEnabled('attendance') && new URLSearchParams(window.location.search).has('kiosk'),
  )
  const { applyPalette } = usePalette()
  const { t } = useTranslation()
  const language = useAppLanguage()
  const uid = user?.uid

  useEffect(
    () =>
      onAuthStateChanged(auth, (currentUser) => {
        setUser(currentUser)
        setAuthReady(true)
      }),
    [],
  )

  // Palette and language are per-user preferences stored on the profile, so they follow the user across devices.
  useEffect(() => {
    if (!uid) return
    return subscribeToUserPreferences(uid, ({ palette, language: saved }) => {
      applyPalette(palette)
      if (saved && saved !== currentLanguage())
        void changeAppLanguage(saved).catch((error: unknown) => console.error(error))
    })
  }, [uid, applyPalette])

  // Firebase Auth sends verification and password-reset emails in this language.
  useEffect(() => {
    auth.languageCode = language
  }, [language])

  if (!authReady)
    return (
      <Box component="main" sx={{ display: 'grid', minHeight: '100vh', placeItems: 'center' }}>
        <LoadingState label={t('app.loadingAccount')} />
      </Box>
    )
  if (isKiosk)
    return (
      <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
        <KioskScreen user={user} />
      </Suspense>
    )
  if (user && mcpRequestId)
    return (
      <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
        <McpConsentScreen user={user} requestId={mcpRequestId} />
      </Suspense>
    )
  if (user && clockWorkspaceId)
    return (
      <Suspense fallback={<LoadingState label={t('common.loading')} sx={{ py: 8 }} />}>
        <ClockScreen
          key={user.uid}
          user={user}
          workspaceId={clockWorkspaceId}
          kioskCode={new URLSearchParams(window.location.search).get('kiosk-code')}
        />
      </Suspense>
    )
  return (
    <>
      {user ? <WorkspaceScreen user={user} /> : <AuthScreen onAuthenticated={setUser} />}
      {!user && <AppVersionFooter />}
    </>
  )
}

export default App
