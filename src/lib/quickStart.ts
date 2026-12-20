import type { SupabaseClient } from '@supabase/supabase-js'

type Input = { id?: string; name: string; sets: number; reps: string }
export type Exercise = ReturnType<typeof prepareExercises>[number]
type Log = { weight: string; reps: string; completed?: boolean }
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

export function createQuickStart(db: SupabaseClient, userId: string, workoutId: string,
  exercises: Exercise[], initial: Logs, onSetError: (failed: boolean) => void) {
  let logs = initial
  let locked = false
  const pending = new Map<string, Promise<void>>()
  const failed = new Set<string>()
  const insertIds = new Map<string, string>()

  async function save(ex: Exercise, index: number, key: string, log: Log) {
    const where = { user_id: userId, workout_id: workoutId, exercise_name: ex.name, set_number: ex.offset + index + 1 }
    const lookup = async () => {
      const { data, error } = await db.from('workout_logs').select('id').match(where).maybeSingle()
      if (error) throw error
      return data?.id
    }
    const fields = values(log)
    let id = await lookup()
    if (!id) {
      // Reuse the primary key if an insert is still committing after a lost reply.
      const insertId = insertIds.get(key) ?? crypto.randomUUID()
      insertIds.set(key, insertId)
      const { data, error } = await db.from('workout_logs')
        .insert({ id: insertId, ...where, ...fields }).select('id').single()
      if (!error && data?.id === insertId) return
      if (error?.code !== '23505') throw new Error('Set insert failed')
      // A concurrent writer won a unique-key race. Confirm the exact set before updating.
      id = await lookup()
      if (!id) throw error
    }
    const { data, error } = await db.from('workout_logs').update(fields)
      .match(where).eq('id', id).select('id').single()
    if (error || data?.id !== id) throw new Error('Set update failed')
  }

  function enqueue(ex: Exercise, index: number) {
    const key = setKey(ex, index)
    const log = logs[key]
    const previous = pending.get(key) ?? Promise.resolve()
    pending.set(key, previous.then(async () => {
      try {
        await save(ex, index, key, log)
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
    const next = field ? { ...prior, [field]: value } : { ...prior, completed: !prior.completed }
    logs = { ...logs, [key]: next }
    if (!field || next.completed) enqueue(ex, index)
    return logs
  }

  async function finish() {
    if (locked) return 'busy'
    locked = true
    await Promise.all(pending.values())
    // Restored checks and unchecks have no in-memory acknowledgement. A draft
    // that has never been checked has no completed flag and needs no row.
    for (const ex of exercises) {
      for (let i = 0; i < ex.sets; i++) {
        const key = setKey(ex, i)
        if (failed.has(key) || (!pending.has(key) && logs[key]?.completed !== undefined)) enqueue(ex, i)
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

  return { change, finish }
}
