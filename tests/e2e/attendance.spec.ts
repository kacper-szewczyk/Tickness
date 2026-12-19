import { expectNoAxeViolations } from './axe'
import {
  demoAccount,
  expect,
  navItem,
  navigateTo,
  openSettingsSection,
  reseedEmulators,
  signInAs,
  signOut,
  test,
} from './fixtures'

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

  await test.step('the owner corrects it, and the member sees what changed and why', async () => {
    await expect(page.getByTestId('attendance-correct')).toHaveCount(0)
    await signOut(page)
    await expect(page.getByTestId('demo-account-use').first()).toBeVisible()
    await signInAs(page, 'owner')
    await navigateTo(page, 'attendance')
    // Newest first: the member's shift.
    await page.getByTestId('attendance-correct').first().click()
    const start = page.getByTestId('attendance-correct-start')
    const minuteEarlier = await start.evaluate((input: HTMLInputElement) => {
      const date = new Date(`${input.value}Z`)
      date.setUTCMinutes(date.getUTCMinutes() - 1)
      return date.toISOString().slice(0, 16)
    })
    await start.fill(minuteEarlier)
    await page.getByTestId('attendance-correct-reason').fill('Clocked in late')
    await expectNoAxeViolations(page, 'attendance correction')
    await page.getByTestId('attendance-correct-save').click()
    await expect(page.getByTestId('attendance-notice')).toBeVisible()
    await signOut(page)
    await expect(page.getByTestId('demo-account-use').first()).toBeVisible()

    await signInAs(page, 'member')
    await navigateTo(page, 'attendance')
    await page.getByTestId('attendance-history').click()
    await expect(page.getByTestId('attendance-change')).toContainText('Clocked in late')
    await expectNoAxeViolations(page, 'attendance corrections')
    await page.getByTestId('attendance-history-close').click()
  })

  expect(consoleErrors).toEqual([])
})

test('a QR code of another workspace explains the problem', async ({ page }) => {
  await signInAs(page, 'member')
  await page.goto('/?clock=not-my-workspace')
  await expect(page.getByTestId('clock-screen-problem')).toBeVisible()
  await expect(page.getByTestId('clock-in')).toHaveCount(0)
})

test('a tablet is connected with a code, and a member clocks in on it with a PIN', async ({
  page,
  browser,
  consoleErrors,
}) => {
  test.setTimeout(120_000)
  let pin = ''
  // The tablet: a browser of its own, where nobody signs in.
  const tabletContext = await browser.newContext()
  const tablet = await tabletContext.newPage()

  await test.step('the owner adds a tablet and creates a PIN for the member', async () => {
    await signInAs(page, 'owner')
    await openSettingsSection(page, 'workspace')
    const enabled = page.getByTestId('attendance-enabled')
    if (!(await enabled.isChecked())) {
      await enabled.click()
      await expect(page.getByTestId('attendance-settings-notice')).toBeVisible()
    }
    await navigateTo(page, 'attendance')
    await page.getByTestId('attendance-kiosks').click()
    await page.getByTestId('attendance-kiosk-name').fill('Entrance')
    await page.getByTestId('attendance-kiosk-add').click()
    const code = await page.getByTestId('attendance-kiosk-code').innerText()
    await expectNoAxeViolations(page, 'kiosk and PINs')

    await tablet.goto('/?kiosk')
    await expectNoAxeViolations(tablet, 'kiosk pairing')
    await tablet.getByTestId('kiosk-code').fill(code)
    await tablet.getByTestId('kiosk-pair').click()
    await expect(tablet.getByTestId('kiosk-digits')).toBeVisible()
    // The code has done its job, so it goes away.
    await expect(page.getByTestId('attendance-kiosk-pairing')).toHaveCount(0)

    const row = page.getByTestId('attendance-pin-row').filter({ hasText: demoAccount('member').displayName })
    await row.getByTestId('attendance-pin-set').click()
    await page.getByTestId('attendance-pin-create').click()
    pin = await page.getByTestId('attendance-pin').innerText()
    expect(pin).toMatch(/^\d{6}$/)
    await expectNoAxeViolations(page, 'new PIN')
    await page.getByTestId('attendance-pin-close').click()
  })

  await test.step('the member clocks in on the tablet', async () => {
    await tablet.reload()
    await expect(tablet.getByTestId('kiosk-qr')).toBeVisible()
    await expectNoAxeViolations(tablet, 'kiosk keypad')
    for (const digit of pin) await tablet.getByTestId(`kiosk-key-${digit}`).click()
    await expect(tablet.getByTestId('kiosk-confirm')).toContainText(demoAccount('member').displayName)
    await expectNoAxeViolations(tablet, 'kiosk confirmation')
    await tablet.getByTestId('kiosk-clock-in').click()
    await expect(tablet.getByTestId('kiosk-notice')).toBeVisible()
    await expectNoAxeViolations(tablet, 'kiosk result')
    await tablet.getByTestId('kiosk-next').click()
    await expect(tablet.getByTestId('kiosk-digits')).toBeVisible()
  })

  await test.step('the owner clocks in or out with the changing QR code', async () => {
    const url = (await tablet.getByTestId('kiosk-qr').getAttribute('data-url'))!
    await page.goto(url)
    // Which of the two depends on the tests before this one.
    await page.getByTestId(/^clock-(in|out)$/).click()
    await expect(page.getByTestId('clock-notice')).toBeVisible()
    await page.getByTestId('clock-screen-open-app').click()
    await expect(page).not.toHaveURL(/kiosk-code/)
    await navigateTo(page, 'attendance')
    await page.getByTestId('attendance-kiosks').click()
  })

  await test.step('a disconnected tablet asks for a new code', async () => {
    page.once('dialog', (dialog) => void dialog.accept())
    await page.getByTestId('attendance-kiosk-remove').click()
    await expect(page.getByTestId('attendance-kiosk')).toHaveCount(0)
    for (const digit of pin) await tablet.getByTestId(`kiosk-key-${digit}`).click()
    await expect(tablet.getByTestId('kiosk-code')).toBeVisible()
  })

  await tabletContext.close()
  expect(consoleErrors).toEqual([])
})
