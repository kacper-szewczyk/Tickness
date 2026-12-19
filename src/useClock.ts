import { useEffect, useState } from 'react'
import { isClockOutOverdue } from '../shared/attendance'
import { useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import {
  type ClockDirection,
  type ClockResult,
  type ClockVia,
  clockAttendance,
  subscribeToOpenShift,
} from './lib/attendance'
import { readableError } from './lib/errors'
import { missedStartOf, useClockMessages } from './useClockMessages'

/** The member's clock: whether they are clocked in, and clocking in or out `via` a button or a scanned code. */
export function useClock(workspaceId: string, userId: string, via: ClockVia) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const messages = useClockMessages()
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

  const isForgotten = typeof startMs === 'number' && isClockOutOverdue(startMs, now)
  const openSince = typeof startMs === 'number' && !isForgotten ? startMs : null

  async function clock(direction: ClockDirection) {
    if (pending) return
    setPending(true)
    setError('')
    setResult(null)
    try {
      const next = await clockAttendance(workspaceId, direction, via)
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

  // A forgotten clock-out, seen before clocking in again or reported by the request that closed it.
  const missedStart = isForgotten ? startMs : missedStartOf(result)
  return {
    isLoaded: startMs !== undefined,
    openSince,
    isClockedIn: openSince !== null,
    statusText: openSince === null ? t('clock.notIn') : messages.since(openSince, now),
    pending,
    error,
    notice: result ? messages.done(result) : '',
    warning: missedStart === null ? '' : messages.missed(missedStart),
    clock,
  }
}
