import { defineConfig, devices } from '@playwright/test'

// End-to-end tests. Run them with `npm run test:e2e`, which starts the Auth, Firestore, and Functions emulators
// first; this config only starts the web app. See "End-to-end tests" in CONTRIBUTING.md.

// Ports of their own, so a `npm run dev` server on 5173 (possibly with other settings) is never reused. 5175 is the
// cost measurement's (playwright.costs.config.ts).
const PORT = 5174
const INVOICING_PORT = 5176
const isCI = Boolean(process.env.CI)
// The browser's locale, whose language the app starts in. The specs find elements by test id, so they pass in any
// language: `E2E_LOCALE=pl-PL npm run test:e2e` runs the suite in Polish, as CI does next to the English run.
// tests/e2e/language.spec.ts sets its own locales.
const LOCALE = process.env.E2E_LOCALE || 'en-GB'

// Specs that need the invoicing build; every other spec runs on the default build, where invoicing is off.
const INVOICING_SPECS = /invoicing-on\.spec\.ts$/

// Process env wins over .env files, so a local .env.local (a real project, or other feature flags) cannot leak in.
// Every feature flag is pinned, so the suite runs the same everywhere.
const APP_ENV = {
  VITE_USE_FIREBASE_EMULATORS: 'true',
  VITE_FIREBASE_API_KEY: 'demo-api-key',
  VITE_FIREBASE_AUTH_DOMAIN: 'demo-ticknest.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'demo-ticknest',
  VITE_FIREBASE_APP_ID: 'demo-app-id',
  VITE_FIREBASE_FUNCTIONS_REGION: 'europe-west1',
  VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: '',
  VITE_APP_CHECK_DEBUG_TOKEN: '',
  VITE_DEMO_MODE: 'true',
  VITE_DEMO_PAUSED: 'false',
  VITE_GOOGLE_SIGN_IN_ENABLED: 'false',
  VITE_FEATURE_BUDGETS_ENABLED: 'true',
  // Time off is off by default; the e2e suite covers it.
  VITE_FEATURE_TIME_OFF_ENABLED: 'true',
  VITE_FEATURE_MCP_ENABLED: 'false',
  // Invoicing is off here; tests/e2e/invoicing-on.spec.ts runs against a second server with it on.
  VITE_FEATURE_INVOICING_ENABLED: 'false',
  // Attendance shows only in workspaces whose owner turned it on; the seeded workspace has it off.
  VITE_FEATURE_ATTENDANCE_ENABLED: 'true',
}

// Vite refuses a second dev server for the same project unless the lock is bypassed, so the invoicing server passes
// `--bypass-lock` and uses a dependency cache of its own (TICKNEST_VITE_CACHE_DIR, read by vite.config.ts).
function appServer(port: number, env: Record<string, string>, extraArgs = '') {
  return {
    command: `npx vite --host 127.0.0.1 --port ${port} --strictPort${extraArgs}`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 120_000,
    env,
  }
}

export default defineConfig({
  testDir: 'tests/e2e',
  // Every spec file reseeds the one shared emulator project, so files must not run at the same time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: isCI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // The demo accounts work in Europe/Warsaw, so "today" in the app matches the seeded workday.
    timezoneId: 'Europe/Warsaw',
    locale: LOCALE,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: INVOICING_SPECS },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'] },
      // Only the specs tagged @mobile run on the small-screen layout, which keeps the suite fast.
      grep: /@mobile/,
      testIgnore: INVOICING_SPECS,
    },
    {
      name: 'invoicing',
      use: { ...devices['Desktop Chrome'], baseURL: `http://127.0.0.1:${INVOICING_PORT}` },
      testMatch: INVOICING_SPECS,
    },
  ],
  // The first server is the default build that other Playwright configs reuse.
  webServer: [
    appServer(PORT, APP_ENV),
    appServer(
      INVOICING_PORT,
      {
        ...APP_ENV,
        VITE_FEATURE_INVOICING_ENABLED: 'true',
        TICKNEST_VITE_CACHE_DIR: 'node_modules/.vite-e2e-invoicing',
      },
      ' --bypass-lock',
    ),
  ],
})
