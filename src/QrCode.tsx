import Box from '@mui/material/Box'
import type { SxProps, Theme } from '@mui/material/styles'
import { encode } from 'uqr'
import { qrPath } from './lib/clockLink'

/** A QR code, black on white in every palette and on paper, so it always scans. */
export function QrCode({ url, label, sx }: { url: string; label: string; sx?: SxProps<Theme> }) {
  // The border is the quiet zone scanners need around the code.
  const { data, size } = encode(url, { ecc: 'M', border: 4 })
  return (
    <Box
      component="svg"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      sx={[{ display: 'block', width: '100%', mx: 'auto' }, ...(Array.isArray(sx) ? sx : [sx])]}
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={qrPath(data)} fill="#000" />
    </Box>
  )
}
