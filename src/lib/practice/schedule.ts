// When the morning plan and the Sunday review are due, in each dad's own time
// zone (FOR-421, FOR-423). Andrew 2026-12-13: 6:30 AM daily and Sunday 7 PM by
// default, changeable. Uses the IANA zone through Intl, so DST is handled.

export interface ScheduleProfile {
  tz: string
  planTime: string // 'HH:MM'
  reviewDow: number // 0 = Sunday
  reviewTime: string // 'HH:MM'
}

interface LocalParts { date: string; minutes: number; dow: number }

export function localParts(now: Date, tz: string): LocalParts {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  })
  const p = Object.fromEntries(f.formatToParts(now).map(x => [x.type, x.value]))
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday)
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), dow }
}

const toMinutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + (m || 0)
}

/** The dad's local calendar date right now: the key for one plan per day. */
export const localDate = (now: Date, tz: string): string => localParts(now, tz).date

/**
 * Is the morning plan due? True from the plan time until the end of that local
 * day, when no plan exists for the date yet. A job that runs every few minutes
 * sends it once; one that missed 6:30 still sends it later that morning.
 */
export function planDue(now: Date, p: ScheduleProfile, lastPlanDate: string | null): boolean {
  const l = localParts(now, p.tz)
  return l.minutes >= toMinutes(p.planTime) && lastPlanDate !== l.date
}

/** The local date of the week's review day on or before `date` (YYYY-MM-DD). */
export function weekStart(date: string, reviewDow: number): string {
  const d = new Date(`${date}T12:00:00Z`)
  const back = (d.getUTCDay() - reviewDow + 7) % 7
  d.setUTCDate(d.getUTCDate() - back)
  return d.toISOString().slice(0, 10)
}

/** Is the weekly review due? On the review day, from the review time, once per week. */
export function reviewDue(now: Date, p: ScheduleProfile, lastReviewWeek: string | null): boolean {
  const l = localParts(now, p.tz)
  if (l.dow !== p.reviewDow || l.minutes < toMinutes(p.reviewTime)) return false
  return lastReviewWeek !== weekStart(l.date, p.reviewDow)
}
