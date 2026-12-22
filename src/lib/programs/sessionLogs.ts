// Cards render the latest local entries. Keep the input strings (including
// cleared fields) through remounts, but send only database columns.
import { isLights, usesLights } from './lights'
import { rpeToRir, usesRir } from './effort'
import type { LiftPrescription, PlyoPrescription } from './types'

type Card = LiftPrescription | PlyoPrescription
export type SetEntry = {
  setIndex: number
  weight: string
  reps: string
  done: boolean
  rpe: number | null
  lights: number | null
}
export type SessionLogRow = {
  id?: string
  created_at?: string
  block_name: string
  slot: string | null
  set_number: number | null
  log_type: string
  weight_lbs?: number | null
  reps?: number | null
  rpe?: number | null
  lights?: number | null
  rir_actual?: number | null
  completed?: boolean | null
  completed_at?: string | null
  notes?: string | null
  metcon_time_seconds?: number | null
  metcon_rounds?: number | null
  entry?: SetEntry
}

export function setLog(item: Card, logs: SessionLogRow[], number: number) {
  const matches = logs.filter(r => r.block_name === item.name && r.set_number === number)
  return matches.find(r => r.slot === item.slot) ?? matches.find(r => r.slot == null)
}

export function setEntries(item: Card, logs: SessionLogRow[]): SetEntry[] {
  return Array.from({ length: item.sets }, (_, i) => {
    const row = setLog(item, logs, i + 1)
    if (row?.entry) return row.entry
    const plan = item.kind === 'lift' ? item.setPlan?.[i] : undefined
    const target = item.kind === 'lift' ? plan?.targetWeightLbs ?? item.targetWeightLbs : null
    return {
      setIndex: i,
      weight: String(row ? row.weight_lbs ?? '' : target ?? ''),
      reps: String(row ? row.reps ?? '' : plan?.reps ?? item.reps),
      done: row?.completed === true,
      rpe: row?.rpe ?? null,
      lights: isLights(row?.lights) ? row.lights : null,
    }
  })
}

// Working loads and reps cascade only to later unlogged straight sets.
// A wave has its own prescription on each line (FOR-263).
export function editSets(sets: SetEntry[], idx: number, field: keyof SetEntry, value: unknown, wave = false) {
  if (sets[idx][field] === value) return []
  const cascade = !wave && (field === 'weight' || field === 'reps')
  return sets.filter((s, i) => i === idx || (cascade && i > idx && !s.done && s[field] !== value))
    .map(s => ({ ...s, [field]: value }))
}

export function setRows(item: Card, changes: SetEntry[], notes = ''): SessionLogRow[] {
  const now = new Date().toISOString()
  return changes.map(s => ({
    entry: s, block_name: item.name, slot: item.slot, set_number: s.setIndex + 1,
    reps: s.reps === '' ? null : parseInt(s.reps) || null,
    completed: s.done, completed_at: s.done ? now : null,
    ...(item.kind === 'plyo' ? {
      log_type: 'skill_work',
      notes: s.setIndex === 0 ? notes || null : null,
    } : {
      log_type: 'strength_set',
      weight_lbs: s.weight === '' ? null : parseFloat(s.weight) || null,
      rpe: s.rpe,
      rir_actual: usesRir(item) && s.rpe != null ? rpeToRir(s.rpe) : null,
      lights: usesLights(item.slot, item.name, item.maxKey) && isLights(s.lights) ? s.lights : null,
    }),
  }))
}

type Base = { user_id: string; generated_workout_id: string; week_number: number; day_number: number }
type Cut = { block_name: string; slot: string; above: number }
type Result = { error?: { message?: string } | null }
type Remove = (cut: Base & Omit<Cut, 'slot'> & { slot: string | null }) => Promise<Result>
type Job = SessionLogRow | Cut
const key = (r: Job) => JSON.stringify([r.block_name, r.slot, 'above' in r ? 'delete' : r.set_number])
const removed = (cut: Cut, r: SessionLogRow) => r.block_name === cut.block_name &&
  (r.slot == null || r.slot === cut.slot) && (r.set_number ?? 0) > cut.above

// A page reopened in this tab while a save is pending must join the same
// writer. Release it when clean so subsequent visits read fresh server data.
export type SessionWriter = ReturnType<typeof createWriter>
const active = new Map<string, SessionWriter>()
export function sessionWriter(base: Base, upsert: (row: Record<string, unknown>) => Promise<Result>,
  remove: Remove) {
  const id = JSON.stringify([base.user_id, base.generated_workout_id])
  return active.get(id) ?? createWriter(id, { ...base }, upsert, remove)
}

function createWriter(id: string, base: Base, upsert: (row: Record<string, unknown>) => Promise<Result>,
  remove: Remove) {
  const edits = new Map<string, SessionLogRow>()
  const cuts = new Map<string, Cut>()
  const pending = new Map<string, Job>()
  const failed = new Set<string>()
  const listeners = new Set<() => void>()
  let running: Promise<void> | null = null
  let requested = false

  const status = () => failed.size ? 'failed' : pending.size ? 'saving' : 'saved'
  function notify() {
    if (pending.size) active.set(id, writer)
    else active.delete(id)
    for (const listener of listeners) listener()
  }

  // One pass per burst of edits. An error leaves its job in place, without
  // spinning. A newer edit during an await requests another pass.
  async function run() {
    while (requested) {
      requested = false
      for (const [k, job] of [...pending]) {
        if (pending.get(k) !== job) continue
        // Regrowth after a failed delete must wait, or retrying that delete
        // would wipe the replacement set.
        if (!('above' in job) && [...pending.values()].some(j => 'above' in j && removed(j, job))) continue
        let saved = false
        try {
          if ('above' in job) {
            // Also remove legacy rows without a slot. Retrying both is idempotent.
            saved = !(await remove({ ...base, ...job })).error &&
              !(await remove({ ...base, ...job, slot: null })).error
          } else {
            const { entry: _entry, ...row } = job
            saved = !(await upsert({ ...row, ...base })).error
          }
        } catch { /* a rejected request is also an unsaved row */ }
        if (saved && pending.get(k) === job) {
          pending.delete(k)
          failed.delete(k)
        } else if (!saved && pending.has(k)) failed.add(k)
        notify()
      }
    }
    running = null
  }

  function request() {
    requested = true
    running ??= Promise.resolve().then(run)
    notify()
  }

  const writer = {
    base: Object.freeze(base),
    status,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    overlay(loaded: SessionLogRow[]) {
      const deleted = [...cuts.values()]
      return [...edits.values(), ...loaded.filter(r => !edits.has(key(r)) && !deleted.some(c => removed(c, r)))]
    },
    save(rows: SessionLogRow[], loaded: SessionLogRow[] = []) {
      for (const input of rows) {
        const row = { ...input }
        const k = key(row)
        const previous = edits.get(k) ?? loaded.find(r => key(r) === k)
        // Tapping Log again on an unchanged result must not rewrite its
        // timestamp. A failed save still gets its retry below.
        if (previous && row.set_number == null && previous.completed === row.completed &&
          previous.notes === row.notes && (previous.metcon_time_seconds ?? null) === (row.metcon_time_seconds ?? null) &&
          (previous.metcon_rounds ?? null) === (row.metcon_rounds ?? null)) continue
        edits.set(k, row)
        pending.set(k, row)
      }
      if (pending.size) request()
    },
    resize(item: Card, count: number) {
      const card = { block_name: item.name, slot: item.slot }
      if (count < item.sets) {
        const cut = { ...card, above: count }
        const k = key(cut)
        for (const [rk, row] of edits) {
          if (!removed(cut, row)) continue
          edits.delete(rk)
          pending.delete(rk)
          if (failed.delete(rk)) failed.add(k)
        }
        cuts.set(k, { ...cut, above: Math.min(count, cuts.get(k)?.above ?? count) })
        const prior = pending.get(k)
        pending.set(k, prior && 'above' in prior && prior.above < count ? prior : cut)
      } else {
        // Blank local lines have no database row until the first edit.
        for (let n = item.sets + 1; n <= count; n++) {
          const row = { ...card, set_number: n, log_type: item.kind === 'lift' ? 'strength_set' : 'skill_work' }
          if (!edits.has(key(row))) edits.set(key(row), row)
        }
      }
      if (pending.size) request()
    },
    async drain() {
      // An in-flight request can itself fail. Wait before deciding what to retry.
      while (running) await running
      if (pending.size) request()
      while (running) await running
      if (pending.size) throw new Error('Some changes are still unsaved. Try finishing again.')
    },
    async finish(complete: () => Promise<void>) {
      do { await writer.drain() } while (running)
      await complete()
    },
  }
  return writer
}
