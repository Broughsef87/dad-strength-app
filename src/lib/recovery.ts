// Recovery (FOR-437, by day since 2026-12-27). Each day's recovery is a set of
// flags on that day's own row, at daily_checkins.mind_state.recovery, one path
// per session, so two ticks cannot carry each other's value. The week's count
// and the month's marks are both read from there and stored nowhere else.
import { localDay } from '../utils/day'

export const RECOVERY_KEYS = ['cold', 'stretch', 'foam', 'sauna', 'breath', 'epsom', 'hips'] as const
export type RecoveryKey = (typeof RECOVERY_KEYS)[number]

export const WEEKLY_TARGET = 4

/** The first day recovery was saved by day. Before it only a weekly count was kept. */
export const RECOVERY_SINCE = '2026-12-27'

export interface RecoveryDay { date: string; mind_state: Record<string, unknown> | null }

/** What was done on one day. */
export function readRecovery(mind: Record<string, unknown> | null | undefined): RecoveryKey[] {
  const r = mind?.recovery
  if (!r || typeof r !== 'object' || Array.isArray(r)) return []
  return RECOVERY_KEYS.filter(k => (r as Record<string, unknown>)[k] === true)
}

/** The week `now` is in, Monday to Sunday, as local-day keys. */
export function recoveryWeek(now: Date): string[] {
  const back = (now.getDay() + 6) % 7
  return Array.from({ length: 7 }, (_, i) => localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - back + i)))
}

/** How many days of the week each session was done on, and the total. */
export function recoveryCounts(days: RecoveryDay[], week: string[]): { by: Partial<Record<RecoveryKey, number>>; total: number } {
  const by: Partial<Record<RecoveryKey, number>> = {}
  let total = 0
  for (const d of days) {
    if (!week.includes(d.date)) continue
    for (const k of readRecovery(d.mind_state)) { by[k] = (by[k] ?? 0) + 1; total++ }
  }
  return { by, total }
}
