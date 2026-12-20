import type { SupabaseClient } from '@supabase/supabase-js'

type Input = { id?: string; name: string; sets: number; reps: string }
export type Exercise = ReturnType<typeof prepareExercises>[number]
type Log = { id?: string; weight: string; reps: string; completed?: boolean }
export type Logs = Record<string, Log>

export function prepareExercises(inputs: Input[]) {
  const ids = new Set<string>()
  const counts = new Map<string, number>()
  return inputs.map((ex, index) => {
    let id = ex.id || `ex-${index}`
    while (ids.has(id)) id += `-${index}`
    ids.add(id)
    // Number repeated names consecutively, independent of the order sets are checked.
    const offset = counts.get(ex.name) ?? 0
    counts.set(ex.name, offset + ex.sets)
    return { ...ex, id, offset, target_reps: ex.reps }
  })
}

export const setKey = (ex: Exercise, index: number) => `${ex.id}-${index}`
const setNumber = (ex: Exercise, index: number) => ex.offset + index + 1

function values(log: Log) {
  return { weight_lbs: parseFloat(log.weight) || 0, reps: parseInt(log.reps) || 0, completed: !!log.completed }
}

export function summarizeSets(exercises: Exercise[], logs: Logs, historical: Record<string, number>) {
  let volume = 0
  const records = new Map<string, { exercise: string; weight: number; reps: number }>()
  for (const ex of exercises) {
    for (let i = 0; i < ex.sets; i++) {
      const log = logs[setKey(ex, i)]
      if (!log?.completed) continue
      const { weight_lbs: weight, reps } = values(log)
      volume += weight * reps
      if (weight > (records.get(ex.name)?.weight ?? historical[ex.name] ?? 0)) {
        records.set(ex.name, { exercise: ex.name, weight, reps })
      }
    }
  }
  return { volume, newPRs: [...records.values()] }
}

function savedLog(row: { id: string; weight_lbs: number; reps: number; completed: boolean }): Log {
  return { id: row.id, weight: String(row.weight_lbs ?? ''), reps: String(row.reps ?? ''), completed: !!row.completed }
}

export async function createQuickStart(db: SupabaseClient, userId: string, workoutId: string,
  exercises: Exercise[], initial: Logs, onSetError: (failed: boolean) => void) {
  const scope = { user_id: userId, workout_id: workoutId }
  // Both restore and save use the lowest id when a set has duplicate rows.
  const { data: rows, error } = await db.from('workout_logs')
    .select('id, exercise_name, set_number, weight_lbs, reps, completed').match(scope).order('id')
  if (error || !rows) throw new Error('Set restore failed')

  let logs = { ...initial }
  const missingDrafts = new Set<string>()
  for (const ex of exercises) {
    for (let i = 0; i < ex.sets; i++) {
      const key = setKey(ex, i)
      const row = rows.find(r => r.exercise_name === ex.name && r.set_number === setNumber(ex, i))
      const draft = logs[key]
      if (row) logs[key] = savedLog(row)
      else if (draft?.completed !== undefined) {
        // Older drafts may predate persisted insert ids.
        logs[key] = { ...draft, id: draft.id ?? crypto.randomUUID() }
        missingDrafts.add(key)
      }
    }
  }
  let locked = false
  const pending = new Map<string, Promise<void>>()
  const failed = new Set<string>()

  async function save(ex: Exercise, index: number, key: string, log: Log) {
    const where = { ...scope, exercise_name: ex.name, set_number: setNumber(ex, index) }
    const lookup = async () => {
      const { data, error } = await db.from('workout_logs').select('id, weight_lbs, reps, completed')
        .match(where).order('id').limit(1).maybeSingle()
      if (error) throw error
      return data
    }
    const fields = values(log)
    let row = await lookup()
    if (!row) {
      const { data, error } = await db.from('workout_logs')
        .insert({ id: log.id, ...where, ...fields }).select('id').single()
      if (!error && data?.id && data.id === log.id) return
      if (error?.code !== '23505') throw new Error('Set insert failed')
      row = await lookup()
      if (!row) throw error
    }
    // An untouched draft is insert-only. Another device (or a delayed insert)
    // may have saved this set since the initial read.
    if (missingDrafts.has(key)) {
      logs = { ...logs, [key]: savedLog(row) }
      return
    }
    const { data, error } = await db.from('workout_logs').update(fields)
      .match(where).eq('id', row.id).select('id').single()
    if (error || data?.id !== row.id) throw new Error('Set update failed')
  }

  function enqueue(ex: Exercise, index: number) {
    const key = setKey(ex, index)
    const log = logs[key]
    const previous = pending.get(key) ?? Promise.resolve()
    pending.set(key, previous.then(async () => {
      try {
        await save(ex, index, key, log)
        missingDrafts.delete(key)
        failed.delete(key)
      } catch {
        failed.add(key)
      }
      onSetError(failed.size > 0)
    }))
  }

  function change(ex: Exercise, index: number, field?: 'weight' | 'reps', value = '') {
    if (locked) return logs
    const key = setKey(ex, index)
    const prior = logs[key] ?? { weight: '', reps: '' }
    // Include the retry id in the draft before starting the first write.
    const next = field
      ? { ...prior, [field]: value }
      : { ...prior, id: prior.id ?? crypto.randomUUID(), completed: !prior.completed }
    logs = { ...logs, [key]: next }
    if (!field || next.completed) {
      missingDrafts.delete(key)
      enqueue(ex, index)
    }
    return logs
  }

  async function finish() {
    if (locked) return 'busy'
    locked = true
    await Promise.all(pending.values())
    for (const ex of exercises) {
      for (let i = 0; i < ex.sets; i++) {
        const key = setKey(ex, i)
        if (failed.has(key) || missingDrafts.has(key)) enqueue(ex, i)
      }
    }
    await Promise.all(pending.values())
    if (failed.size) {
      locked = false
      return 'sets'
    }
    try {
      const { data, error } = await db.from('workouts')
        .update({ status: 'completed', completed_at: new Date().toISOString() })
        .eq('id', workoutId).eq('user_id', userId).select('id').single()
      if (!error && data?.id === workoutId) return 'saved'
    } catch {
      // A rejected request and an unconfirmed update both leave Finish available.
    }
    locked = false
    return 'status'
  }

  return { change, finish, getLogs: () => logs }
}
