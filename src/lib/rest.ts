// Rest days and the weekly streak (FOR-564). A rest day is a flag on that
// day's own row, at daily_checkins.mind_state.restDay. He taps it; nothing
// fills it in from the program, because his days off move around.
import type { SupabaseClient } from '@supabase/supabase-js'
import { localDay } from '../utils/day'
import type { Slot } from './practice/types'
import { findTrainingHabit } from './today'
import { getMondayOfWeek } from './utils'

export interface RestRow { date: string; mind_state: Record<string, unknown> | null }

/** The days marked as rest and not trained: a tick or a session that day wins over the mark. */
export function restDays(rows: RestRow[], trained: Iterable<string>): Set<string> {
  const did = new Set(trained)
  return new Set(rows.filter(r => r.mind_state?.restDay === true && !did.has(r.date)).map(r => r.date))
}

/** A week counts toward the streak with this many days trained. */
export const STREAK_MIN = 4

/** The Monday of `d`'s week, moved by `weeks`. */
function monday(d: Date, weeks = 0): Date {
  const m = getMondayOfWeek(d)
  m.setDate(m.getDate() + weeks * 7)
  return m
}

/** How many of the days fall in the week `now` is in, Monday to Sunday. */
export function trainedThisWeek(days: Iterable<string>, now: Date): number {
  const from = localDay(monday(now)), to = localDay(monday(now, 1))
  return [...new Set(days)].filter(d => d >= from && d < to).length
}

/**
 * Weeks in a row with STREAK_MIN days trained. `days` are local-day keys. The
 * week he is in adds to the count once it gets there, and cannot break it.
 */
export function weekStreak(days: Iterable<string>, now: Date): number {
  const all = new Set(days)
  const hit = (back: number) => trainedThisWeek(all, monday(now, -back)) >= STREAK_MIN
  let n = hit(0) ? 1 : 0
  for (let back = 1; hit(back); back++) n++
  return n
}

/**
 * Every day he trained: a finished session or an audible (one completed
 * workout_logs row each), or the training box checked on Today. null when a
 * read failed.
 */
export async function readTrainedDays(supabase: SupabaseClient, userId: string): Promise<string[] | null> {
  const [logs, stack] = await Promise.all([
    supabase.from('workout_logs').select('created_at').eq('user_id', userId).eq('completed', true).order('created_at', { ascending: false }),
    supabase.from('practice_stack').select('practice_id, slot, removed_at, practice_practices(title)').eq('user_id', userId).order('position'),
  ])
  if (logs.error || stack.error) return null
  const habits = ((stack.data ?? []) as unknown as { practice_id: string; slot: Slot; removed_at: string | null; practice_practices: { title: string } | null }[])
    .map(r => ({ practiceId: r.practice_id, slot: r.slot, title: r.practice_practices?.title ?? '', removedAt: r.removed_at }))
  const box = theTrainingHabit(habits)
  const ticks = box
    ? await supabase.from('practice_checkins').select('created_at').eq('user_id', userId).eq('kind', 'habit_done').eq('ref_id', box.practiceId).order('created_at', { ascending: false })
    : { data: [], error: null }
  if (ticks.error) return null
  return [...new Set([...(logs.data ?? []), ...(ticks.data ?? [])].map(r => localDay(new Date(r.created_at as string))))]
}

/** The training habit of a whole stack: the one he runs now, else one he took out. */
export function theTrainingHabit<T extends { slot: Slot; title: string; removedAt: string | null }>(stack: T[]): T | undefined {
  return findTrainingHabit(stack.filter(s => !s.removedAt)) ?? findTrainingHabit(stack)
}
