import { useEffect, useState } from 'react'
import { type ClockSource, isClockOutOverdue } from '../shared/attendance'
import { useAppLanguage, useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import { type ClockDirection, type ClockResult, clockAttendance, subscribeToOpenShift } from './lib/attendance'
import { readableError } from './lib/errors'
import { useAttendanceFormat } from './useAttendanceFormat'

/** The member's clock: whether they are clocked in, and clocking in or out from `source`. */
export function useClock(workspaceId: string, userId: string, source: ClockSource) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const language = useAppLanguage()
  const { time, duration } = useAttendanceFormat()
  // undefined until the first read finishes.
  const [startMs, setStartMs] = useState<number | null | undefined>()
  const [now, setNow] = useState(() => Date.now())
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<ClockResult | null>(null)

  useEffect(
    () =>
      subscribeToOpenShift(
        workspaceId,
        userId,
        (next) => {
          setStartMs(next)
          setNow(Date.now())
        },
        (issue) => setError(readableError(issue)),
      ),
    [workspaceId, userId],
  )
  // Durations show minutes, so a few updates a minute keep them right.
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(interval)
  }, [])

  const dateTime = (ms: number) =>
    new Intl.DateTimeFormat(language, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: 'numeric',
      minute: '2-digit',
    }).format(ms)
  const missedText = (ms: number) => t('clock.missed', { start: dateTime(ms) })
  const isForgotten = typeof startMs === 'number' && isClockOutOverdue(startMs, now)
  const openSince = typeof startMs === 'number' && !isForgotten ? startMs : null

  async function clock(direction: ClockDirection) {
    if (pending) return
    setPending(true)
    setError('')
    setResult(null)
    try {
      const next = await clockAttendance(workspaceId, direction, source)
      setResult(next)
      // Without waiting for the snapshot, so the button never offers what was just done.
      setStartMs(next.status === 'in' ? next.startAt : null)
      setNow(Date.now())
    } catch (clockError) {
      setError(readableError(clockError))
    } finally {
      setPending(false)
    }
  }

  function noticeFor({ status, changed, startAt, endAt }: ClockResult): string {
    if (status === 'in' && startAt !== null)
      return t(changed ? 'clock.doneIn' : 'clock.alreadyIn', { time: time(startAt) })
    if (status === 'out' && startAt !== null && endAt !== null)
      return t('clock.doneOut', { time: time(endAt), duration: duration(endAt - startAt) })
    return status === 'out' ? t('clock.alreadyOut') : ''
  }

  // A forgotten clock-out, seen before clocking in again or reported by the request that closed it.
  const missedStart = isForgotten ? startMs : result?.status === 'missed' ? result.startAt : result?.missedStartAt
  return {
    isLoaded: startMs !== undefined,
    openSince,
    isClockedIn: openSince !== null,
    statusText:
      openSince === null
        ? t('clock.notIn')
        : t('clock.since', { time: time(openSince), duration: duration(Math.max(0, now - openSince)) }),
    pending,
    error,
    notice: result ? noticeFor(result) : '',
    warning: missedStart == null ? '' : missedText(missedStart),
    clock,
  }
}
