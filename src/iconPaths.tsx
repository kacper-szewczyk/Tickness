import type { ReactNode } from 'react'

export type IconName =
  | 'timesheet'
  | 'attendance'
  | 'dashboard'
  | 'reports'
  | 'myBudgets'
  | 'teamBudgets'
  | 'timeOff'
  | 'timeOffApprovals'
  | 'teamTimeOff'
  | 'budgets'
  | 'catalog'
  | 'rates'
  | 'invoices'
  | 'members'
  | 'settings'
  | 'search'
  | 'plug'
  | 'allDone'
  | 'link'
  | 'archive'

/**
 * Line icons on a 24-unit grid, as the children of an SVG: the sidebar wraps them in `NavIcon`, and `EmptyState`
 * draws them larger. Stroked with the current color; none of them is filled.
 */
export const ICON_PATHS: Record<IconName, ReactNode> = {
  timesheet: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="2" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
  attendance: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
  dashboard: (
    <>
      <rect x="4" y="4" width="7" height="7" rx="1.5" />
      <rect x="13" y="4" width="7" height="7" rx="1.5" />
      <rect x="4" y="13" width="7" height="7" rx="1.5" />
      <rect x="13" y="13" width="7" height="7" rx="1.5" />
    </>
  ),
  reports: (
    <>
      <path d="M5 20V11M12 20V5M19 20v-6M3 20h18" />
    </>
  ),
  myBudgets: (
    <>
      <path d="M12 3.5a8.5 8.5 0 1 1-8.5 8.5" />
      <path d="M8 12.5l2.5 2.5L16 9.5" />
    </>
  ),
  teamBudgets: (
    <>
      <path d="M4 20V14M10 20V9M16 20v-4" />
      <path d="M3 20h18M15 5.5l2.5 2.5L21 4.5" />
    </>
  ),
  timeOff: (
    <>
      <path d="M12 3v2M12 19v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M3 12h2M19 12h2M4.6 19.4L6 18M18 6l1.4-1.4" />
      <circle cx="12" cy="12" r="4" />
    </>
  ),
  timeOffApprovals: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M3 12h2M19 12h2M4.6 4.6l1.4 1.4M18 6l1.4-1.4" />
      <path d="M14 19l2 2 4-4.5" />
    </>
  ),
  teamTimeOff: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="2" />
      <path d="M3.5 9.5h17M8 3v4M16 3v4M7 13.5h4M13 16.5h4" />
    </>
  ),
  budgets: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="0.5" />
    </>
  ),
  catalog: (
    <>
      <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
    </>
  ),
  rates: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M14.5 9.2c-.5-.8-1.4-1.2-2.5-1.2-1.4 0-2.5.8-2.5 2s1.1 1.6 2.5 2 2.5.8 2.5 2-1.1 2-2.5 2c-1.1 0-2-.4-2.5-1.2M12 6.5V8M12 16v1.5" />
    </>
  ),
  invoices: (
    <>
      <path d="M6.5 3.5h8l4 4v13h-12z" />
      <path d="M14.5 3.5v4h4M9.5 12h5M9.5 15.5h5" />
    </>
  ),
  members: (
    <>
      <circle cx="9" cy="8.5" r="3.5" />
      <path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 5.2a3.5 3.5 0 0 1 0 6.6M18 14.2a6.5 6.5 0 0 1 3.5 5.8" />
    </>
  ),
  settings: (
    <>
      <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
      <circle cx="16" cy="6" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="18" cy="18" r="2" />
    </>
  ),
  // Not views: used by empty states.
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m20 20-4.8-4.8" />
    </>
  ),
  plug: (
    <>
      <path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0V8ZM12 17v4" />
    </>
  ),
  allDone: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.5 12.5 2.5 2.5 4.5-5" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </>
  ),
  archive: (
    <>
      <rect x="3.5" y="4.5" width="17" height="4.5" rx="1" />
      <path d="M5 9v9.5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4" />
    </>
  ),
}
