import type { SupabaseClient } from '@supabase/supabase-js'
import { updateSet } from './setVersion'

type Input = { id?: string; name: string; sets: number; reps: string }
export type Exercise = ReturnType<typeof prepareExercises>[number]
type Log = { id?: string; weight: string; reps: string; completed?: boolean; dirty?: boolean }
export type Logs = Record<string, Log>
type Draft = { logs: Logs; timer: number; timerRunning: boolean; isGraceMode: boolean }
const scopeKey = (userId: string, workoutId: string) => JSON.stringify([userId, workoutId])

export function createQuickStartTab(getStorage = () => localStorage) {
  const unsavedDrafts = new Map<string, Draft>()
  const active = new Map<string, () => Promise<void>>()

  // Keep timer ticks and set acknowledgements writing the same current snapshot.
  function openWorkoutDraft(userId: string, workoutId: string) {
    const key = `workout-state-${scopeKey(userId, workoutId)}`
    let state: Draft = { logs: {}, timer: 0, timerRunning: false, isGraceMode: false }
    try {
      // Existing drafts predate user-scoped keys. The page verifies ownership first.
      const saved = unsavedDrafts.get(key) ?? JSON.parse(
        getStorage().getItem(key) ?? getStorage().getItem(`workout-state-${workoutId}`) ?? '{}')
      state.logs = saved.logs || {}
      state.timer = saved.timer || 0
      state.isGraceMode = !!saved.isGraceMode
    } catch {
      // Storage can be absent, denied, or contain an unreadable draft.
    }
    function save(changes: Partial<Draft>) {
      state = { ...state, ...changes }
      try {
        getStorage().setItem(key, JSON.stringify({ ...state, lastUpdated: Date.now() }))
        unsavedDrafts.delete(key)
      } catch {
        // Keep the latest edit or acknowledgement across navigation in this tab.
        unsavedDrafts.set(key, state)
      }
    }
    return { initial: state, save }
  }

  function openQuickStart(db: SupabaseClient, userId: string, workoutId: string,
    exercises: Exercise[], onSetError: (failed: boolean) => void, onLogsChange: (logs: Logs) => void) {
    const key = scopeKey(userId, workoutId)
    const previous = active.get(key)?.()
    let disposed = false
    const ready = (async () => {
      // Wait even through a mount that was itself disposed while waiting.
      await previous
      if (disposed) return
      const { initial, save } = openWorkoutDraft(userId, workoutId)
      const player = await createQuickStart(db, userId, workoutId, exercises, initial.logs,
        failed => { if (!disposed) onSetError(failed) },
        logs => {
          // Persist late acknowledgements before the next restore, without notifying the old UI.
          save({ logs })
          if (!disposed) onLogsChange(logs)
        }, () => disposed)
      if (disposed) return
      const saveDraft = (changes: Partial<Draft>) => { if (!disposed) save(changes) }
      return { initial, player, saveDraft }
    })()
    async function dispose() {
      disposed = true
      // Restore failures reach the caller via ready and have no writes to drain.
      const session = await ready.catch(() => undefined)
      await session?.player.drain()
      if (active.get(key) === dispose) active.delete(key)
    }
    active.set(key, dispose)
    return { ready, dispose }
  }
  return { openWorkoutDraft, openQuickStart }
}

export const { openQuickStart } = createQuickStartTab()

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

type SavedRow = { id: string; weight_lbs: number; reps: number; completed: boolean }

function savedLog(row: SavedRow): Log {
  return { id: row.id, weight: String(row.weight_lbs ?? ''), reps: String(row.reps ?? ''), completed: !!row.completed }
}

export async function createQuickStart(db: SupabaseClient, userId: string, workoutId: string,
  exercises: Exercise[], initial: Logs, onSetError: (failed: boolean) => void, onLogsChange?: (logs: Logs) => void,
  disposed = () => false) {
  const scope = { user_id: userId, workout_id: workoutId }
  // Both restore and save use the lowest id when a set has duplicate rows.
  const { data: rows, error } = await db.from('workout_logs')
    .select('id, exercise_name, set_number, weight_lbs, reps, completed').match(scope).order('id')
  if (error || !rows) throw new Error('Set restore failed')

  let logs = { ...initial }
  const missingDrafts = new Set<string>()
  const failed = new Set<string>()
  for (const ex of exercises) {
    for (let i = 0; i < ex.sets; i++) {
      const key = setKey(ex, i)
      const row = rows.find(r => r.exercise_name === ex.name && r.set_number === setNumber(ex, i))
      const draft = logs[key]
      if (row && !draft?.dirty) {
        logs[key] = savedLog(row)
      } else if (draft && (row || draft.completed !== undefined)) {
        // Keep explicit unchecks and the retry id of any insert still in flight.
        logs[key] = {
          ...draft,
          id: row?.id ?? draft.id ?? crypto.randomUUID(),
          completed: draft.completed ?? row?.completed,
        }
        if (draft.dirty) failed.add(key)
        else missingDrafts.add(key)
      }
    }
  }
  onLogsChange?.(logs)
  onSetError(failed.size > 0)
  let finishing: ReturnType<typeof complete> | undefined
  const pending = new Map<string, Promise<void>>()

  async function save(ex: Exercise, index: number, log: Log): Promise<Log | undefined> {
    const where = { ...scope, exercise_name: ex.name, set_number: setNumber(ex, index) }
    const columns = 'id, weight_lbs, reps, completed, version'
    type Row = SavedRow & { version: number }
    const lookup = async () => {
      const { data, error } = await db.from('workout_logs').select(columns)
        .match(where).order('id').limit(1).maybeSingle()
      if (error) throw error
      return data as Row | null
    }
    const fields = values(log)
    const matches = (row: SavedRow) => row.weight_lbs === fields.weight_lbs &&
      row.reps === fields.reps && row.completed === fields.completed
    let row = await lookup()
    if (disposed()) return
    if (!row) {
      const { data, error } = await db.from('workout_logs')
        .insert({ id: log.id, ...where, ...fields }).select(columns).single()
      if (!error && data?.id && data.id === log.id && matches(data)) return { ...log, dirty: false }
      if (error?.code !== '23505') throw new Error('Set insert failed')
      if (disposed()) return
      row = await lookup()
      if (disposed()) return
      if (!row) throw error
      // A lost reply to this insert can be confirmed by reading it back.
      if (log.dirty && row.id === log.id && matches(row)) return { ...log, dirty: false }
    }
    // An untouched draft is insert-only. Another device (or a delayed insert)
    // may have saved this set since the initial read.
    if (!log.dirty) return savedLog(row)
    // Write even when the row already holds these values: an earlier edit may
    // still be on its way, and only a newer version makes it miss.
    const { data, error } = await updateSet(db, 'workout_logs', row, fields, columns)
    const saved = data as Row | null
    if (error || !saved || saved.id !== row.id || !matches(saved)) throw new Error('Set update failed')
    return { ...log, id: saved.id, dirty: false }
  }

  function enqueue(ex: Exercise, index: number) {
    const key = setKey(ex, index)
    const log = logs[key]
    const previous = pending.get(key) ?? Promise.resolve()
    pending.set(key, previous.then(async () => {
      if (disposed()) return
      try {
        const confirmed = await save(ex, index, log)
        // A queued newer edit owns the draft even if this request succeeded.
        if (!confirmed || logs[key] !== log) return
        logs = { ...logs, [key]: confirmed }
        onLogsChange?.(logs)
        missingDrafts.delete(key)
        failed.delete(key)
      } catch {
        failed.add(key)
      }
      onSetError(failed.size > 0)
    }))
  }

  function change(ex: Exercise, index: number, field?: 'weight' | 'reps', value = '') {
    if (finishing || disposed()) return logs
    const key = setKey(ex, index)
    const prior = logs[key] ?? { weight: '', reps: '' }
    // Include the retry id in the draft before starting the first write.
    const next = field
      ? { ...prior, [field]: value }
      : { ...prior, id: prior.id ?? crypto.randomUUID(), completed: !prior.completed }
    logs = { ...logs, [key]: { ...next, dirty: true } }
    onLogsChange?.(logs)
    // Inputs before the first check are local only. An unchecked saved set is still editable.
    if (next.completed !== undefined) {
      missingDrafts.delete(key)
      enqueue(ex, index)
    }
    return logs
  }

  async function finish() {
    if (finishing || disposed()) return 'busy'
    finishing = complete()
    return finishing
  }

  async function complete() {
    await Promise.all(pending.values())
    if (disposed()) return 'busy'
    for (const ex of exercises) {
      for (let i = 0; i < ex.sets; i++) {
        const key = setKey(ex, i)
        if (failed.has(key) || missingDrafts.has(key)) enqueue(ex, i)
      }
    }
    await Promise.all(pending.values())
    if (disposed()) return 'busy'
    if (failed.size) {
      finishing = undefined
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
    finishing = undefined
    return 'status'
  }

  function drain() {
    return Promise.all([finishing, ...pending.values()])
  }

  return { change, finish, getLogs: () => logs, drain }
}
