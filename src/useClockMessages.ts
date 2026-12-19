import { useAppLanguage, useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import type { ClockResult } from './lib/attendance'
import { useAttendanceFormat } from './useAttendanceFormat'

/** What to tell someone after they clocked in or out, on their own device or on a kiosk. */
export function useClockMessages() {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const language = useAppLanguage()
  const { time, duration } = useAttendanceFormat()
  const dateTime = (ms: number) =>
    new Intl.DateTimeFormat(language, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: 'numeric',
      minute: '2-digit',
    }).format(ms)

  return {
    since: (startMs: number, nowMs: number) =>
      t('clock.since', { time: time(startMs), duration: duration(Math.max(0, nowMs - startMs)) }),
    missed: (startMs: number) => t('clock.missed', { start: dateTime(startMs) }),
    /** Empty when a missed clock-out is all there is to say. */
    done: ({ status, changed, startAt, endAt }: ClockResult): string => {
      if (status === 'in' && startAt !== null)
        return t(changed ? 'clock.doneIn' : 'clock.alreadyIn', { time: time(startAt) })
      if (status === 'out' && startAt !== null && endAt !== null)
        return t('clock.doneOut', { time: time(endAt), duration: duration(endAt - startAt) })
      return status === 'out' ? t('clock.alreadyOut') : ''
    },
  }
}

/** The start of a shift that this result closed without an end time, or null. */
export function missedStartOf(result: ClockResult | null): number | null {
  return result?.status === 'missed' ? result.startAt : (result?.missedStartAt ?? null)
}
