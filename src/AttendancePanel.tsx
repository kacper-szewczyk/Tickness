import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { lazy, Suspense, useEffect, useState } from 'react'
import { shiftMillis, shiftStatus } from '../shared/attendance'
import { useAppLanguage, useTranslation } from './i18n'
import { ATTENDANCE_NAMESPACE } from './i18n/attendanceNamespace'
import { type Shift, shiftsByDay, subscribeToWeekShifts, totalsByPerson } from './lib/attendance'
import { dayDate, formatWeekLabel, localDayString, shiftDayString, startOfWeekString } from './lib/dates'
import { readableError } from './lib/errors'
import { StepButton } from './TimeOffParts'
import { EmptyState, FormMessage, ListRow, LoadingState, SectionCard, SectionHeading, SelectField } from './ui'
import { useAttendanceFormat } from './useAttendanceFormat'

// Holds the QR encoder, which only someone printing a code needs.
const AttendanceQrDialog = lazy(() =>
  import('./AttendanceQrDialog').then((module) => ({ default: module.AttendanceQrDialog })),
)

/** Clock-in and clock-out times by week: a member's own, or everyone's for owners and managers. */
export function AttendancePanel({
  workspaceId,
  workspaceName,
  userId,
  seesAllEntries,
  weekStartsOn,
}: {
  workspaceId: string
  workspaceName: string
  userId: string
  seesAllEntries: boolean
  weekStartsOn: number
}) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const language = useAppLanguage()
  const { duration } = useAttendanceFormat()
  const [weekStart, setWeekStart] = useState(() => startOfWeekString(localDayString(new Date()), weekStartsOn))
  // Tagged with its week, so another week's shifts never show under the wrong heading.
  const [loaded, setLoaded] = useState<{ weekStart: string; shifts: Shift[] } | null>(null)
  const [personId, setPersonId] = useState('')
  const [printing, setPrinting] = useState(false)
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())

  useEffect(
    () =>
      subscribeToWeekShifts(
        workspaceId,
        seesAllEntries ? null : userId,
        weekStart,
        (shifts) => {
          setLoaded({ weekStart, shifts })
          setNow(Date.now())
        },
        (issue) => setError(readableError(issue)),
      ),
    [workspaceId, userId, seesAllEntries, weekStart],
  )
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(interval)
  }, [])

  const weekShifts = loaded?.weekStart === weekStart ? loaded.shifts : undefined
  const people = totalsByPerson(weekShifts ?? [], now)
  // The chosen person may have no shifts in another week; then everyone shows.
  const person = people.some((item) => item.uid === personId) ? personId : ''
  const shifts = (weekShifts ?? []).filter((shift) => !person || shift.uid === person)
  const totals = people.filter((item) => !person || item.uid === person)
  const weekMillis = totals.reduce((sum, item) => sum + item.millis, 0)

  return (
    <SectionCard labelledBy="attendance-heading" sx={{ maxWidth: 900 }}>
      <SectionHeading
        id="attendance-heading"
        level={1}
        kicker={t('page.kicker')}
        title={t('page.title')}
        description={seesAllEntries ? t('page.introTeam') : t('page.introMember')}
        action={
          seesAllEntries && (
            <Button variant="outlined" onClick={() => setPrinting(true)} data-testid="attendance-print-qr">
              {t('qr.action')}
            </Button>
          )
        }
      />
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between', gap: 1.5, mt: 2 }}
      >
        <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
          <StepButton
            direction="previous"
            label={t('page.previousWeek')}
            onClick={() => setWeekStart(shiftDayString(weekStart, -7))}
          />
          <Typography component="p" aria-live="polite" sx={{ fontWeight: 700 }}>
            {formatWeekLabel(weekStart, language)}
          </Typography>
          <StepButton
            direction="next"
            label={t('page.nextWeek')}
            onClick={() => setWeekStart(shiftDayString(weekStart, 7))}
          />
        </Stack>
        {seesAllEntries && people.length > 0 && (
          <SelectField
            size="small"
            label={t('page.person')}
            value={person}
            onChange={(event) => setPersonId(event.target.value)}
            fullWidth={false}
            slotProps={{ htmlInput: { 'data-testid': 'attendance-person' } }}
            sx={{ minWidth: 200 }}
          >
            <option value="">{t('page.everyone')}</option>
            {people.map((item) => (
              <option key={item.uid} value={item.uid}>
                {item.name}
              </option>
            ))}
          </SelectField>
        )}
      </Stack>
      {error && <FormMessage severity="error">{error}</FormMessage>}
      {weekShifts === undefined ? (
        !error && <LoadingState label={t('screen.loading')} sx={{ py: 6 }} />
      ) : shifts.length === 0 ? (
        <EmptyState
          icon="attendance"
          size="large"
          testId="attendance-empty"
          title={seesAllEntries ? t('page.empty') : t('page.emptyOwn')}
          description={t('page.emptyHint')}
        />
      ) : (
        <>
          {totals.length === 1 ? (
            <Typography data-testid="attendance-week-total" sx={{ mt: 2 }}>
              {t('page.total')}: <strong>{duration(weekMillis)}</strong>
            </Typography>
          ) : (
            <>
              <SubHeading>{t('page.totals')}</SubHeading>
              {totals.map((item) => (
                <ListRow key={item.uid} testId="attendance-person-total" sx={{ py: 1 }}>
                  <Typography variant="body2" sx={{ fontWeight: 650, minWidth: 0, overflowWrap: 'anywhere' }}>
                    {item.name}
                  </Typography>
                  <Stack direction="row" sx={{ alignItems: 'center', gap: 1, flexShrink: 0 }}>
                    {item.missing > 0 && (
                      <Chip
                        size="small"
                        color="warning"
                        variant="outlined"
                        label={t('page.missingCount', { count: item.missing })}
                      />
                    )}
                    <Duration>{duration(item.millis)}</Duration>
                  </Stack>
                </ListRow>
              ))}
            </>
          )}
          {shiftsByDay(shifts).map(([day, dayShifts]) => (
            <Box key={day} data-testid="attendance-day" data-day={day}>
              <SubHeading>
                {new Intl.DateTimeFormat(language, { weekday: 'long', day: 'numeric', month: 'long' }).format(
                  dayDate(day),
                )}
              </SubHeading>
              {dayShifts.map((shift) => (
                <ShiftRow key={shift.id} shift={shift} now={now} showPerson={seesAllEntries} />
              ))}
            </Box>
          ))}
        </>
      )}
      {printing && (
        <Suspense fallback={null}>
          <AttendanceQrDialog
            workspaceId={workspaceId}
            workspaceName={workspaceName}
            onClose={() => setPrinting(false)}
          />
        </Suspense>
      )}
    </SectionCard>
  )
}

function SubHeading({ children }: { children: string }) {
  return (
    <Typography variant="h3" component="h2" sx={{ fontSize: '1.05rem', fontWeight: 700, mt: 3, mb: 0.5 }}>
      {children}
    </Typography>
  )
}

function Duration({ children }: { children: string }) {
  return (
    <Typography variant="body2" sx={{ fontWeight: 650, fontVariantNumeric: 'tabular-nums' }}>
      {children}
    </Typography>
  )
}

function ShiftRow({ shift, now, showPerson }: { shift: Shift; now: number; showPerson: boolean }) {
  const { t } = useTranslation(ATTENDANCE_NAMESPACE)
  const language = useAppLanguage()
  const { time, duration } = useAttendanceFormat()
  const status = shiftStatus(shift, now)
  // A night shift ends on another day, which its end time then names.
  const endText =
    shift.endMs === null
      ? t(status === 'open' ? 'page.now' : 'page.noEnd')
      : localDayString(new Date(shift.endMs)) === localDayString(new Date(shift.startMs))
        ? time(shift.endMs)
        : new Intl.DateTimeFormat(language, { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(
            shift.endMs,
          )
  const startedByQr = shift.startSource === 'printed-qr'
  const endedByQr = shift.endSource === 'printed-qr'
  const details = [
    startedByQr && endedByQr ? t('page.qrBoth') : startedByQr ? t('page.qrIn') : endedByQr ? t('page.qrOut') : '',
    shift.endSource === 'removed' ? t('page.removed') : '',
  ].filter(Boolean)

  return (
    <ListRow testId="attendance-shift" sx={{ flexWrap: 'wrap' }}>
      <Box sx={{ minWidth: 0, flex: 1 }}>
        {showPerson && (
          <Typography variant="body2" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
            {shift.userDisplayName}
          </Typography>
        )}
        <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
          {t('page.range', { start: time(shift.startMs), end: endText })}
        </Typography>
        {details.length > 0 && (
          <Typography variant="caption" color="text.secondary" component="p">
            {details.join(' · ')}
          </Typography>
        )}
      </Box>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
        {status === 'open' && <Chip size="small" color="success" variant="outlined" label={t('page.open')} />}
        {status === 'missing-clock-out' && (
          <Chip
            size="small"
            color="warning"
            variant="outlined"
            label={t('page.missing')}
            data-testid="attendance-missing"
          />
        )}
        <Duration>{duration(shiftMillis(shift, now))}</Duration>
      </Stack>
    </ListRow>
  )
}
