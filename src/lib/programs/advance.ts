// A week advances when all scheduled days are done or skipped. The finish
// transaction applies this rule under lock to the same scheduledDayNumbers.
// A skip asks the database to do the same (advanceAfterSkip). Only a client
// awaiting the finish migration still uses advanceWeekIfDone.

import { RUN_EPOCH, runStartedAt } from './run'
import { scheduledDayNumbers, scheduledDoneDays, sessionsThisWeek } from './schedule'
import type { ProgramConfig } from './types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export interface SkippedDay { week: number; day: number }

/**
 * Days the athlete chose to skip, from user_programs.preferences.skipped_days.
 * A skip is not training: no session row is written, so history and analytics
 * never count it. It only lets the week move on without that day. A new run
 * starts with empty preferences, so skips never carry into it.
 */
export function skippedDays(prefs: unknown, week: number): number[] {
  const raw = (prefs as { skipped_days?: unknown } | null)?.skipped_days
  if (!Array.isArray(raw)) return []
  return raw
    .filter((s): s is SkippedDay => typeof s?.week === 'number' && typeof s?.day === 'number')
    .filter(s => s.week === week)
    .map(s => s.day)
}

/**
 * The day "start session" opens: the first scheduled day of the week neither
 * done nor skipped. A week where every day is done or skipped has already
 * moved on, so the fallbacks only cover a read that raced it.
 */
export function nextOpenDay(program: ProgramConfig, week: number, done: number[], skipped: number[]): number {
  const sched = scheduledDayNumbers(program, week)
  return sched.find(d => !done.includes(d) && !skipped.includes(d))
    ?? sched.find(d => !done.includes(d)) ?? sched[0] ?? 1
}

/** Whether `week` is finished: every session it asks for is done or skipped. */
export function weekFinished(program: ProgramConfig, week: number, done: number[], skipped: number[]): boolean {
  const accounted = scheduledDoneDays([...new Set([...done, ...skipped])], program, week)
  // The THRESHOLD is what this week asks for, not the headline daysPerWeek.
  // They diverge in test week: Hybrid Dad schedules 5 sessions in W13 against
  // a daysPerWeek of 6, so measured against the headline it could never
  // advance out of week 13.
  return accounted.length >= sessionsThisWeek(program, week)
}

export async function fetchDoneDays(supabase: Db, userId: string, slug: string, weekNumber: number, runStart?: string): Promise<number[]> {
  const { data: workouts, error: workoutError } = await supabase
    .from('generated_workouts')
    .select('id')
    .eq('user_id', userId).eq('program_slug', slug).eq('week_number', weekNumber)
    // this run only — see src/lib/programs/run.ts
    .gte('created_at', runStart ?? await runStartedAt(supabase, userId, slug))
  if (workoutError) throw new Error(workoutError.message)
  const ids: string[] = (workouts ?? []).map((w: { id: string }) => w.id)
  if (!ids.length) return []

  const { data: rows, error } = await supabase
    .from('ares_session_logs')
    .select('day_number')
    .eq('user_id', userId).in('generated_workout_id', ids)
    .eq('log_type', 'session_complete')
  if (error) throw new Error(error.message)
  return [...new Set((rows ?? []).map((r: { day_number: number }) => r.day_number))].sort() as number[]
}

/**
 * Moves user_programs.current_week on when the CURRENT week is finished.
 * Completing a previewed future or past week never moves the pointer.
 *
 * Only days the program still SCHEDULES count (scheduledDoneDays). A legacy
 * day-7 sentinel from before Power Dad dropped Sunday would otherwise stand in
 * for a session never trained, and the week would advance a day early —
 * permanently, since current_week drives the macro position the whole percent
 * engine reads. See src/lib/programs/schedule.ts.
 *
 * The update is compare-and-set on the week it read, so two finishes at once
 * cannot move it two weeks.
 */
export async function advanceWeekIfDone(supabase: Db, userId: string, slug: string, program: ProgramConfig): Promise<void> {
  const { data: prog, error } = await supabase
    .from('user_programs')
    .select('current_week, preferences, started_at')
    .eq('user_id', userId).eq('program_slug', slug).eq('status', 'active')
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!prog) return
  const week: number = prog.current_week ?? 1
  const done = await fetchDoneDays(supabase, userId, slug, week, prog.started_at ?? RUN_EPOCH)
  if (!weekFinished(program, week, done, skippedDays(prog?.preferences, week))) return
  const update = supabase
    .from('user_programs')
    .update({ current_week: week + 1 })
    .eq('user_id', userId).eq('program_slug', slug).eq('status', 'active').eq('current_week', week)
  const result = await (prog.started_at ? update.eq('started_at', prog.started_at) : update.is('started_at', null))
  if (result.error) throw new Error(result.error.message)
}

/**
 * After a skip, moves the week on if it was the last day it waited for. The
 * database checks and moves under the program lock (FOR-496): read here and
 * written later, an audible undone in between would leave the week moved on
 * with a day unfinished. The days it asks for come from the same schedule.
 */
export async function advanceAfterSkip(supabase: Db, startedAt: string | null, program: ProgramConfig, week: number): Promise<void> {
  const { error } = await supabase.rpc('advance_week_if_done', {
    p_started_at: startedAt, p_week: week, p_scheduled: scheduledDayNumbers(program, week),
  })
  if (error) throw new Error(error.message)
}
