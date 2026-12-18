import { useAppLanguage } from './i18n'
import { formatHoursMinutes } from './lib/timesheetSummary'

/** Clock times and durations for the attendance screens, in the interface language. */
export function useAttendanceFormat() {
  const language = useAppLanguage()
  return {
    time: (ms: number) => new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit' }).format(ms),
    duration: (ms: number) => formatHoursMinutes(Math.floor(ms / 1000)),
  }
}
