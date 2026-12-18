import { expectNoAxeViolations } from './axe'
import { expect, navItem, navigateTo, openSettingsSection, reseedEmulators, signInAs, signOut, test } from './fixtures'

test.beforeAll(reseedEmulators)

test('the owner turns attendance on, prints the QR code, and a member clocks in and out with it', async ({
  page,
  consoleErrors,
}) => {
  test.setTimeout(120_000)
  let qrUrl = ''

  await test.step('turn it on in Settings', async () => {
    await signInAs(page, 'owner')
    await expect(page.getByTestId('clock')).toHaveCount(0)
    await openSettingsSection(page, 'workspace')
    await page.getByTestId('attendance-enabled').click()
    await expect(page.getByTestId('attendance-settings-notice')).toBeVisible()
    await expectNoAxeViolations(page, 'attendance settings')
  })

  await test.step('clock in from the bar and see it on the Attendance page', async () => {
    await page.getByTestId('clock-in').click()
    await expect(page.getByTestId('clock-out')).toBeVisible()
    await navigateTo(page, 'attendance')
    await expect(page.getByTestId('attendance-shift')).toHaveCount(1)
    await expectNoAxeViolations(page, 'attendance')
  })

  await test.step('open the printable QR code', async () => {
    await page.getByTestId('attendance-print-qr').click()
    const qr = page.getByTestId('attendance-qr')
    await expect(qr).toBeVisible()
    qrUrl = (await qr.getAttribute('data-url')) ?? ''
    expect(qrUrl).toContain('/?clock=')
    await expectNoAxeViolations(page, 'attendance QR code')
    // On paper only the poster shows.
    await page.emulateMedia({ media: 'print' })
    await expect(qr).toBeVisible()
    await expect(page.getByTestId('attendance-qr-print')).toBeHidden()
    await expect(page.getByTestId('main')).toBeHidden()
    await page.emulateMedia({ media: null })
    await page.getByTestId('attendance-qr-close').click()
    await signOut(page)
    await expect(page.getByTestId('demo-account-use').first()).toBeVisible()
  })

  await test.step('a member scans it, clocks in and out, and sees only their own shift', async () => {
    await signInAs(page, 'member')
    await page.goto(qrUrl)
    await expect(page.getByTestId('clock-in')).toBeVisible()
    await expectNoAxeViolations(page, 'clock screen')
    await page.getByTestId('clock-in').click()
    await expect(page.getByTestId('clock-notice')).toBeVisible()
    await page.getByTestId('clock-out').click()
    await expect(page.getByTestId('clock-in')).toBeVisible()
    await page.getByTestId('clock-screen-open-app').click()
    await expect(page).not.toHaveURL(/clock=/)
    await navigateTo(page, 'attendance')
    await expect(page.getByTestId('attendance-shift')).toHaveCount(1)
    await expect(page.getByTestId('attendance-print-qr')).toHaveCount(0)
    await expect(navItem(page, 'attendance')).toBeAttached()
  })

  expect(consoleErrors).toEqual([])
})

test('a QR code of another workspace explains the problem', async ({ page }) => {
  await signInAs(page, 'member')
  await page.goto('/?clock=not-my-workspace')
  await expect(page.getByTestId('clock-screen-problem')).toBeVisible()
  await expect(page.getByTestId('clock-in')).toHaveCount(0)
})
