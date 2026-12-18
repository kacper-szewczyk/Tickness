// The printed attendance QR code opens `https://app/?clock=<workspaceId>`, the clock-in screen of that workspace.
export const CLOCK_PARAM = 'clock'

/** The URL in the printed code. It holds no secret: the person still signs in and taps the button themselves. */
export function clockUrl(origin: string, workspaceId: string): string {
  const url = new URL('/', origin)
  url.searchParams.set(CLOCK_PARAM, workspaceId)
  return url.toString()
}

/** The same URL without the clock link, keeping any other query and the hash. */
export function withoutClockLink(href: string): string {
  const url = new URL(href)
  url.searchParams.delete(CLOCK_PARAM)
  return url.toString()
}

/** An SVG path with one unit square per dark module. */
export function qrPath(modules: readonly (readonly boolean[])[]): string {
  return modules.flatMap((row, y) => row.map((isDark, x) => (isDark ? `M${x} ${y}h1v1h-1z` : ''))).join('')
}
