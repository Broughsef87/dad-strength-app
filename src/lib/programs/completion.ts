import type { SupabaseClient } from '@supabase/supabase-js'
import { findOrCreateSession } from '../sessionLookup'
import { localMidnightIso } from '../today'
import { advanceWeekIfDone } from './advance'
import { RUN_EPOCH } from './run'
import { isCompletable, scheduledDayNumbers } from './schedule'
import type { ProgramConfig } from './types'

export const AUDIBLE = 'audible:v1'
export type Audible = { note: string; minutes: number | null }
export type Completion = { id: string; notes: string | null; created_at: string; log_type: string }
export type Session = { program: ProgramConfig; week: number; day: number; startedAt: string | null }
type Workout = { id: string; workout_data: Record<string, unknown> | null }
type SaveResult = { error?: { message?: string } | null }
type Finish = { audible: Audible } | {
  workoutId: string
  upsert: (row: Record<string, unknown>) => Promise<SaveResult>
}

export function isToday(at: string, now = new Date()) {
  const when = new Date(at)
  return Number.isFinite(when.getTime()) && localMidnightIso(when) === localMidnightIso(now)
}

// Only the streak shim carries the private text. Older shims and legacy
// workout rows may have plain text or no notes at all.
export function audibleDetails(notes: string | null): Audible | null {
  if (!notes) return null
  try {
    const a = JSON.parse(notes)?.audible
    return typeof a?.note === 'string' && (a.minutes === null || Number.isInteger(a.minutes)) ? a : null
  } catch { return null }
}

export function isAudible(row: Completion) {
  return row.log_type === 'session_complete' && row.notes === AUDIBLE
}

// The day page also reads the row early for its time-crunch setting. If
// missing, recheck inside the shared lookup after building the prescription.
// A concurrent insert on a different device wins the 23505 race.
export async function getOrCreateWorkout(db: SupabaseClient, userId: string, session: Session,
  payload: { workout_data: Record<string, unknown> }) {
  const { program: { slug }, week, day, startedAt } = session
  const runStart = startedAt ?? RUN_EPOCH
  const lookup = async (): Promise<Workout | null> => {
    const { data, error } = await db.from('generated_workouts').select('id, workout_data')
      .eq('user_id', userId).eq('program_slug', slug).eq('week_number', week).eq('day_number', day)
      .gte('created_at', runStart).order('created_at', { ascending: true }).limit(1)
    if (error) throw new Error(error.message)
    return data?.[0] ?? null
  }
  const { value, shared } = await findOrCreateSession([userId, slug, week, day, runStart].join('|'), async () => {
    const existing = await lookup()
    if (existing) return { row: existing, created: false }
    const { data, error } = await db.from('generated_workouts').insert({
      user_id: userId, program_slug: slug, week_number: week, day_number: day, ...payload, exercises: [],
    }).select('id').single()
    if (error?.code === '23505') {
      const winner = await lookup()
      if (winner) return { row: winner, created: false }
    }
    if (error || !data) throw new Error(error?.message ?? 'Could not save this workout.')
    return { row: { id: data.id as string, ...payload }, created: true }
  })
  return shared ? { row: structuredClone(value.row), created: false } : value
}

export async function finishSession(db: SupabaseClient, userId: string, session: Session, finish: Finish) {
  const { program, day, week, startedAt } = session
  const scheduled = scheduledDayNumbers(program, week)
  if (!scheduled.includes(day) || !isCompletable(program.buildDay(week, day, {}))) {
    throw new Error('Rest days cannot be finished.')
  }

  let audible: Audible | null = null
  let id: string
  if ('audible' in finish) {
    const { note, minutes } = finish.audible
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) {
      throw new Error('Enter whole minutes from 1 to 1440.')
    }
    if (note.length > 160) throw new Error('Use up to 160 characters.')
    audible = { note: note.trim(), minutes }
    // No prescription was shown on Today. Leave the plan unrecorded so
    // opening after undo computes it from the current maxes and preferences.
    id = (await getOrCreateWorkout(db, userId, session, { workout_data: {} })).row.id
  } else {
    id = finish.workoutId
  }

  const label = `${program.name} · Week ${week} · Day ${day}`
  const { error } = await db.rpc('finish_training_session', {
    p_workout: id, p_started_at: startedAt, p_scheduled: scheduled, p_label: label, p_audible: audible,
  })
  if (!error) return
  // A missing function is the only safe reason to use the old writer. A
  // timeout might mean the transaction committed and the response was lost.
  if (error.code !== 'PGRST202') throw new Error(error.message)
  if ('audible' in finish) throw new Error('Audible is unavailable. Try again later.')

  const at = new Date().toISOString()
  const base = { user_id: userId, generated_workout_id: id, completed: true }
  const sentinel = await finish.upsert({
    ...base, week_number: week, day_number: day, log_type: 'session_complete',
    block_name: '__session_complete__', set_number: null, completed_at: at,
  })
  if (sentinel.error) throw new Error(sentinel.error.message ?? 'Could not finish this session.')
  const shim = await db.from('workout_logs').upsert({
    ...base, exercise_name: label, set_number: 0, weight_lbs: 0, reps: 0,
    notes: JSON.stringify({ program: program.slug, week, day }), created_at: at,
  }, { onConflict: 'user_id,generated_workout_id,exercise_name,set_number' })
  if (shim.error) throw new Error(shim.error.message)
  await advanceWeekIfDone(db, userId, program.slug, program)
}

export async function undoAudible(db: SupabaseClient, row: Completion, now = new Date()) {
  if (!isAudible(row) || !isToday(row.created_at, now)) throw new Error('Only today’s audible can be undone.')
  const { error } = await db.rpc('undo_training_audible', {
    p_id: row.id, p_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  })
  if (error) throw new Error(error.message)
}
