// Attendance QR codes open `https://app/?clock=<workspaceId>`, the clock-in screen of that workspace. The changing code
// on a kiosk adds `&kiosk-code=<code>`.
export const CLOCK_PARAM = 'clock'
export const KIOSK_CODE_PARAM = 'kiosk-code'

/** The URL in a QR code. It gives no access: the person still signs in and taps the button themselves. */
export function clockUrl(origin: string, workspaceId: string, kioskCode?: string): string {
  const url = new URL('/', origin)
  url.searchParams.set(CLOCK_PARAM, workspaceId)
  if (kioskCode) url.searchParams.set(KIOSK_CODE_PARAM, kioskCode)
  return url.toString()
}

/** The same URL without the clock link, keeping any other query and the hash. */
export function withoutClockLink(href: string): string {
  const url = new URL(href)
  url.searchParams.delete(CLOCK_PARAM)
  url.searchParams.delete(KIOSK_CODE_PARAM)
  return url.toString()
}

/** An SVG path with one unit square per dark module. */
export function qrPath(modules: readonly (readonly boolean[])[]): string {
  return modules.flatMap((row, y) => row.map((isDark, x) => (isDark ? `M${x} ${y}h1v1h-1z` : ''))).join('')
}
