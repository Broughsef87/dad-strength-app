'use client'

// ── Generic training day page ─────────────────────────────────────────────────
// Works for any program in src/lib/programs. The day plan is DETERMINISTIC —
// built client-side from config + the user's maxes. No AI call, no timeout,
// no schema validation. The plan is persisted to generated_workouts once so
// session logs (ares_session_logs) have a stable id to hang off, and the
// battle-tested upsert-logging / session_complete-sentinel flow carries over
// from the Zeus engine unchanged.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import {
  ArrowLeft, CheckCircle2, Check, ChevronDown, ChevronUp, Clock, Dumbbell, Flame,
  AlertTriangle, Trophy, Zap, Wind, Pause, Play, RotateCcw, Link2, Repeat, Search, History,
  Plus, Minus, X,
} from 'lucide-react'
import { createClient } from '../../../../utils/supabase/client'
import { useUser } from '../../../../contexts/UserContext'
import ForgeLoader from '../../../../components/ForgeLoader'
import MaxesCard from '../../../../components/MaxesCard'
import {
  DayPlan, LiftPrescription, MetconPrescription, OutsideSession,
  PlyoPrescription, PrepPrescription, getProgram, rampOriginFor,
} from '../../../../lib/programs'
import { computeAdjustments, RPE_HINTS } from '../../../../lib/programs/autoreg'
import { usesRir, targetRirOf, rirToRpe, rpeToRir, rirHint, RIR_MAX, addedEffort } from '../../../../lib/programs/effort'
import { LIGHTS_LABEL, LIGHTS_HINT, usesLights, isLights, shouldAskDeload } from '../../../../lib/programs/lights'
import DeloadAsk from '../../../../components/DeloadAsk'
import KneeScore from '../../../../components/KneeScore'
import { parseKneeScores, type KneeScores } from '../../../../lib/programs/kneeGate'
import ExerciseVideoButton from '../../../../components/workout/ExerciseVideoButton'
import { findOrCreateSession } from '../../../../lib/sessionLookup'
import { doubleProgression, loadTargets as toLoadTargets } from '../../../../lib/programs/progression'
import { EXERCISE_LIBRARY, CATEGORY_LABELS, ExerciseCategory, searchLibrary, normalizeExerciseName } from '../../../../lib/programs/exerciseLibrary'
import { runStartedAt } from '../../../../lib/programs/run'
import { advanceWeekIfDone, fetchDoneDays } from '../../../../lib/programs/advance'
import { withSetCount } from '../../../../lib/programs/setPlan'
import { BAR, plateString } from '../../../../lib/plates'
import { TIME_CONSTRAINED_MAX_SETS } from '../../../../lib/programs/timeConstrained'
import { RECORDED, isRecorded, isTrained, samePlan, serialWriter, sessionPlan } from '../../../../lib/programs/sessionPlan'
import type { ProgramConfig } from '../../../../lib/programs/types'
import { isCompletable, scheduledDayNumbers, scheduledDoneDays, sessionsThisWeek }
  from '../../../../lib/programs/schedule'

// ── Types ──────────────────────────────────────────────────────────────────────

interface SessionLogRow {
  block_name: string
  log_type: string
  set_number: number | null
  weight_lbs: number | null
  reps: number | null
  rpe: number | null
  /** Competition lights, 0–3, on the snatch and clean & jerk (FOR-337). */
  lights?: number | null
  slot: string | null
  completed: boolean | null
  completed_at: string | null
  notes: string | null
  metcon_time_seconds: number | null
  metcon_rounds: number | null
}

interface SetEntry {
  setIndex: number
  weight: string
  reps: string
  done: boolean
  rpe: number | null
  lights: number | null
}

// A logged set is identified by its SLOT as well as its name. Power Dad lists
// the top single and the back-offs under one name ("Power Clean", "Snatch")
// on 14 days, and keyed on name + set number the two cards wrote the same
// rows: logging back-off set 1 overwrote the top single, and on reload the
// top card showed the back-off's weight. Reproduced locally; 89 rows were
// lost that way across four seeded Power Dad users.
//
// The database needs a unique index on this key — supabase/pending/
// 20261026_set_log_key_includes_slot.sql, to be applied AFTER this code is
// deployed. Until it is, Postgres answers 42P10 (no matching constraint) and
// the writer falls back to the old key, so this code is safe on either side.
const UPSERT_CONFLICT = 'user_id,generated_workout_id,block_name,slot,set_number'
const LEGACY_CONFLICT = 'user_id,generated_workout_id,block_name,set_number'
let logConflictKey = UPSERT_CONFLICT
/** Whether a logged row belongs to this card: same name, and same slot when the row recorded one. */
const ownsLog = (item: { name: string; slot: string }, l: { block_name: string; slot?: string | null }) =>
  l.block_name === item.name && (l.slot == null || l.slot === item.slot)
// Thrown by a load that a newer load (or an unmount) has overtaken.
const STALE_LOAD = Symbol('stale load')

// ── Plate math + warm-up ramps ─────────────────────────────────────────────────

interface RampSet { weight: number; reps: number }

// Deterministic warm-up climb to the first working weight: bar → 40 → 55 →
// 70 → 82%, dropping rungs that land within 10 lb of the work weight.
function rampFor(target: number | null | undefined): RampSet[] {
  if (target == null || target <= BAR + 15) return []
  const steps = [
    { p: 0, reps: 8 }, { p: 0.4, reps: 5 }, { p: 0.55, reps: 4 },
    { p: 0.7, reps: 3 }, { p: 0.82, reps: 1 },
  ]
  const out: RampSet[] = []
  let last = 0
  for (const s of steps) {
    const w = s.p === 0 ? BAR : Math.max(BAR, Math.round((target * s.p) / 5) * 5)
    if (w <= last) continue
    if (w >= target - 10) break
    out.push({ weight: w, reps: s.reps })
    last = w
  }
  return out
}

// ── Exercise substitutions ─────────────────────────────────────────────────────
// Persistent per (program, slot, original name) — a swap survives across weeks
// because the plan is rebuilt deterministically and re-subbed on every load.

type SubsMap = Record<string, string> // `${slot}::${originalName}` → subName

function applySubs(plan: DayPlan, subs: SubsMap): DayPlan {
  if (Object.keys(subs).length === 0) return plan
  return {
    ...plan,
    items: plan.items.map(i => {
      if (i.kind !== 'lift' && i.kind !== 'plyo') return i
      const sub = subs[`${i.slot}::${i.name}`]
      return sub && sub !== i.name ? { ...i, name: sub, subbedFrom: i.name } : i
    }),
  }
}

// ── Session overrides — add/remove sets and exercises ──────────────────────────
// Per-session customization stored on generated_workouts.workout_data.overrides
// (jsonb — no migration). Scoped to that week+day: "extra set today", "skip
// curls today", "add band pull-aparts". Recurring changes belong to swaps.

interface SessionOverrides {
  setCounts?: Record<string, number>          // slot → overridden set count
  removedSlots?: string[]                     // hidden prescribed items
  addedExercises?: Array<{ slot: string; name: string; sets: number; reps: number }>
}

function hasOverrides(o: SessionOverrides): boolean {
  return Object.keys(o.setCounts ?? {}).length > 0 || (o.removedSlots?.length ?? 0) > 0 || (o.addedExercises?.length ?? 0) > 0
}

function applyOverrides(plan: DayPlan, o: SessionOverrides): DayPlan {
  const removed = new Set(o.removedSlots ?? [])
  let items = plan.items.filter(i => !removed.has(i.slot))
  if (o.setCounts) {
    items = items.map(i => {
      if ((i.kind === 'lift' || i.kind === 'plyo') && o.setCounts![i.slot] != null) {
        // ONE helper for every site that moves a set count, so the plan cannot
        // be left behind (FOR-263, Codex r1 found three sites that had been).
        return withSetCount(i, o.setCounts![i.slot])
      }
      return i
    })
  }
  for (const a of o.addedExercises ?? []) {
    if (removed.has(a.slot)) continue
    items = [...items, { kind: 'lift', slot: a.slot, name: a.name, sets: a.sets, reps: a.reps, rpe: 7, effort: addedEffort(a.name) }]
  }
  return { ...plan, items }
}

// Last (absolute) week of the mesocycle that `week` falls in. Mesos are the
// 4-week blocks 1-4 / 5-8 / 9-12; the test week (13) is its own.
function mesoLastWeek(week: number, macroWeeks: number): number {
  const wim = ((week - 1) % macroWeeks) + 1
  const cycleStart = week - (wim - 1)
  const lastWim = Math.min(Math.ceil(wim / 4) * 4, macroWeeks)
  return cycleStart + lastWim - 1
}

// Whether a stored swap is in scope for the session being viewed.
//   • created_week null → legacy swap, always applies (pre-scope behavior)
//   • repeat_meso       → created_week through that meso's last week
//   • otherwise         → only the exact session (week + day) it was made;
//                         legacy rows without created_day fall back to week-level
function subInScope(
  createdWeek: number | null, createdDay: number | null, repeatMeso: boolean,
  currentWeek: number, currentDay: number, macroWeeks: number,
): boolean {
  if (createdWeek == null) return true
  if (currentWeek < createdWeek) return false
  if (repeatMeso) return currentWeek <= mesoLastWeek(createdWeek, macroWeeks)
  return currentWeek === createdWeek && (createdDay == null || createdDay === currentDay)
}

// ── Progression (server-derived, same pattern as Zeus) ────────────────────────

/** The program-state inputs a prescription is built from, as one comparable string. */
const prescriptionInputs = (p: { deloadWeeks: number[]; jumpRampRestarts: number[]; kneeScores: KneeScores; startedAt: string | null }): string =>
  JSON.stringify([p.startedAt, [...p.deloadWeeks].sort((a, b) => a - b), [...p.jumpRampRestarts].sort((a, b) => a - b),
    Object.entries(p.kneeScores).sort(([a], [b]) => Number(a) - Number(b))])

async function fetchProgramState(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, userId: string, slug: string,
): Promise<{ week: number; deloadWeeks: number[]; deloadDismissed: number[]; jumpRampRestarts: number[]; kneeScores: KneeScores; startedAt: string | null }> {
  const { data: prog, error } = await supabase
    .from('user_programs')
    .select('current_week, preferences, started_at')
    .eq('user_id', userId).eq('program_slug', slug).eq('status', 'active')
    .maybeSingle()
  // A failed read is not an empty one: no knee scores would prescribe the
  // ungated ladder, a level too high after a bad knee (Codex PR #121 r3).
  if (error) throw new Error(`Could not load your program: ${error.message ?? 'read failed'}`)
  const dw = prog?.preferences?.deload_weeks
  // EVERY week the athlete has restarted their jump ramp (FOR-244), not just
  // the last — a past week keeps the ramp it was actually trained under.
  const jr = prog?.preferences?.jump_ramp_restarts
  return {
    jumpRampRestarts: Array.isArray(jr) ? jr.filter((n: unknown) => typeof n === 'number' && n > 0) : [],
    // Thursday and next-morning knee scores (FOR-359) that gate the sprint ladder.
    kneeScores: parseKneeScores(prog?.preferences?.knee_scores),
    // The run the knee check saves into: a restart changes it (FOR-359).
    startedAt: typeof prog?.started_at === 'string' ? prog.started_at : null,
    week: prog?.current_week ?? 1,
    deloadWeeks: Array.isArray(dw) ? dw.filter((n: unknown) => typeof n === 'number') : [],
    // Weeks the miss-trend deload question was answered "not yet" (FOR-337).
    deloadDismissed: Array.isArray(prog?.preferences?.deload_dismissed)
      ? prog.preferences.deload_dismissed.filter((n: unknown) => typeof n === 'number') : [],
  }
}

async function fetchMaxes(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, userId: string,
): Promise<Record<string, number>> {
  const { data } = await supabase
    .from('user_maxes')
    .select('lift_key, value_lbs')
    .eq('user_id', userId)
  const out: Record<string, number> = {}
  for (const r of data ?? []) out[r.lift_key] = Number(r.value_lbs)
  return out
}

// The classic-lift misses of the sessions BEFORE this one, most recent first,
// counting only sessions that had a lift rated in lights (FOR-337). Two are
// enough: the deload question looks at the last three sessions, and the third
// is the one on screen. A failed read is null, and the question stays quiet.
async function fetchPriorMisses(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, userId: string, slug: string, runStart: string, currentId: string | null,
  week: number, day: number,
): Promise<number[] | null> {
  const { data: ws, error } = await supabase
    .from('generated_workouts').select('id, week_number, day_number')
    .eq('user_id', userId).eq('program_slug', slug).gte('created_at', runStart)
    .lte('week_number', week)
    .order('week_number', { ascending: false }).order('day_number', { ascending: false })
    .limit(12)
  if (error) return null
  // Only sessions BEFORE this one: reopening week 2 must not read week 5's
  // misses into a question about week 3 (Codex r1).
  const ids = ((ws ?? []) as Array<{ id: string; week_number: number; day_number: number }>)
    .filter(w => w.id !== currentId && (w.week_number < week || (w.week_number === week && w.day_number < day)))
    .map(w => w.id)
  if (!ids.length) return []
  const { data: rows, error: e2 } = await supabase
    .from('ares_session_logs').select('generated_workout_id, lights')
    .in('generated_workout_id', ids).eq('log_type', 'strength_set').eq('completed', true)
    .not('lights', 'is', null)
  if (e2) return null
  const misses: Record<string, number> = {}
  for (const r of (rows ?? []) as Array<{ generated_workout_id: string; lights: number }>) {
    misses[r.generated_workout_id] = (misses[r.generated_workout_id] ?? 0) + (r.lights === 0 ? 1 : 0)
  }
  return ids.filter(id => id in misses).slice(0, 2).map(id => misses[id])
}

// The error is RETURNED, not swallowed. Whether a session has been trained is
// read off these rows (FOR-248), and a failed read that came back as "no logs"
// would draw a trained session from today's build — and the next log would then
// record that build over what it was actually trained under (Codex r1).
async function fetchSessionLogs(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, generatedWorkoutId: string,
): Promise<{ logs: SessionLogRow[]; error: { code?: string; message?: string } | null }> {
  const { data, error } = await supabase
    .from('ares_session_logs')
    .select('block_name, log_type, set_number, weight_lbs, reps, rpe, lights, slot, completed, completed_at, notes, metcon_time_seconds, metcon_rounds')
    .eq('generated_workout_id', generatedWorkoutId)
  return { logs: (data ?? []) as SessionLogRow[], error: error ?? null }
}

// Per-lift history: the top logged set for each slot in the EARLIER weeks of the
// current mesocycle. Lets you see "what did I hit last week on this movement"
// right on the card. Scoped through generated_workouts so week numbers can't
// collide with a program the user ran previously.
// `name` is the movement the slot showed that week, read off the plan recorded
// on its row: a rotation or a swap puts a different lift in the same slot, and
// its loads say nothing about today's (Codex r1, PR #90). Absent on a row with
// no recorded plan.
export interface SlotHistoryEntry { week: number; weight: number; reps: number; name?: string }
type LiftHistory = Record<string, SlotHistoryEntry[]>

async function fetchLiftHistory(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, userId: string, slug: string, weekNumber: number, macroWeeks: number,
): Promise<LiftHistory> {
  const weekInMacro = ((weekNumber - 1) % macroWeeks) + 1
  // Meso start within the macro: weeks 1-4 → 1, 5-8 → 5, 9-12 → 9 (test week 13
  // has no history worth showing). 4-week mesos.
  const mesoStartInMacro = weekInMacro > 12 ? 9 : Math.floor((weekInMacro - 1) / 4) * 4 + 1
  const mesoStart = weekNumber - (weekInMacro - mesoStartInMacro)
  if (weekNumber <= mesoStart) return {} // first week of the meso — nothing prior

  const { data: workouts } = await supabase
    .from('generated_workouts')
    .select('id, week_number, workout_data')
    .eq('user_id', userId).eq('program_slug', slug)
    .gte('week_number', mesoStart).lt('week_number', weekNumber)
    // and the same RUN — otherwise 'what you did in week 2' can be from an
    // attempt you abandoned months ago
    .gte('created_at', await runStartedAt(supabase, userId, slug))
  const weekById: Record<string, number> = {}
  // A log row with no block_name (legacy) takes the name its session's saved
  // plan shows at that slot; with neither, it is left out rather than shown on
  // every card in the slot (FOR-352).
  const planName: Record<string, Record<string, string>> = {}
  for (const w of workouts ?? []) {
    weekById[w.id] = w.week_number
    const items = (w.workout_data as { plan?: { items?: unknown } } | null)?.plan?.items
    if (!Array.isArray(items)) continue
    for (const i of items as Array<{ slot?: unknown; name?: unknown }>) {
      if (typeof i?.slot === 'string' && typeof i.name === 'string' && i.name) (planName[w.id] ??= {})[i.slot] = i.name
    }
  }
  const ids = Object.keys(weekById)
  if (!ids.length) return {}

  const { data: logs } = await supabase
    .from('ares_session_logs')
    .select('generated_workout_id, slot, block_name, weight_lbs, reps')
    .eq('user_id', userId).eq('log_type', 'strength_set').eq('completed', true)
    .in('generated_workout_id', ids)

  // Best (heaviest) logged set per (slot, week, movement). The movement is the
  // name the set was LOGGED under, not the plan's latest name: a swap made
  // after logging must not hand the old lift's loads to the new one (Codex r2,
  // PR #89).
  const best: Record<string, SlotHistoryEntry & { slot: string }> = {}
  for (const l of logs ?? []) {
    if (!l.slot || l.weight_lbs == null) continue
    const week = weekById[l.generated_workout_id as string]
    if (!week) continue
    const name = typeof l.block_name === 'string' && l.block_name ? l.block_name : planName[l.generated_workout_id as string]?.[l.slot]
    if (!name) continue
    const key = JSON.stringify([l.slot, week, name])
    const w = Number(l.weight_lbs)
    if (!best[key] || w > best[key].weight) best[key] = { slot: l.slot, week, weight: w, reps: Number(l.reps ?? 0), name }
  }
  const out: LiftHistory = {}
  // Group by slot, most recent week first.
  for (const { slot, ...e } of Object.values(best)) (out[slot] ??= []).push(e)
  for (const slot of Object.keys(out)) out[slot].sort((a, b) => b.week - a.week)
  return out
}

// ── Timer (shared) ─────────────────────────────────────────────────────────────

function WorkoutTimer() {
  const [seconds, setSeconds] = useState(0)
  const [running, setRunning] = useState(false)
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setSeconds(s => s + 1), 1000)
    return () => clearInterval(t)
  }, [running])
  const fmt = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
  return (
    <div className="flex items-center gap-3 bg-background border border-border rounded-lg px-4 py-2">
      <Clock size={14} className="text-muted-foreground" />
      <span className="font-mono text-xl tabular-nums text-foreground">{fmt(seconds)}</span>
      <button onClick={() => setRunning(r => !r)} className="p-1 text-muted-foreground hover:text-foreground transition-colors">
        {running ? <Pause size={14} /> : <Play size={14} />}
      </button>
      <button onClick={() => { setSeconds(0); setRunning(false) }} className="p-1 text-muted-foreground hover:text-foreground transition-colors">
        <RotateCcw size={14} />
      </button>
    </div>
  )
}

// ── Rest timer — 2:00 countdown, restarts each time a set is logged ──────────

function restBeep() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ctx = new Ctx()
    const now = ctx.currentTime
    ;[0, 0.18].forEach(offset => {
      const o = ctx.createOscillator(); const g = ctx.createGain()
      o.type = 'sine'; o.frequency.value = 880
      g.gain.setValueAtTime(0.0001, now + offset)
      g.gain.exponentialRampToValueAtTime(0.25, now + offset + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.14)
      o.connect(g); g.connect(ctx.destination)
      o.start(now + offset); o.stop(now + offset + 0.16)
    })
    setTimeout(() => ctx.close(), 700)
  } catch { /* audio blocked — the visual countdown still works */ }
}

const REST_SECONDS = 120

function RestTimer({ trigger }: { trigger: number }) {
  const [remaining, setRemaining] = useState(0)
  const [active, setActive] = useState(false)
  const endRef = useRef(0)
  const beeped = useRef(false)

  // Each set-log bumps `trigger` → (re)start the countdown.
  useEffect(() => {
    if (trigger === 0) return
    endRef.current = Date.now() + REST_SECONDS * 1000
    beeped.current = false
    setRemaining(REST_SECONDS)
    setActive(true)
  }, [trigger])

  useEffect(() => {
    if (!active) return
    const t = setInterval(() => {
      const left = Math.max(0, Math.round((endRef.current - Date.now()) / 1000))
      setRemaining(left)
      if (left <= 0 && !beeped.current) {
        beeped.current = true
        restBeep()
        try { navigator.vibrate?.([120, 60, 120]) } catch { /* unsupported */ }
        setTimeout(() => setActive(false), 2600)
      }
    }, 250)
    return () => clearInterval(t)
  }, [active, trigger])

  if (!active) return null
  const done = remaining <= 0
  const mm = Math.floor(remaining / 60)
  const ss = remaining % 60
  const pct = Math.max(0, Math.min(100, (remaining / REST_SECONDS) * 100))

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[80] w-[calc(100%-2rem)] max-w-sm panel-mount">
      <div className={` border px-4 py-3 shadow-2xl ${done ? 'border-brand ' : 'border-brand/50 '}`}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 shrink-0">
            <Clock size={14} className={done ? 'text-brand' : 'text-brand'} />
            <span className="eyebrow-mono text-brand">{done ? 'REST DONE' : 'REST'}</span>
          </div>
          <span className="stat-num text-2xl tabular-nums text-foreground">{String(mm).padStart(2, '0')}:{String(ss).padStart(2, '0')}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button onClick={() => { endRef.current += 30_000; setRemaining(r => r + 30); beeped.current = false }}
              className="border border-border/70 text-[10px] font-semibold lowercase text-muted-foreground hover:text-foreground px-2 py-1.5 transition-colors">+0:30</button>
            <button onClick={() => setActive(false)}
              className="border border-brand/50 text-[10px] font-semibold lowercase text-brand hover:bg-brand/10 px-2 py-1.5 transition-colors">Skip</button>
          </div>
        </div>
        <div className="mt-2 h-1 bg-border/40 overflow-hidden">
          <div className="h-full bg-brand" style={{ width: `${pct}%`, transition: 'width 250ms linear' }} />
        </div>
      </div>
    </div>
  )
}

// ── Lift card — per-set logging with prescribed load ─────────────────────────

function LiftCard({ item, index, initialLogs, onLog, onSwap, history, onSetComplete, onRated, onSetCountChange, onRemove }: {
  item: LiftPrescription
  index: number
  initialLogs: SessionLogRow[]
  onLog: (sets: SetEntry[]) => void
  onSwap?: () => void
  history?: SlotHistoryEntry[]
  onSetComplete?: (entry: SetEntry) => void
  /** A logged set was given its lights (classic lifts only). */
  onRated?: (entry: SetEntry) => void
  onSetCountChange?: (newCount: number) => void
  onRemove?: () => void
}) {
  // THE SNATCH AND THE CLEAN & JERK ARE RATED IN LIGHTS, not RPE (FOR-337).
  const lit = usesLights(item.slot, item.name, item.maxKey)
  // EVERY ROW IS PREFILLED FROM ITS OWN PRESCRIBED SET (FOR-263). A wave of
  // 3/2/1 has a different load and a different rep count on every set, so
  // filling six rows from one `targetWeightLbs` would put the opening triple's
  // weight under the closing single. Slots with no setPlan are unaffected:
  // planned[i] is undefined and the single-number behaviour stands.
  const planned = (i: number) => item.setPlan?.[i]
  const [sets, setSets] = useState<SetEntry[]>(() =>
    Array.from({ length: item.sets }, (_, i) => {
      const row = initialLogs.find(r => r.set_number === i + 1)
      const plan = item.setPlan?.[i]
      const target = plan?.targetWeightLbs ?? item.targetWeightLbs
      return {
        setIndex: i,
        weight: row?.weight_lbs != null ? String(row.weight_lbs) : (target != null ? String(target) : ''),
        reps: row?.reps != null ? String(row.reps) : String(plan?.reps ?? item.reps),
        done: row?.completed === true,
        rpe: row?.rpe ?? null,
        lights: isLights(row?.lights) ? row.lights : null,
      }
    }),
  )
  const [expanded, setExpanded] = useState(true)
  // Warm-up ramp — session-local checks, not logged (they're warm-ups).
  const ramp = item.percent != null ? rampFor(item.targetWeightLbs) : []
  const [showRamp, setShowRamp] = useState(false)
  const [rampDone, setRampDone] = useState<boolean[]>(() => ramp.map(() => false))

  const update = (idx: number, field: keyof SetEntry, value: unknown) => {
    setSets(prev => {
      const next = prev.map((s, i) => {
        if (i === idx) return { ...s, [field]: value }
        // Editing weight or reps cascades forward to the sets you haven't logged
        // yet — set your working load once and the rest follow. Earlier sets and
        // already-logged sets are never touched.
        //
        // NOT ON A WAVE (FOR-263). When each set has its own prescribed load,
        // cascading an edit on set 1 would overwrite the five planned loads
        // below it with the opening triple's weight — the prescription erased
        // by correcting a typo in it.
        if (!item.setPlan && (field === 'weight' || field === 'reps') && i > idx && !s.done) {
          return { ...s, [field]: value }
        }
        return s
      })
      onLog(next)
      // Marking a set done kicks off the rest timer + PR check with the
      // just-completed entry.
      if (field === 'done' && value === true) onSetComplete?.(next[idx])
      if (field === 'lights' && next[idx].done && isLights(value)) onRated?.(next[idx])
      return next
    })
  }
  const doneCount = sets.filter(s => s.done).length
  const allDone = doneCount === item.sets
  const panelId = `PNL-${String(index + 1).padStart(2, '0')} // ${item.slot.replace(/_/g, '.').toUpperCase()}`

  // Prescription readout. Range work is prescribed as a WINDOW, not a number —
  // showing the floor alone ("3×8") hides the whole instruction, since the point
  // of double progression is to climb to the top of the range before adding load.
  const repsLabel = item.repRange ? `${item.repRange[0]}–${item.repRange[1]}` : String(item.reps)
  // Effort target. RIR is what range work is actually autoregulated by, and it
  // was set on every accessory but never rendered — so the athlete saw a rep
  // count with no indication of how hard to take the set.
  // Accessories read in reps in reserve (FOR-408); main lifts keep RPE.
  const rir = usesRir(item)
  const tgtRir = rir ? targetRirOf(item) : null
  const effortLabel =
    rir ? (tgtRir != null ? ` · ${tgtRir} RIR` : '')
    : item.targetRpe != null ? ` · TGT RPE ${item.targetRpe}`
    : item.rpe != null ? ` · RPE ${item.rpe}`
    : ''
  // `6×3` IS A LIE ABOUT A WAVE (FOR-263). The header is where he decides what
  // he is walking into, so a slot with a setPlan reads out the rep sequence it
  // actually prescribes. Everything else keeps the sets×reps it always had.
  // A plan may be SHORTER than the set count — a set he added by hand has no
  // prescribed load, and inventing one would be a number nobody chose. The
  // header says so rather than describing six sets when seven will be logged
  // (FOR-263, Codex r1).
  const extraSets = item.setPlan ? item.sets - item.setPlan.length : 0
  const setShape = item.setPlan
    ? item.setPlan.map(x => x.reps).join('/') + (extraSets > 0 ? ` +${extraSets}` : '')
    : `${item.sets}×${repsLabel}`

  return (
    <div className={` relative bg-card border transition-colors overflow-hidden ${allDone ? 'border-brand/50' : 'border-border'}`}>
      <div className="absolute top-0.5 right-0.5 z-10 flex items-center">
        {onRemove && (
          <button onClick={onRemove} title="Remove from today's session"
            className="p-2 text-muted-foreground/70 hover:text-brand transition-colors">
            <X size={12} />
          </button>
        )}
      </div>

      <button onClick={() => setExpanded(e => !e)} className="w-full text-left px-4 pt-6 pb-3">
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="font-display text-lg leading-tight lowercase text-foreground break-words text-balance">{item.name}</p>
            {/* Prescription readout — target weight is the hero */}
            {item.targetWeightLbs != null ? (
              <div className="flex items-baseline gap-2 mt-1.5 flex-wrap">
                {/* THE number you lift, as a volt SLAB.
                    Volt is a fill, never an ink (globals.css:612). As text on
                    chalk it measures 1.18:1, so `text-brand` resolves to the
                    darkened --brand-text and reads olive — and that is the most
                    volt any ink can be on a light ground. A solid fill is the
                    only way full-chroma volt reaches a light screen at all.
                    The wrapper's bg-brand flips the child's text-brand to
                    --brand-ink through the :621 remap. No new token; one rule
                    governs the pairing, here and in every volt button.
                    A highlighter, not a button. Every control on this screen is
                    a 999px pill, so a low-radius rectangle is the one shape that
                    cannot be read as one. No glow: a halo on a slab is noise,
                    and on chalk it was painting a 1.18:1 colour onto white. */}
                <span className="inline-block bg-brand rounded-[6px] px-2 py-0.5">
                  <span className="stat-num text-4xl text-brand">
                    {item.targetWeightLbs}
                  </span>
                </span>
                <span className="eyebrow-mono">
                  LB{item.percent != null ? ` @ ${item.percent}%` : ''} · {setShape}{effortLabel}
                </span>
                {item.appliedAdjustmentPct != null && (
                  <span className="eyebrow-mono border border-brand/50 px-1.5 py-0.5 text-brand">
                    AUTO {item.appliedAdjustmentPct > 0 ? '+' : ''}{item.appliedAdjustmentPct}%
                  </span>
                )}
                {plateString(item.targetWeightLbs) && (
                  <span className="eyebrow-mono basis-full">{plateString(item.targetWeightLbs)}</span>
                )}
                {/* The whole wave, before he opens the card. The hero number is
                    set ONE; without this the other five loads are invisible
                    until the sets are expanded (FOR-263). */}
                {item.setPlan && (
                  <>
                    {/* Loads on one line, percentages under them. NO faded ink:
                        fading a muted token to 60% measures 2.32:1 on chalk and
                        the contrast check is right to refuse it — secondary
                        information gets its own line, not a dimmer colour. */}
                    <span className="eyebrow-mono basis-full">
                      {item.setPlan.map(x => `${x.reps}×${x.targetWeightLbs ?? '—'}`).join('  ')}
                    </span>
                    <span className="eyebrow-mono basis-full">
                      {item.setPlan.map(x => `${x.percent}%`).join('  ')}
                    </span>
                  </>
                )}
              </div>
            ) : (
              <p className="eyebrow-mono mt-1.5">
                {setShape}{item.percent != null ? ` @ ${item.percent}%` : ''}{effortLabel}
              </p>
            )}
            {/* Prior weeks of this meso — what you actually lifted here before */}
            {history && history.length > 0 && (
              <p className="eyebrow-mono mt-1.5 flex items-center gap-1.5 flex-wrap">
                <History size={9} className="text-muted-foreground/70 shrink-0" />
                {history.slice(0, 3).map(h => (
                  <span key={h.week}>
                    W{String(h.week).padStart(2, '0')} <span className="text-foreground/70">{h.weight}×{h.reps}</span>
                  </span>
                ))}
              </p>
            )}
          </div>
          <div className="flex flex-col items-end gap-1.5 shrink-0 pb-0.5">
            {/* Ammo counter — spent rounds = completed sets */}
            <div className="flex gap-1">
              {sets.map((s, i) => (
                <span key={i} className={`ammo-cell ${s.done ? 'spent' : ''}`} />
              ))}
            </div>
            {expanded ? <ChevronUp size={13} className="text-muted-foreground" /> : <ChevronDown size={13} className="text-muted-foreground" />}
          </div>
        </div>
      </button>

      {/* watch + swap: labelled quiet pills under the name, thumb-sized, so
          they read as controls. Remove stays a small × in the corner, apart
          from them, so it is not hit by accident. Quiet, not volt: volt is one
          control per screen and these repeat on every card. */}
      <div className="px-4 pb-2 flex flex-wrap gap-2">
        <ExerciseVideoButton name={item.name} />
        {onSwap && (
          <button onClick={onSwap} title="Substitute exercise"
            className="pill-quiet inline-flex items-center gap-1.5 min-h-[44px] px-4 text-sm lowercase">
            <Repeat size={14} aria-hidden="true" /> swap
          </button>
        )}
      </div>
      {item.subbedFrom && (
        <p className="px-4 pb-1 eyebrow-mono">SUB // WAS {item.subbedFrom.toUpperCase()}</p>
      )}
      {item.note && (
        <p className="px-4 pb-2 text-xs text-muted-foreground italic">{item.note}</p>
      )}

      {expanded && (
        <div className="px-4 pb-4 space-y-1.5 border-t border-border/60 pt-3">
          {ramp.length > 0 && (
            <div className="pb-1">
              <button onClick={() => setShowRamp(v => !v)}
                className="eyebrow-mono hover:text-foreground transition-colors flex items-center gap-1">
                WARM-UP RAMP {showRamp ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
              </button>
              {showRamp && (
                <div className="mt-2 space-y-1">
                  {ramp.map((rs, i) => (
                    <button key={i}
                      onClick={() => setRampDone(prev => prev.map((d, j) => (j === i ? !d : d)))}
                      className={`w-full flex items-center gap-3 border px-3 py-1.5 text-left transition-colors ${
 rampDone[i] ? 'border-brand/40 bg-brand/5' : 'border-border/50 bg-background/40'
 }`}>
                      <span className={`stat-num text-[11px] w-5 shrink-0 ${rampDone[i] ? 'text-brand' : 'text-muted-foreground'}`}>
                        {String(i + 1).padStart(2, '0')}
                      </span>
                      <span className={`stat-num text-sm flex-1 ${rampDone[i] ? 'text-muted-foreground line-through' : 'text-foreground'}`}>
                        {rs.weight} × {rs.reps}
                      </span>
                      <span className="eyebrow-mono shrink-0">{plateString(rs.weight) ?? ''}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-4 gap-2 eyebrow-mono px-1">
            <span>SET</span><span>LOAD.LB</span><span>REPS</span><span></span>
          </div>
          {sets.map((s, idx) => (
            <div key={idx} className={` border transition-colors ${s.done ? 'border-brand/40 bg-brand/5' : 'border-border/60 bg-background'}`}>
              <div className="grid grid-cols-4 gap-2 items-center p-2">
                <span className="stat-num text-xs text-muted-foreground pl-1">{String(idx + 1).padStart(2, '0')}</span>
                <input type="number" value={s.weight} onChange={e => update(idx, 'weight', e.target.value)}
                  placeholder={planned(idx)?.targetWeightLbs != null ? String(planned(idx)?.targetWeightLbs) : 'lbs'}
                  className="stat-num w-full bg-transparent border-none outline-none text-base text-foreground placeholder:text-muted-foreground/40 text-center" />
                <input type="number" value={s.reps} onChange={e => update(idx, 'reps', e.target.value)} placeholder={String(planned(idx)?.reps ?? item.reps)}
                  className="stat-num w-full bg-transparent border-none outline-none text-base text-foreground placeholder:text-muted-foreground/40 text-center" />
                <button onClick={() => update(idx, 'done', !s.done)}
                  className={`text-[10px] font-semibold lowercase px-2 py-1.5 transition-colors ${s.done ? 'bg-brand text-brand-ink' : 'bg-muted text-muted-foreground hover:text-foreground'}`}>
                  {!s.done ? 'Log'
                    : lit ? (isLights(s.lights) ? LIGHTS_LABEL[s.lights] : 'Hit')
                    : s.rpe != null ? (rir ? `${rpeToRir(s.rpe)} RIR` : `RPE ${s.rpe}`) : 'Hit'}
                </button>
              </div>
              {/* Lights — the classic lifts, once the set is logged. Three blank
                  lights, a judges' panel (Andrew, 2026-11-02): tap light N and
                  lights 1..N go white, the rest red. "miss" is all three red.
                  Tap the chosen one again to clear. Blank only while unrated. */}
              {s.done && lit && (
                <div className="px-2 pb-2">
                  <div className="flex items-center gap-3">
                    <div className="flex gap-2" role="group" aria-label="Lights">
                      {[1, 2, 3].map(n => {
                        const rated = isLights(s.lights)
                        const white = rated && n <= (s.lights as number)
                        return (
                          <button
                            key={n}
                            type="button"
                            onClick={() => update(idx, 'lights', s.lights === n ? null : n)}
                            aria-pressed={s.lights === n}
                            aria-label={`${n} of 3 white lights`}
                            className={`w-8 h-8 rounded-full border-2 transition-colors ${
 !rated ? 'border-muted-foreground bg-muted'
 : white ? 'border-neutral-400 bg-[hsl(var(--sheen))]'
 : 'border-status-danger-fill bg-status-danger-fill'
 }`}
                          />
                        )
                      })}
                    </div>
                    <button
                      type="button"
                      onClick={() => update(idx, 'lights', s.lights === 0 ? null : 0)}
                      aria-pressed={s.lights === 0}
                      className={`text-[11px] lowercase px-3 py-1.5 border transition-colors ${
 s.lights === 0 ? 'bg-status-danger-fill/10 text-status-danger-ink border-status-danger-fill' : 'border-border/60 text-muted-foreground hover:text-foreground'
 }`}
                    >
                      miss
                    </button>
                  </div>
                  <p className="eyebrow-mono mt-1.5">
                    {isLights(s.lights) ? LIGHTS_HINT[s.lights].toUpperCase() : 'HOW DID IT GO? TAP THE LIGHTS'}
                  </p>
                </div>
              )}
              {/* RIR strip for accessories (FOR-408). Stored as RPE = 10 − RIR so
                  autoreg and progression read the same number they always did. */}
              {s.done && !lit && rir && (
                <div className="px-2 pb-2">
                  <div className="flex gap-1">
                    {Array.from({ length: RIR_MAX + 1 }, (_, k) => RIR_MAX - k).map(v => {
                      const cur = s.rpe != null ? Math.min(RIR_MAX, rpeToRir(s.rpe)) : null
                      return (
                        <button
                          key={v}
                          onClick={() => update(idx, 'rpe', cur === v ? null : rirToRpe(v))}
                          className={`stat-num flex-1 py-1 text-[11px] border transition-colors ${
 cur === v
 ? 'bg-brand text-brand-ink border-brand'
 : tgtRir === v
 ? 'border-brand/50 text-brand'
 : 'border-border/60 text-muted-foreground hover:text-foreground'
 }`}
                          title={rirHint(v)}
                        >
                          {v === RIR_MAX ? `${v}+` : v}
                        </button>
                      )
                    })}
                  </div>
                  <p className="eyebrow-mono mt-1">
                    {s.rpe != null
                      ? `${rpeToRir(s.rpe)} RIR — ${rirHint(rpeToRir(s.rpe))}`
                      : `REPS LEFT IN THE TANK? ${tgtRir != null ? `TARGET ${tgtRir}` : 'TAP TO RATE'}`}
                  </p>
                </div>
              )}
              {/* RPE strip — appears once the set is logged */}
              {s.done && !lit && !rir && (
                <div className="px-2 pb-2">
                  <div className="flex gap-1">
                    {Array.from({ length: 10 }, (_, r) => r + 1).map(r => (
                      <button
                        key={r}
                        onClick={() => update(idx, 'rpe', s.rpe === r ? null : r)}
                        className={`stat-num flex-1 py-1 text-[11px] border transition-colors ${
 s.rpe === r
 ? 'bg-brand text-brand-ink border-brand'
 : item.targetRpe === r
 ? 'border-brand/50 text-brand'
 : 'border-border/60 text-muted-foreground hover:text-foreground'
 }`}
                        title={RPE_HINTS[r]}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                  <p className="eyebrow-mono mt-1">
                    {s.rpe != null
                      ? `RPE ${s.rpe} — ${RPE_HINTS[s.rpe]}`
                      : `HOW HARD? ${item.targetRpe != null ? `TARGET ${item.targetRpe}` : 'TAP TO RATE'}`}
                  </p>
                </div>
              )}
            </div>
          ))}
          {onSetCountChange && (
            <div className="flex gap-2 pt-1.5">
              <button onClick={() => onSetCountChange(sets.length + 1)}
                className="flex items-center gap-1 text-[10px] font-semibold lowercase text-muted-foreground hover:text-brand transition-colors py-1">
                <Plus size={11} /> Add set
              </button>
              {sets.length > 1 && (
                <button onClick={() => onSetCountChange(sets.length - 1)}
                  className="flex items-center gap-1 text-[10px] font-semibold lowercase text-muted-foreground hover:text-brand transition-colors py-1 ml-3">
                  <Minus size={11} /> Remove set
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Plyo card — per-set logging (max-intent work deserves a real log) ──────────

interface PlyoSetEntry {
  setIndex: number
  reps: string
  done: boolean
}

/**
 * The prep sequence (FOR-244) — ONE card at the top of the day, not six.
 *
 * The plan carries six prep items so every drill has its own rep count and the
 * ballistic check can add the hops up. The DAY does not need six cards for a
 * warm-up, so they render as one block. The plan is the source of truth either
 * way; this only decides how it is drawn.
 *
 * It is a card, with the same weight as the work below it, because a warm-up
 * that reads as optional is not a warm-up. It is not logged per set: the
 * athlete logs the jumps it precedes, and the check is what proves the prep is
 * prescribed at all.
 */

function PrepCard({ items }: { items: PrepPrescription[] }) {
  const minutes = items.find(i => i.minutes != null)?.minutes
  return (
    <div className="relative bg-card border border-border overflow-hidden">
      <div className="px-3.5 pt-3 pb-2 flex items-baseline justify-between gap-3">
        <p className="eyebrow-mono">prep · before you jump</p>
        {minutes != null && <span className="eyebrow-mono-sm shrink-0">{minutes} min</span>}
      </div>
      <ul className="px-3.5 pb-3 space-y-1.5">
        {items.map(d => (
          <li key={d.slot} className="row-recessed px-3 py-2">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-sm font-medium">{d.name}</span>
              <span className="stat-num text-sm shrink-0">{d.sets} × {d.reps}</span>
            </div>
            {d.note && <p className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed">{d.note}</p>}
          </li>
        ))}
      </ul>
    </div>
  )
}

function PlyoCard({ item, index, initialLogs, onLog, onSwap, onSetComplete, onSetCountChange, onRemove }: {
  item: PlyoPrescription
  index: number
  initialLogs: SessionLogRow[]
  onLog: (sets: PlyoSetEntry[], notes: string) => void
  onSwap?: () => void
  onSetComplete?: () => void
  onSetCountChange?: (newCount: number) => void
  onRemove?: () => void
}) {
  const [sets, setSets] = useState<PlyoSetEntry[]>(() =>
    Array.from({ length: item.sets }, (_, i) => {
      const row = initialLogs.find(r => r.set_number === i + 1)
      return {
        setIndex: i,
        reps: row?.reps != null ? String(row.reps) : String(item.reps),
        done: row?.completed === true,
      }
    }),
  )
  const [notes, setNotes] = useState(initialLogs.find(r => r.notes)?.notes ?? '')

  const update = (idx: number, field: 'reps' | 'done', value: unknown) => {
    setSets(prev => {
      const next = prev.map((s, i) => {
        if (i === idx) return { ...s, [field]: value }
        if (field === 'reps' && i > idx && !s.done) return { ...s, reps: value as string }
        return s
      })
      onLog(next, notes)
      return next
    })
    if (field === 'done' && value === true) onSetComplete?.()
  }
  const allDone = sets.filter(s => s.done).length === item.sets

  return (
    <div className={` relative bg-card border transition-colors overflow-hidden ${allDone ? 'border-brand/50' : 'border-border'}`}>
      <div className="absolute top-0.5 right-0.5 z-10 flex items-center">
        {onRemove && (
          <button onClick={onRemove} title="Remove from today's session"
            className="p-2 text-muted-foreground/70 hover:text-brand transition-colors">
            <X size={12} />
          </button>
        )}
      </div>
      <div className="px-4 pt-6 pb-3 flex items-end justify-between gap-3">
        <div className="min-w-0 flex items-center gap-3">
          <Zap size={15} className="text-brand shrink-0" />
          <div className="min-w-0">
            <p className="font-display text-lg leading-tight lowercase text-foreground break-words text-balance">{item.name}</p>
            {/* The intensity label comes from the PRESCRIPTION, not from the card.
                It used to read MAX INTENT unconditionally, so a ramp week showed
                "MAX INTENT" in the header above a note asking for three-quarter
                effort — the loudest words on the card contradicting the whole
                point of the ramp (Codex r3). */}
            <p className="eyebrow-mono mt-0.5">{item.sets}×{item.reps} · {item.intent ?? 'MAX INTENT'}</p>
          </div>
        </div>
        <div className="flex gap-1 shrink-0 pb-0.5">
          {sets.map((s, i) => (
            <span key={i} className={`ammo-cell ${s.done ? 'spent' : ''}`} />
          ))}
        </div>
      </div>
      {/* watch + swap: labelled quiet pills under the name, thumb-sized, so
          they read as controls. Remove stays a small × in the corner, apart
          from them, so it is not hit by accident. Quiet, not volt: volt is one
          control per screen and these repeat on every card. */}
      <div className="px-4 pb-2 flex flex-wrap gap-2">
        <ExerciseVideoButton name={item.name} />
        {onSwap && (
          <button onClick={onSwap} title="Substitute exercise"
            className="pill-quiet inline-flex items-center gap-1.5 min-h-[44px] px-4 text-sm lowercase">
            <Repeat size={14} aria-hidden="true" /> swap
          </button>
        )}
      </div>
      {item.subbedFrom && (
        <p className="px-4 pb-1 eyebrow-mono">SUB // WAS {item.subbedFrom.toUpperCase()}</p>
      )}
      {item.note && (
        <p className="px-4 pb-2 text-xs text-muted-foreground italic">{item.note}</p>
      )}
      <div className="px-4 pb-4 space-y-1.5 border-t border-border/60 pt-3">
        <div className="grid grid-cols-3 gap-2 eyebrow-mono px-1">
          <span>SET</span><span>REPS</span><span></span>
        </div>
        {sets.map((s, idx) => (
          <div key={idx} className={` border transition-colors ${s.done ? 'border-brand/40 bg-brand/5' : 'border-border/60 bg-background'}`}>
            <div className="grid grid-cols-3 gap-2 items-center p-2">
              <span className="stat-num text-xs text-muted-foreground pl-1">{String(idx + 1).padStart(2, '0')}</span>
              <input type="number" value={s.reps} onChange={e => update(idx, 'reps', e.target.value)} placeholder={String(item.reps)}
                className="stat-num w-full bg-transparent border-none outline-none text-base text-foreground placeholder:text-muted-foreground/40 text-center" />
              <button onClick={() => update(idx, 'done', !s.done)}
                className={`text-[10px] font-semibold lowercase px-2 py-1.5 transition-colors ${s.done ? 'bg-brand text-brand-ink' : 'bg-muted text-muted-foreground hover:text-foreground'}`}>
                {s.done ? 'Hit' : 'Log'}
              </button>
            </div>
          </div>
        ))}
        {onSetCountChange && (
          <div className="flex gap-2 pt-1">
            <button onClick={() => onSetCountChange(sets.length + 1)}
              className="flex items-center gap-1 text-[10px] font-semibold lowercase text-muted-foreground hover:text-brand transition-colors py-1">
              <Plus size={11} /> Add set
            </button>
            {sets.length > 1 && (
              <button onClick={() => onSetCountChange(sets.length - 1)}
                className="flex items-center gap-1 text-[10px] font-semibold lowercase text-muted-foreground hover:text-brand transition-colors py-1 ml-3">
                <Minus size={11} /> Remove set
              </button>
            )}
          </div>
        )}
        <input type="text" value={notes} onChange={e => { setNotes(e.target.value); onLog(sets, e.target.value) }}
          placeholder="Notes (height, load, how it felt)..."
          className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:border-brand/50" />
      </div>
    </div>
  )
}

// ── Metcon card ────────────────────────────────────────────────────────────────

function MetconCard({ item, initialLog, onLog }: {
  item: MetconPrescription
  initialLog?: SessionLogRow
  onLog: (result: { timeMin: string; timeSec: string; rounds: string; notes: string }) => void
}) {
  const t = initialLog?.metcon_time_seconds ?? null
  const [timeMin, setTimeMin] = useState(t != null ? String(Math.floor(t / 60)) : '')
  const [timeSec, setTimeSec] = useState(t != null ? String(t % 60).padStart(2, '0') : '')
  const [rounds, setRounds] = useState(initialLog?.metcon_rounds != null ? String(initialLog.metcon_rounds) : '')
  const [notes, setNotes] = useState(initialLog?.notes ?? '')
  const [logged, setLogged] = useState(initialLog?.completed === true)
  return (
    <div className="relative bg-card border border-brand/40 overflow-hidden">
      <div className="hazard" />
      <div className="p-4 pt-3 border-b border-border flex items-center gap-2">
        <Flame size={15} className="text-brand shrink-0" />
        <div className="flex-1">
          <p className="eyebrow-mono">COMBAT.SIM // {item.format.replace(/_/g, '.').toUpperCase()}</p>
          <p className="font-display text-lg lowercase text-foreground mt-0.5">{item.name}</p>
        </div>
        <span className="stat-num text-2xl text-brand">{item.timeCapMinutes}&apos;</span>
      </div>
      <div className="p-4 bg-background/50 border-b border-border">
        <pre className="text-sm text-foreground/90 whitespace-pre-wrap leading-relaxed" style={{ fontFamily: 'var(--font-mono)' }}>{item.description}</pre>
      </div>
      <div className="p-4 space-y-3">
        <WorkoutTimer />
        <div className="flex items-center gap-2">
          <input type="number" value={timeMin} onChange={e => setTimeMin(e.target.value)} placeholder="min"
            className="w-20 bg-background border border-border rounded-lg px-3 py-2 text-sm text-center text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:border-brand/50" />
          <span className="text-muted-foreground">:</span>
          <input type="number" value={timeSec} onChange={e => setTimeSec(e.target.value)} placeholder="sec"
            className="w-20 bg-background border border-border rounded-lg px-3 py-2 text-sm text-center text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:border-brand/50" />
          <input type="number" value={rounds} onChange={e => setRounds(e.target.value)} placeholder="rounds"
            className="w-24 bg-background border border-border rounded-lg px-3 py-2 text-sm text-center text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:border-brand/50" />
        </div>
        <input type="text" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Notes..."
          className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:border-brand/50" />
        <button onClick={() => { onLog({ timeMin, timeSec, rounds, notes }); setLogged(true) }}
          className={`w-full py-3 rounded-lg text-sm font-medium lowercase transition-all ${logged ? 'bg-brand/20 text-brand border border-brand/30' : 'bg-brand text-brand-ink hover:bg-brand/90'}`}>
          {logged ? '✓ MetCon Logged' : 'Log MetCon Result'}
        </button>
      </div>
    </div>
  )
}

// ── Outside session card — checklist + done ───────────────────────────────────

function OutsideCard({ item, initialLog, onLog }: {
  item: OutsideSession
  initialLog?: SessionLogRow
  onLog: (notes: string) => void
}) {
  const [notes, setNotes] = useState(initialLog?.notes ?? '')
  const [logged, setLogged] = useState(initialLog?.completed === true)
  return (
    <div className={` relative bg-card border p-4 pt-7 space-y-4 ${logged ? 'border-brand/50' : 'border-border'}`}>
      <div className="flex items-center gap-3">
        <Wind size={15} className="text-steel shrink-0" />
        <p className="font-display text-lg lowercase text-foreground">{item.title}</p>
        {logged && <CheckCircle2 size={15} className="text-brand ml-auto" />}
      </div>
      <ul className="space-y-2">
        {item.parts.map((p, i) => (
          <li key={i} className="flex items-start gap-2.5 text-xs text-foreground/85">
            <span className="stat-num text-brand-text mt-px shrink-0">{String(i + 1).padStart(2, '0')}</span>{p}
          </li>
        ))}
      </ul>
      {item.note && <p className="text-xs text-muted-foreground italic border-l-2 border-brand/30 pl-3">{item.note}</p>}
      <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} placeholder="Debrief (times, distances, feel)..."
        className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:border-brand/50 resize-none" />
      <button onClick={() => { onLog(notes); setLogged(true) }}
        className="w-full py-2.5 bg-foreground text-background text-xs font-semibold lowercase hover:bg-foreground/90 transition-colors">
        {logged ? 'logged ✓' : 'log set'}
      </button>
    </div>
  )
}

// ── Swap modal — searchable exercise library ───────────────────────────────────

function SwapModal({ target, onPick, onRevert, onClose, busy = false }: {
  target: { slot: string; originalName: string; currentName: string }
  onPick: (name: string, repeatMeso: boolean) => void
  onRevert: () => void
  onClose: () => void
  /** A swap is saving: the sheet cannot be dismissed or picked from until it lands or fails (FOR-248, Codex r6). */
  busy?: boolean
}) {
  const [q, setQ] = useState('')
  const [cat, setCat] = useState<ExerciseCategory | null>(null)
  const [repeat, setRepeat] = useState(true)
  const query = q.trim().toLowerCase()
  const { items: results, total } = searchLibrary(query, cat, 40, EXERCISE_LIBRARY.filter(e => e.name !== target.currentName))
  const exactMatch = EXERCISE_LIBRARY.some(e => normalizeExerciseName(e.name) === normalizeExerciseName(query))
  const isSubbed = target.currentName !== target.originalName

  return (
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center" onClick={busy ? undefined : onClose}>
      <div className="absolute inset-0 bg-[hsl(var(--scrim))]/60" />
      <div onClick={e => e.stopPropagation()} aria-busy={busy}
        className="relative bg-card border border-border w-full sm:max-w-md max-h-[82vh] flex flex-col p-4 pt-8 sm:m-6">

        <div className="mb-3">
          <p className="eyebrow-mono mb-1">SUBSTITUTE EXERCISE</p>
          <p className="font-display text-base lowercase text-foreground">{target.currentName}</p>
          {isSubbed && <p className="eyebrow-mono mt-0.5">ORIGINAL // {target.originalName.toUpperCase()}</p>}
          {busy && <p className="eyebrow-mono mt-1" role="status">SAVING THE SWAP…</p>}
        </div>

        {/* Every control below is disabled while a swap saves — a second pick
            would build on a plan the first has not finished deciding. */}
        <fieldset disabled={busy} className="contents">

        <div className="flex items-center gap-2 bg-background border border-border rounded-lg px-3 py-2 mb-2">
          <Search size={13} className="text-muted-foreground shrink-0" />
          <input autoFocus type="text" value={q} onChange={e => setQ(e.target.value)} placeholder="Search the library..."
            className="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground/40 outline-none" />
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-2 mb-1 -mx-1 px-1">
          {(Object.keys(CATEGORY_LABELS) as ExerciseCategory[]).map(c => (
            <button key={c} onClick={() => setCat(cat === c ? null : c)}
              className={`shrink-0 text-[9px] font-mono lowercase px-2 py-1 border rounded-sm transition-colors ${
 cat === c ? 'border-brand text-brand bg-brand/10' : 'border-border text-muted-foreground hover:text-foreground'
 }`}>
              {CATEGORY_LABELS[c]}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto space-y-1 min-h-[240px]">
          {results.map(e => (
            <button key={e.name} onClick={() => onPick(e.name, repeat)}
              className="w-full text-left border border-border/60 bg-background hover:border-brand/50 px-3 py-2 transition-colors flex items-center justify-between gap-2">
              <span className="text-sm text-foreground">{e.name}</span>
              <span className="eyebrow-mono shrink-0">{CATEGORY_LABELS[e.cat]}</span>
            </button>
          ))}
          {query !== '' && !exactMatch && (
            <button onClick={() => onPick(q.trim(), repeat)}
              className="w-full text-left border border-dashed border-border px-3 py-2 hover:border-brand/50 transition-colors">
              <span className="text-sm text-muted-foreground">Use custom: </span>
              <span className="text-sm text-foreground">{q.trim()}</span>
            </button>
          )}
          {total > results.length && (
            <p className="eyebrow-mono text-center py-2">{total - results.length} MORE — TYPE TO NARROW</p>
          )}
          {results.length === 0 && query === '' && (
            <p className="eyebrow-mono text-center py-6">TYPE TO SEARCH OR PICK A CATEGORY</p>
          )}
        </div>

        {/* Scope — repeat the swap for the rest of this mesocycle, or just today */}
        <button onClick={() => setRepeat(r => !r)}
          className="mt-3 flex items-center gap-2.5 text-left group">
          <span className={`w-4 h-4 shrink-0 border flex items-center justify-center transition-colors ${repeat ? 'bg-brand border-brand' : 'border-border group-hover:border-brand/50'}`}>
            {repeat && <Check size={11} className="text-brand-ink" strokeWidth={3} />}
          </span>
          <span className="text-xs text-foreground/90">
            Repeat for the rest of this mesocycle
            <span className="block eyebrow-mono mt-0.5">{repeat ? 'APPLIES TO EVERY WEEK THROUGH THIS MESO' : 'THIS SESSION ONLY'}</span>
          </span>
        </button>

        <div className="pt-3 space-y-2">
          {isSubbed && (
            <button onClick={onRevert}
              className="w-full py-2.5 border border-brand/50 text-brand text-xs font-semibold lowercase hover:bg-brand/10 transition-colors">
              Revert to {target.originalName}
            </button>
          )}
          <button onClick={onClose}
            className="w-full py-2.5 bg-muted text-muted-foreground text-xs font-semibold lowercase hover:text-foreground transition-colors">
            Cancel
          </button>
        </div>
        </fieldset>
      </div>
    </div>
  )
}

// ── Add-exercise modal — searchable library, adds to today's session ──────────

function AddExerciseModal({ onPick, onClose }: {
  onPick: (name: string) => void
  onClose: () => void
}) {
  const [q, setQ] = useState('')
  const [cat, setCat] = useState<ExerciseCategory | null>(null)
  const query = q.trim().toLowerCase()
  const { items: results, total } = searchLibrary(query, cat, 40)
  const exactMatch = EXERCISE_LIBRARY.some(e => normalizeExerciseName(e.name) === normalizeExerciseName(query))

  return (
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="absolute inset-0 bg-[hsl(var(--scrim))]/60" />
      <div onClick={e => e.stopPropagation()}
        className="relative bg-card border border-border w-full sm:max-w-md max-h-[82vh] flex flex-col p-4 pt-8 sm:m-6">

        <div className="mb-3">
          <p className="eyebrow-mono mb-1">ADD TO TODAY&apos;S SESSION</p>
          <p className="eyebrow-mono">STARTS AT 3×10 — EDIT SETS &amp; REPS ON THE CARD</p>
        </div>

        <div className="flex items-center gap-2 bg-background border border-border rounded-lg px-3 py-2 mb-2">
          <Search size={13} className="text-muted-foreground shrink-0" />
          <input autoFocus type="text" value={q} onChange={e => setQ(e.target.value)} placeholder="Search the library..."
            className="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground/40 outline-none" />
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-2 mb-1 -mx-1 px-1">
          {(Object.keys(CATEGORY_LABELS) as ExerciseCategory[]).map(c => (
            <button key={c} onClick={() => setCat(cat === c ? null : c)}
              className={`shrink-0 text-[9px] font-mono lowercase px-2 py-1 border rounded-sm transition-colors ${
 cat === c ? 'border-brand text-brand bg-brand/10' : 'border-border text-muted-foreground hover:text-foreground'
 }`}>
              {CATEGORY_LABELS[c]}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto space-y-1 min-h-[240px]">
          {results.map(e => (
            <button key={e.name} onClick={() => onPick(e.name)}
              className="w-full text-left border border-border/60 bg-background hover:border-brand/50 px-3 py-2 transition-colors flex items-center justify-between gap-2">
              <span className="text-sm text-foreground">{e.name}</span>
              <span className="eyebrow-mono shrink-0">{CATEGORY_LABELS[e.cat]}</span>
            </button>
          ))}
          {query !== '' && !exactMatch && (
            <button onClick={() => onPick(q.trim())}
              className="w-full text-left border border-dashed border-border px-3 py-2 hover:border-brand/50 transition-colors">
              <span className="text-sm text-muted-foreground">Add custom: </span>
              <span className="text-sm text-foreground">{q.trim()}</span>
            </button>
          )}
          {total > results.length && (
            <p className="eyebrow-mono text-center py-2">{total - results.length} MORE — TYPE TO NARROW</p>
          )}
          {results.length === 0 && query === '' && (
            <p className="eyebrow-mono text-center py-6">TYPE TO SEARCH OR PICK A CATEGORY</p>
          )}
        </div>

        <div className="pt-3">
          <button onClick={onClose}
            className="w-full py-2.5 bg-muted text-muted-foreground text-xs font-semibold lowercase hover:text-foreground transition-colors">
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}


// ── Page ───────────────────────────────────────────────────────────────────────

export default function TrainingDayPage() {
  const params = useParams()
  const router = useRouter()
  const { user } = useUser()
  const [supabase] = useState(() => createClient())

  const slug = String(params.program ?? '')
  const dayNumber = parseInt(String(params.day), 10) || 1
  const program = getProgram(slug)

  const [plan, setPlan] = useState<DayPlan | null>(null)
  const [maxes, setMaxes] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [sessionComplete, setSessionComplete] = useState(false)
  const [timeCrunch, setTimeCrunch] = useState(false)
  // Set the moment any write that shapes this session begins on this page — a
  // log, a swap, a set-count or exercise edit, completion — so the time crunch
  // toggle is gone before anything can save under the plan it would replace.
  const [started, setStarted] = useState(false)
  const [sessionLogs, setSessionLogs] = useState<SessionLogRow[]>([])
  // THE MISS TREND (FOR-337). Lights logged on this screen, per slot and set,
  // and the classic-lift misses of the sessions before this one (most recent
  // first, only sessions that had classic lifts). The deload question reads
  // both; it asks, it never changes the program on its own.
  const [liveLights, setLiveLights] = useState<Record<string, Array<number | null>>>({})
  const [priorMisses, setPriorMisses] = useState<number[] | null>(null)
  const [deloadState, setDeloadState] = useState<{ weeks: number[]; dismissed: number[] } | null>(null)
  // Knee scores for the sprint-ladder gate (FOR-359); null until loaded.
  const [kneeScores, setKneeScores] = useState<KneeScores | null>(null)
  const [loadedRunStart, setLoadedRunStart] = useState<string | null>(null)
  // What the prescription was built from: knee scores, deloads, ramp restarts.
  // A tab left open while another screen changes them redraws on return,
  // until the first set is logged (Codex PR #121 r3).
  const prescribedFrom = useRef<string | null>(null)
  const loggedCount = useRef(0)
  const [liftHistory, setLiftHistory] = useState<LiftHistory>({})
  const [logWriteError, setLogWriteError] = useState<string | null>(null)
  const [restTrigger, setRestTrigger] = useState(0)
  const [overrides, setOverrides] = useState<SessionOverrides>({})
  const [showAddExercise, setShowAddExercise] = useState(false)
  // PR tracking: all-time completed sets per exercise name → records detection.
  const bestsRef = useRef<Record<string, Array<{ w: number; r: number }>>>({})
  const sessionPRsRef = useRef<Array<{ name: string; weight: number; reps: number }>>([])
  const [prToast, setPrToast] = useState<{ name: string; weight: number; reps: number } | null>(null)
  const prTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [sessionSummary, setSessionSummary] = useState<{
    tonnage: number; sets: number
    top: Array<{ name: string; weight: number; reps: number }>
    prs: Array<{ name: string; weight: number; reps: number }>
    weekDone: number
  } | null>(null)
  // Plan after subs but BEFORE session overrides — overrides re-apply on top.
  const basePlanRef = useRef<DayPlan | null>(null)
  // Raw workout_data jsonb so override patches don't clobber the stored plan.
  const workoutDataRef = useRef<Record<string, unknown>>({})

  const workoutIdRef = useRef<string | null>(null)
  // Every write of a session's workout_data — its record, its overrides — goes
  // through ONE queue, strictly in order (FOR-248, Codex r3). Each sends the
  // whole object, so two in flight at once could land out of order and put back
  // what the newer one removed.
  const [queueRow] = useState(() => serialWriter())
  // Counts this mount's loads, so an older load stands down for a newer one.
  // Per mount, not per tab: a tab-wide count let a load from a mount that had
  // already gone (back, then the day tapped again on a slow connection) take
  // the newest slot, and the mount on screen kept its spinner forever.
  const loadSeq = useRef(0)
  // False once this mount is gone: its loads must not write the session's row
  // or set state after another mount has taken over (Codex P1 on #59).
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // A swap is EXCLUSIVE (Codex r6). While one is saving, the sheet cannot be
  // dismissed or picked from, a second swap cannot start, and a session edit
  // waits for it before reading the row — so nothing builds on a plan the swap
  // is still deciding, and nothing captures a swap that then fails.
  const [swapping, setSwapping] = useState(false)
  const swapInFlight = useRef<Promise<void> | null>(null)
  const weekRef = useRef<number>(1)
  const logErrTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const subsRef = useRef<SubsMap>({})
  const [swapTarget, setSwapTarget] = useState<{ slot: string; originalName: string; currentName: string } | null>(null)

  // Keyed on the user's ID, not the user object: the auth context replaces the
  // object on every token refresh, and each replacement re-ran this whole load
  // on a live, interactive page (Codex r4).
  const userId = user?.id ?? null
  const loadDay = useCallback(async () => {
    if (!userId || !program) return
    // Set when a newer load of this session takes over, so this one leaves
    // the loader up for it rather than uncovering a screen it never drew.
    let superseded = false
    // Taken on entry, so the last call is the newest whatever order the async
    // prep finishes in. Checked after every await that precedes a write or a
    // draw: a stale load stops there without touching the row or the screen.
    const loadToken = ++loadSeq.current
    const halt = () => {
      if (alive.current && loadToken === loadSeq.current) return
      superseded = true
      throw STALE_LOAD
    }
    try {
      // ?week=N override lets the schedule open any week of the macro —
      // prescriptions are deterministic so every week is trainable.
      let weekOverride: number | null = null
      try {
        const q = new URLSearchParams(window.location.search).get('week')
        const n = q ? parseInt(q, 10) : NaN
        if (Number.isFinite(n) && n >= 1) weekOverride = n
      } catch { /* SSR-safe no-op */ }
      // The time crunch: the same day through the time-constrained mode
      // (timeConstrained.ts). The toggle puts an explicit ?short=1 or ?short=0
      // on the URL; without one, the mode is whatever this session's row
      // recorded, so reopening the day on another screen builds the same plan
      // rather than quietly swapping it. A trained session is drawn from its
      // record below either way.
      let shortParam: string | null = null
      try {
        shortParam = new URLSearchParams(window.location.search).get('short')
      } catch { /* SSR-safe no-op */ }

      const [progState, userMaxes, subRes] = await Promise.all([
        fetchProgramState(supabase, userId, slug),
        fetchMaxes(supabase, userId),
        supabase.from('user_exercise_subs')
          .select('slot, original_name, sub_name, created_week, created_day, repeat_meso')
          .eq('user_id', userId).eq('program_slug', slug),
      ])
      const weekNumber = weekOverride ?? progState.week
      weekRef.current = weekNumber
      const forceDeload = progState.deloadWeeks.includes(weekNumber)
      setMaxes(userMaxes)
      type SubRow = { slot: string; original_name: string; sub_name: string; created_week?: number | null; created_day?: number | null; repeat_meso?: boolean | null }
      let subRows = (subRes.data ?? null) as SubRow[] | null
      if (subRes.error) {
        // Scope columns not migrated yet — the scoped select fails wholesale,
        // which would silently drop EVERY swap. Fall back to the legacy shape
        // (swaps then apply as always-on until the migration runs).
        const legacy = await supabase.from('user_exercise_subs')
          .select('slot, original_name, sub_name')
          .eq('user_id', userId).eq('program_slug', slug)
        subRows = (legacy.data ?? null) as SubRow[] | null
      }
      const subs: SubsMap = {}
      for (const r of subRows ?? []) {
        if (!subInScope(r.created_week ?? null, r.created_day ?? null, r.repeat_meso ?? true, weekNumber, dayNumber, program.macroWeeks)) continue
        subs[`${r.slot}::${r.original_name}`] = r.sub_name
      }
      subsRef.current = subs
      // When this run of the program began. Everything below that asks 'how far
      // along am I' is scoped to it — a find-or-create that ignores it adopts the
      // previous attempt's row, and its completion sentinel with it.
      const runStart = await runStartedAt(supabase, userId, slug)
      let timeConstrained = shortParam === '1'
      if (shortParam !== '1' && shortParam !== '0') {
        const { data: modeRows } = await supabase
          .from('generated_workouts')
          .select('workout_data')
          .eq('user_id', userId).eq('program_slug', slug)
          .eq('week_number', weekNumber).eq('day_number', dayNumber)
          .gte('created_at', runStart)
          .order('created_at', { ascending: true }).limit(1)
        timeConstrained = (modeRows?.[0]?.workout_data as { timeConstrained?: unknown } | undefined)?.timeConstrained === true
      }
      setTimeCrunch(timeConstrained)
      const doneDays = await fetchDoneDays(supabase, userId, slug, weekNumber)
      if (doneDays.includes(dayNumber)) setSessionComplete(true)

      // Autoregulation: bounded % deltas from last week's actual weights + RPE.
      // Skipped when LAST week was a flagged deload — its light loads and easy
      // RPEs would read as "way under target" and wrongly drag this week down.
      const adjustments = progState.deloadWeeks.includes(weekNumber - 1)
        ? {}
        : await computeAdjustments(supabase, userId, program, weekNumber, dayNumber, runStart, userMaxes, subsRef.current)

      // ── Double progression for range-based accessory slots ─────────────
      // The percent engine handles the main lifts; accessories have no 1RM to
      // take a percentage of, so their next load comes from what was actually
      // logged. Build once bare to discover which slots are range-based (only
      // Dad Built has any today, so every other program skips the query), then
      // rebuild with the computed loads.
      //
      // Without this the engine still WORKS and every check still passes —
      // buildDay just never receives loadTargets, so every accessory renders
      // with no weight, forever. The whole feature is invisible from here.
      const probe = program.buildDay(weekNumber, dayNumber, userMaxes, adjustments, { forceDeload, timeConstrained, jumpRampFromWeek: rampOriginFor(weekNumber, progState.jumpRampRestarts), kneeScores: progState.kneeScores })
      const ranges: Record<string, [number, number]> = {}
      const steps: Record<string, number> = {}
      for (const it of probe.items) {
        if (it.kind === 'lift' && it.repRange) {
          ranges[it.slot] = it.repRange
          if (it.loadStepLbs != null) steps[it.slot] = it.loadStepLbs
        }
      }
      let progressionLoads: Record<string, number> = {}
      if (Object.keys(ranges).length) {
        // Slot ids are program-unique, so scoping by slot is enough — and it
        // avoids joining through generated_workouts on every session open.
        //
        // But not RUN-unique. doubleProgression takes the highest (week, day)
        // as "last time", so after a restart a previous attempt's week 5
        // outranked this run's week 2 and the card prescribed what was lifted
        // months ago — for five weeks, until this run's week numbers caught
        // up. Measured on a seeded switch-and-return: 85/70/85 shown where this
        // run's last session says 80. Same rule as every other "how far along
        // am I" read (src/lib/programs/run.ts). Newest first, so the cap can
        // only ever drop the oldest rows.
        const { data: histRows } = await supabase
          .from('ares_session_logs')
          .select('slot, block_name, weight_lbs, reps, completed, week_number, day_number, log_type')
          .eq('user_id', userId)
          .eq('log_type', 'strength_set')
          .eq('completed', true)
          .in('slot', Object.keys(ranges))
          .gte('created_at', runStart)
          .order('created_at', { ascending: false })
          .limit(2000)
        // Drop THIS session's own rows before computing targets. Reopening a
        // day after logging its sets would otherwise feed them straight back
        // in: doubleProgression reads the most recent session, that session
        // becomes this one, and the card's prescribed load moves while the
        // athlete is still standing in front of the bar — disagreeing with
        // the sets already logged on the same card. Progression is meant to
        // apply to the NEXT exposure, never the current one.
        type HistRow = { week_number?: number | string | null; day_number?: number | string | null }
        const priorRows = ((histRows ?? []) as HistRow[]).filter(
          r => !(Number(r.week_number) === weekNumber && Number(r.day_number) === dayNumber),
        )
        progressionLoads = toLoadTargets(
          doubleProgression(priorRows as Parameters<typeof doubleProgression>[0], { ranges, steps }),
        )
      }

      // Deterministic build — instant, no AI — then user substitutions on top.
      const built = applySubs(
        program.buildDay(weekNumber, dayNumber, userMaxes, adjustments, { forceDeload, timeConstrained, loadTargets: progressionLoads, jumpRampFromWeek: rampOriginFor(weekNumber, progState.jumpRampRestarts), kneeScores: progState.kneeScores }),
        subs,
      )
      // Nothing is shown — no plan, no overrides, no row state — until this
      // session is decided below. Publishing the build first put a trained
      // session's card on screen as TODAY's movement for the length of two
      // queries, and on a re-run that card was live: a set logged on it hid the
      // moment the recorded plan replaced it (Codex r4). `placed` says whether
      // a path below has decided it.
      let placed = false
      // `adjustments` rides along on the row: next week's autoreg needs to know
      // what this card actually SHOWED, not just what the table said, or it
      // re-counts its own advice as freelancing and ratchets the load up.
      const fresh = { plan: built, adjustments, timeConstrained, [RECORDED]: true }
      // What the cards are drawn from — `built` unless this session has been
      // trained (FOR-248). Its logs are read with the row, not after it: the
      // rule needs them to decide.
      let drawn = built
      let logs: SessionLogRow[] = []
      // Adopt a row that already exists: its session overrides, its logs, and —
      // once it has been trained — the plan it was trained under. One path for
      // every way a row is found, so none of them draws a session differently.
      const adopt = async (id: string, wd: Record<string, unknown>) => {
        workoutDataRef.current = wd
        const read = await fetchSessionLogs(supabase, id)
        halt()
        // Not knowing is not "untrained". Nothing is drawn, recorded or
        // written until this session's logs can be read (Codex r1).
        if (read.error) throw new Error(`Could not read this session's logs (${read.error.message ?? read.error.code ?? 'unknown error'}) — nothing was changed. Try again.`)
        logs = read.logs
        const trained = isTrained(logs)
        drawn = sessionPlan(built, wd.plan, logs, isRecorded(wd)).plan
        // THE RECORD. An untrained session's stored plan is written to what its
        // cards will show, marked as the record — here, while the page is still
        // loading, so no card exists yet to log against and nothing can race it.
        // The first set logged is then trained under exactly this plan. Never
        // written around a log: doing that raced the per-keystroke set saves and
        // lost what was typed (Codex r2, r3). If it cannot be written, the
        // session does not open — a row that cannot be written is a row whose
        // logs would not save either, and training against a record that
        // disagrees with the screen is the defect itself.
        if (!trained && (!samePlan(wd.plan, built) || !isRecorded(wd))) {
          workoutDataRef.current = { ...wd, plan: built, timeConstrained, [RECORDED]: true }
          const payload = workoutDataRef.current
          halt()
          const synced = await queueRow(async () => supabase.from('generated_workouts').update({ workout_data: payload }).eq('id', id))
          halt()
          if (synced.error) throw new Error(`Could not save this session's plan (${synced.error.message ?? synced.error.code ?? 'unknown error'}) — nothing was trained against it. Try again.`)
        }
        basePlanRef.current = drawn
        const ovr = (wd.overrides ?? {}) as SessionOverrides
        setOverrides(ovr)
        setPlan(applyOverrides(drawn, ovr))
        placed = true
      }

      // Find-or-create the generated_workouts row for log linkage. Two loads
      // of this page in the same moment both found nothing and both inserted:
      // Andrew's week 6 and 7 Mondays each have two rows 1-25 ms apart, his
      // sets split across them, and autoreg reads only the first, so a 385
      // single on the second was never seen. The lookup is shared while one
      // is in flight, so the second load waits for the first one's row.
      const sessionKey = `${userId}|${slug}|${weekNumber}|${dayNumber}|${runStart}`
      const { value: found, shared } = await findOrCreateSession(
        sessionKey,
        async () => {
          const { data: rows } = await supabase
            .from('generated_workouts')
            .select('id, workout_data')
            .eq('user_id', userId).eq('program_slug', slug)
            .eq('week_number', weekNumber).eq('day_number', dayNumber)
            .gte('created_at', runStart)
            .order('created_at', { ascending: true }).limit(1)
          if (rows?.[0]?.id) return { rows, saved: null, insertError: null, wd: null }
          const { data: saved, error: insertError } = await supabase
            .from('generated_workouts')
            .insert({
              user_id: userId,
              program_slug: slug,
              week_number: weekNumber,
              day_number: dayNumber,
              workout_data: fresh,
              exercises: [],
            })
            .select('id').single()
          return { rows: null, saved, insertError, wd: fresh }
        },
      )
      const { saved, insertError } = found
      // A row another load just created is an existing row to this one: it
      // was built from THAT load's options (time crunch, say), so it is
      // adopted like any other, never shown as this load's own build.
      // A newer load of this session started while this one waited: it will
      // adopt the row and draw the screen. This one stops here, before it can
      // write a plan or show one over the newer load's.
      halt()
      const rows = found.rows ?? (shared && saved
        ? [{ id: saved.id, workout_data: structuredClone(found.wd) }]
        : null)

      let workoutId: string | null = rows?.[0]?.id ?? null
      if (workoutId) {
        // Session overrides (added/removed sets + exercises) live on the row.
        const wd = (rows?.[0]?.workout_data ?? {}) as Record<string, unknown>
        // Rows written before adjustments were stored get backfilled once, so
        // next week's autoreg has a truthful reference instead of the raw table.
        if (wd.adjustments == null) {
          wd.adjustments = adjustments
          await supabase.from('generated_workouts')
            .update({ workout_data: wd }).eq('id', workoutId)
          halt()
        }
        // A TRAINED session is drawn from what it was trained under, not from
        // whatever buildDay returns today — a program change must not rewrite
        // what a past session prescribed, nor strand the sets logged against
        // it. An untrained one is built fresh and keeps taking corrections
        // (FOR-248, src/lib/programs/sessionPlan.ts).
        await adopt(workoutId, wd)
      }
      if (!workoutId) {
        if (saved) workoutId = saved.id
        else if ((insertError as { code?: string } | null)?.code === '23505') {
          // Another device or tab created this session's row first. The
          // database refuses a second row per session per run
          // (20261026_one_session_row_per_run.sql) exactly so that this path
          // runs: adopt THIS RUN's row — the earliest, the one every other
          // reader (autoreg, done-days) already picks. Ordering by id, as this
          // used to, picked a random row once more than one existed.
          const { data: again } = await supabase
            .from('generated_workouts').select('id, workout_data')
            .eq('user_id', userId).eq('program_slug', slug)
            .eq('week_number', weekNumber).eq('day_number', dayNumber)
            .gte('created_at', runStart)
            .order('created_at', { ascending: true }).limit(1)
          halt()
          workoutId = again?.[0]?.id ?? null
          if (workoutId) await adopt(workoutId, (again?.[0]?.workout_data ?? {}) as Record<string, unknown>)
        } else if (insertError) {
          throw new Error(`Could not persist workout: ${insertError.message}`)
        }
      }
      // No existing row adopted: a new one (born recorded, with the plan it
      // shows), or none at all — drawn from the build either way.
      if (!placed) {
        workoutDataRef.current = fresh
        basePlanRef.current = built
        setOverrides({})
        setPlan(built)
      }
      workoutIdRef.current = workoutId
      setSessionLogs(logs)
      {
        const seed: Record<string, Array<number | null>> = {}
        for (const l of logs) {
          if (!l.slot || !l.set_number || l.completed !== true || !isLights(l.lights)) continue
          ;(seed[l.slot] ??= [])[l.set_number - 1] = l.lights
        }
        setLiveLights(seed)
      }
      setDeloadState({ weeks: progState.deloadWeeks, dismissed: progState.deloadDismissed })
      setKneeScores(progState.kneeScores)
      setLoadedRunStart(progState.startedAt)
      prescribedFrom.current = prescriptionInputs(progState)
      setPriorMisses(await fetchPriorMisses(supabase, userId, slug, runStart, workoutId, weekNumber, dayNumber))
      halt()
      const history = await fetchLiftHistory(supabase, userId, slug, weekNumber, program.macroWeeks)
      halt()
      setLiftHistory(history)

      // All-time bests for today's lifts — powers live PR detection.
      const liftNames = [...new Set(drawn.items.filter(i => i.kind === 'lift').map(i => i.name))]
      if (liftNames.length) {
        const { data: prRows } = await supabase
          .from('ares_session_logs')
          .select('block_name, weight_lbs, reps')
          .eq('user_id', userId).eq('log_type', 'strength_set').eq('completed', true)
          .in('block_name', liftNames)
          .not('weight_lbs', 'is', null).gt('weight_lbs', 0)
          // A missed snatch is not a best (FOR-337).
          .or('lights.is.null,lights.gt.0')
          .limit(4000)
        halt()
        const bests: Record<string, Array<{ w: number; r: number }>> = {}
        for (const r of (prRows ?? []) as Array<{ block_name: string; weight_lbs: number; reps: number | null }>) {
          (bests[r.block_name] ??= []).push({ w: Number(r.weight_lbs), r: r.reps ?? 1 })
        }
        bestsRef.current = bests
      }
      sessionPRsRef.current = []
    } catch (e) {
      if (e === STALE_LOAD) return
      // An overtaken load's real failure is not the screen's: its successor owns
      // the error and the spinner (Codex r2 on #59).
      if (!alive.current || loadToken !== loadSeq.current) { superseded = true; return }
      setError(e instanceof Error ? e.message : 'Unknown error')
      console.error(e)
    } finally {
      if (!superseded) setLoading(false)
    }
  }, [userId, program, slug, dayNumber, supabase, queueRow])

  useEffect(() => { loadDay() }, [loadDay])

  useEffect(() => { loggedCount.current = sessionLogs.length }, [sessionLogs])

  // Back on this tab: if the knee scores, deloads or ramp restarts changed
  // elsewhere and nothing is logged here yet, rebuild the day from them. Once a
  // set is logged the session is what was trained, and stays.
  useEffect(() => {
    if (!userId) return
    const onVisible = async () => {
      if (document.visibilityState !== 'visible' || loggedCount.current > 0 || prescribedFrom.current == null) return
      try {
        const now = prescriptionInputs(await fetchProgramState(supabase, userId, slug))
        if (now !== prescribedFrom.current && loggedCount.current === 0) loadDay()
      } catch { /* the next load reports it */ }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [userId, supabase, slug, loadDay])

  // ── Log writers (Zeus engine pattern) ────────────────────────────────────────

  type SbRes = { error?: { code?: string; message?: string } | null }
  const report = (tag: string, res: SbRes | null | undefined) => {
    if (res?.error) {
      console.error(`[train-log] ${tag} FAILED:`, res.error)
      setLogWriteError(`Save failed on ${tag}: ${res.error.message ?? res.error.code ?? 'unknown'}`)
    } else {
      if (logErrTimer.current) clearTimeout(logErrTimer.current)
      logErrTimer.current = setTimeout(() => setLogWriteError(null), 6000)
    }
  }

  // Every set-log write goes through here, for the conflict key above.
  const upsertLogs = async (rows: Record<string, unknown> | Record<string, unknown>[]): Promise<SbRes> => {
    const list = (Array.isArray(rows) ? rows : [rows]).map((r) => ({ slot: null, ...r }))
    const tried = logConflictKey
    let res = await supabase.from('ares_session_logs').upsert(list, { onConflict: tried })
    // 42P10: the database has no index for this key. Either way round, since a
    // tab open across the index swap has to move back from the legacy key to
    // the new one; switch to the other key and retry once.
    if ((res.error as { code?: string } | null)?.code === '42P10') {
      const other = tried === LEGACY_CONFLICT ? UPSERT_CONFLICT : LEGACY_CONFLICT
      logConflictKey = other
      res = await supabase.from('ares_session_logs').upsert(list, { onConflict: other })
    }
    return res
  }

  const baseRow = () => ({
    user_id: user!.id,
    generated_workout_id: workoutIdRef.current,
    week_number: weekRef.current,
    day_number: dayNumber,
  })

  // ── The row, written one change at a time (FOR-248) ───────────────────────
  // A change updates workoutDataRef FIRST, then queues a write of the row as it
  // now stands, for the session it was made in. Strictly in order, so the last
  // write queued carries every change before it — and a write queued for one
  // session can never land on the next one's row after a navigation.
  const sendRow = (): Promise<SbRes | null> => {
    const id = workoutIdRef.current
    if (!id) return Promise.resolve(null)
    const payload = workoutDataRef.current
    return queueRow(async () => supabase.from('generated_workouts').update({ workout_data: payload }).eq('id', id))
  }
  // The record, rewritten for a plan about to be shown — a swap. Put on the row
  // copy first so an edit queued after it carries it; taken back if it did not
  // land (the plan and its mark only, and only if nothing replaced them since),
  // so no later row write can carry a swap the screen never made.
  const writePlan = async (next: DayPlan): Promise<SbRes | null> => {
    const before = workoutDataRef.current
    workoutDataRef.current = { ...before, plan: next, [RECORDED]: true }
    const res = await sendRow()
    if (res?.error && workoutDataRef.current.plan === next) workoutDataRef.current = { ...workoutDataRef.current, plan: before.plan, [RECORDED]: before[RECORDED] }
    return res
  }

  const logLiftSets = async (item: LiftPrescription, sets: SetEntry[]) => {
    if (!user || !workoutIdRef.current) return
    if (usesLights(item.slot, item.name, item.maxKey)) {
      setLiveLights(prev => ({ ...prev, [item.slot]: sets.map(s => (s.done && isLights(s.lights) ? s.lights : null)) }))
    }
    setStarted(true)
    const now = new Date().toISOString()
    const rows = sets.map(s => ({
      ...baseRow(),
      log_type: 'strength_set' as const,
      block_name: item.name,
      slot: item.slot,
      set_number: s.setIndex + 1,
      weight_lbs: s.weight === '' ? null : parseFloat(s.weight) || null,
      reps: s.reps === '' ? null : parseInt(s.reps) || null,
      rpe: s.rpe,
      // An accessory rated in RIR keeps the RIR it was entered as, for history.
      rir_actual: usesRir(item) && s.rpe != null ? rpeToRir(s.rpe) : null,
      lights: usesLights(item.slot, item.name, item.maxKey) && isLights(s.lights) ? s.lights : null,
      completed: s.done,
      completed_at: s.done ? now : null,
    }))
    report(item.name, await upsertLogs(rows))
  }

  // PR check on set completion: beats your best weight at >= that rep count.
  // Silent for an exercise's first-ever exposure (everything would be a "PR").
  const checkPR = (item: LiftPrescription, s: SetEntry) => {
    const w = parseFloat(s.weight)
    const r = parseInt(s.reps)
    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(r) || r <= 0) return
    const hist = bestsRef.current[item.name]
    if (!hist || hist.length === 0) {
      bestsRef.current[item.name] = [{ w, r }]
      return
    }
    const best = hist.reduce((m, x) => (x.r >= r && x.w > m ? x.w : m), 0)
    hist.push({ w, r })
    if (best > 0 && w > best) {
      sessionPRsRef.current.push({ name: item.name, weight: w, reps: r })
      setPrToast({ name: item.name, weight: w, reps: r })
      if (prTimer.current) clearTimeout(prTimer.current)
      prTimer.current = setTimeout(() => setPrToast(null), 4200)
      try { navigator.vibrate?.([60, 40, 120]) } catch { /* unsupported */ }
    }
  }

  const logPlyoSets = async (item: PlyoPrescription, sets: PlyoSetEntry[], notes: string) => {
    if (!user || !workoutIdRef.current) return
    setStarted(true)
    const now = new Date().toISOString()
    const rows = sets.map(s => ({
      ...baseRow(),
      log_type: 'skill_work' as const,
      block_name: item.name,
      slot: item.slot,
      set_number: s.setIndex + 1,
      reps: s.reps === '' ? null : parseInt(s.reps) || null,
      completed: s.done,
      completed_at: s.done ? now : null,
      notes: s.setIndex === 0 ? notes || null : null, // card-level notes ride on set 1
    }))
    report(item.name, await upsertLogs(rows))
  }

  const logSimple = async (blockName: string, logType: string, notes: string, extra?: Record<string, unknown>) => {
    if (!user || !workoutIdRef.current) return
    setStarted(true)
    report(blockName, await upsertLogs({
      ...baseRow(),
      log_type: logType,
      block_name: blockName,
      set_number: null,
      notes: notes || null,
      completed: true,
      completed_at: new Date().toISOString(),
      ...extra,
    }))
  }

  const completeSession = async () => {
    if (!user || !workoutIdRef.current || !program) return
    setStarted(true)
    // A rest day cannot be finished. It prescribes nothing, so a sentinel
    // written here is a session that never happened — which is exactly how
    // Dad Strong's week used to advance, on its rendered-but-empty Wednesday
    // and Friday. The gate lives HERE rather than on the button because no
    // rest day is listed anywhere any more, but /train/<slug>/<a rest day> is still
    // a URL anyone can type.
    if (plan && !isCompletable(plan)) return
    // The completion record IS the session being done — the week advances off
    // it. Its write was unchecked: a failure still showed the cleared screen
    // while nothing was recorded, and the day came back undone next visit.
    const sentinel = await upsertLogs({
      ...baseRow(),
      log_type: 'session_complete',
      block_name: '__session_complete__',
      set_number: null,
      completed: true,
      completed_at: new Date().toISOString(),
    })
    if (sentinel.error) {
      report('finishing the session', sentinel)
      return
    }
    await advanceWeekIfDone(supabase, user.id, slug, program)
    // Streak shim so dashboard streak sees this session.
    await supabase.from('workout_logs').upsert({
      user_id: user.id,
      generated_workout_id: workoutIdRef.current,
      exercise_name: `${program.name} · Week ${weekRef.current} · Day ${dayNumber}`,
      set_number: 0, weight_lbs: 0, reps: 0, completed: true,
      notes: JSON.stringify({ program: slug, week: weekRef.current, day: dayNumber }),
      created_at: new Date().toISOString(),
    }, { onConflict: 'user_id,generated_workout_id,exercise_name,set_number' })

    // Session debrief — computed fresh from the DB so it matches what saved.
    try {
      const { data: rows } = await supabase
        .from('ares_session_logs')
        .select('block_name, weight_lbs, reps')
        .eq('generated_workout_id', workoutIdRef.current)
        .eq('log_type', 'strength_set').eq('completed', true)
      let tonnage = 0; let setCount = 0
      const topBy: Record<string, { name: string; weight: number; reps: number }> = {}
      for (const r of (rows ?? []) as Array<{ block_name: string; weight_lbs: number | null; reps: number | null }>) {
        const w = Number(r.weight_lbs ?? 0); const reps = Number(r.reps ?? 0)
        if (w > 0 && reps > 0) {
          tonnage += w * reps; setCount++
          if (!topBy[r.block_name] || w > topBy[r.block_name].weight) {
            topBy[r.block_name] = { name: r.block_name, weight: w, reps }
          }
        }
      }
      // Scheduled days only — the CLEARED screen must not count a session the
      // program no longer asks for. See src/lib/programs/schedule.ts.
      const doneNow = scheduledDoneDays(
        await fetchDoneDays(supabase, user.id, slug, weekRef.current), program, weekRef.current)
      setSessionSummary({
        tonnage, sets: setCount,
        top: Object.values(topBy).sort((a, b) => b.weight - a.weight).slice(0, 3),
        prs: [...sessionPRsRef.current],
        weekDone: doneNow.length,
      })
    } catch { /* debrief is decoration — never block the CLEARED screen */ }

    setSessionComplete(true)
  }

  // Swap an exercise (subName) or revert to the original (null). Persists to
  // user_exercise_subs and patches the in-memory plan without a reload.
  const applySwap = async (subName: string | null, repeatMeso = true) => {
    if (!user || !swapTarget || swapInFlight.current) return
    setStarted(true)
    const run = swapNow(user.id, swapTarget, subName, repeatMeso)
    swapInFlight.current = run
    setSwapping(true)
    try { await run } finally { swapInFlight.current = null; setSwapping(false) }
  }
  const swapNow = async (uid: string, target: { slot: string; originalName: string }, subName: string | null, repeatMeso: boolean) => {
    const { slot, originalName } = target
    const patchItems = (p: DayPlan): DayPlan => ({
      ...p,
      items: p.items.map(i => {
        if ((i.kind !== 'lift' && i.kind !== 'plyo') || i.slot !== slot) return i
        if ((i.subbedFrom ?? i.name) !== originalName) return i
        return subName == null || subName === originalName
          ? { ...i, name: originalName, subbedFrom: undefined }
          : { ...i, name: subName, subbedFrom: originalName }
      }),
    })
    // 1. THE RECORD FIRST (FOR-248, Codex r4, r5). The card changes only once
    //    this session's record says it has — so the record is never behind what
    //    the athlete saw, and a reopen never has to guess from logs or from
    //    today's substitutions whether a record is stale. If it cannot be
    //    written, nothing changes, not the substitution and not the card, and
    //    the sheet stays open to try again.
    if (basePlanRef.current && workoutIdRef.current) {
      const recorded = await writePlan(patchItems(basePlanRef.current))
      report('session record', recorded)
      if (recorded?.error) return
    }
    // 2. The substitution.
    if (subName == null || subName === originalName) {
      const res = await supabase.from('user_exercise_subs').delete()
        .eq('user_id', uid).eq('program_slug', slug)
        .eq('slot', slot).eq('original_name', originalName)
      report('swap', res)
      delete subsRef.current[`${slot}::${originalName}`]
    } else {
      const scoped = {
        user_id: uid, program_slug: slug, slot,
        original_name: originalName, sub_name: subName,
        created_week: weekRef.current, created_day: dayNumber, repeat_meso: repeatMeso,
        updated_at: new Date().toISOString(),
      }
      let res = await supabase.from('user_exercise_subs')
        .upsert(scoped, { onConflict: 'user_id,program_slug,slot,original_name' })
      if (res?.error && (res.error.code === 'PGRST204' || res.error.code === '42703')) {
        // Scope columns not migrated yet — persist as a legacy always-apply
        // swap rather than losing the write entirely.
        const { created_week: _w, created_day: _d, repeat_meso: _m, ...legacy } = scoped
        void _w; void _d; void _m
        res = await supabase.from('user_exercise_subs')
          .upsert(legacy, { onConflict: 'user_id,program_slug,slot,original_name' })
      }
      report('swap', res)
      subsRef.current[`${slot}::${originalName}`] = subName
    }
    // 3. The screen — last, once the record already says so.
    if (basePlanRef.current) basePlanRef.current = patchItems(basePlanRef.current)
    setPlan(p => p && patchItems(p))
    setSwapTarget(null)
  }

  // ── Session overrides: add/remove sets + exercises (this week+day only) ─────
  const updateOverrides = async (next: SessionOverrides) => {
    setStarted(true)
    // An edit made while a swap is saving waits for it, so the row it sends is
    // built on the swap's outcome — kept or taken back — and never carries a
    // swap that then fails (Codex r6).
    if (swapInFlight.current) await swapInFlight.current
    setOverrides(next)
    if (basePlanRef.current) setPlan(applyOverrides(basePlanRef.current, next))
    if (!workoutIdRef.current) return
    workoutDataRef.current = { ...workoutDataRef.current, overrides: next }
    report('session edit', await sendRow())
  }

  const changeSetCount = async (item: LiftPrescription | PlyoPrescription, newCount: number) => {
    setStarted(true)
    const n = Math.max(1, newCount)
    // Shrinking: purge log rows beyond the new count so they don't resurface.
    if (workoutIdRef.current) {
      const current = overrides.setCounts?.[item.slot] ?? item.sets
      if (n < current) {
        // This card's rows only — by slot, so removing a back-off set cannot
        // delete the same-named top single's rows. Rows from before slots were
        // recorded (slot null) still belong to the card with this name.
        for (const bySlot of [true, false]) {
          const q = supabase.from('ares_session_logs').delete()
            .eq('user_id', user!.id).eq('generated_workout_id', workoutIdRef.current)
            .eq('block_name', item.name).gt('set_number', n)
          await (bySlot ? q.eq('slot', item.slot) : q.is('slot', null))
        }
        setSessionLogs(logs => logs.filter(l => !(ownsLog(item, l) && (l.set_number ?? 0) > n)))
      }
    }
    await updateOverrides({ ...overrides, setCounts: { ...overrides.setCounts, [item.slot]: n } })
  }

  const removeExercise = (item: { slot: string }) => {
    if (item.slot.startsWith('custom_')) {
      void updateOverrides({
        ...overrides,
        addedExercises: (overrides.addedExercises ?? []).filter(a => a.slot !== item.slot),
      })
    } else {
      void updateOverrides({ ...overrides, removedSlots: [...(overrides.removedSlots ?? []), item.slot] })
    }
  }

  const addExercise = (name: string) => {
    const slot = `custom_${(overrides.addedExercises?.length ?? 0) + 1}_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 24)}`
    void updateOverrides({
      ...overrides,
      addedExercises: [...(overrides.addedExercises ?? []), { slot, name, sets: 3, reps: 10 }],
    })
    setShowAddExercise(false)
  }

  const saveMaxes = async (vals: Record<string, number>) => {
    if (!user) return
    const rows = Object.entries(vals).map(([lift_key, value_lbs]) => ({
      user_id: user.id, lift_key, value_lbs, updated_at: new Date().toISOString(),
    }))
    const res = await supabase.from('user_maxes').upsert(rows, { onConflict: 'user_id,lift_key' })
    report('maxes', res)
    if (!res?.error) setMaxes(m => ({ ...m, ...vals }))
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  if (!program) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4 p-6 text-center">
        <AlertTriangle className="w-10 h-10 text-status-danger-ink" />
        <p className="text-foreground font-medium">Unknown program &ldquo;{slug}&rdquo;</p>
        <button onClick={() => router.push('/build')} className="pill-volt px-6 py-2.5 text-sm">Choose Program</button>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <ForgeLoader size={64} label="Loading" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4 p-6 text-center">
        <AlertTriangle className="w-10 h-10 text-status-danger-ink" />
        <p className="text-foreground font-medium">{error}</p>
        <button onClick={() => { setError(null); setLoading(true); loadDay() }} className="pill-volt px-6 py-2.5 text-sm">Try Again</button>
      </div>
    )
  }

  if (!plan) return null

  // The next SCHEDULED day, not dayNumber + 1. On Dad Strong that walked
  // Monday's athlete into Tuesday, which is a rest day — and before the
  // completion gate, one he could have finished. null on the last session of
  // the week, which is what hides the button.
  const nextScheduledDay =
    scheduledDayNumbers(program, weekRef.current).find(d => d > dayNumber) ?? null

  if (sessionComplete) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-8 p-6 text-center">
        {/* The beat: a number you earned, then the quiet confirmation. */}
        <div className="flex flex-col items-center gap-3">
          <p className="stat-num text-[72px]">done.</p>
          <span className="chip-live text-sm px-4 py-2">session complete</span>
        </div>

        {sessionSummary && (sessionSummary.sets > 0 || sessionSummary.prs.length > 0) && (
          <div className="relative bg-card border border-border p-5 pt-8 w-full max-w-sm text-left space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="stat-num text-3xl text-brand">
                  {sessionSummary.tonnage.toLocaleString()}
                </p>
                <p className="eyebrow-mono">LB TONNAGE</p>
              </div>
              <div>
                <p className="stat-num text-3xl text-foreground">{sessionSummary.sets}</p>
                <p className="eyebrow-mono">WORKING SETS</p>
              </div>
            </div>
            {sessionSummary.prs.length > 0 && (
              <div className="border-t border-border/60 pt-3">
                <p className="eyebrow-mono text-brand mb-1.5">RECORDS SET</p>
                {sessionSummary.prs.map((p, i) => (
                  <p key={i} className="text-sm text-foreground">
                    {p.name} — <span className="stat-num text-brand">{p.weight}×{p.reps}</span>
                  </p>
                ))}
              </div>
            )}
            {sessionSummary.top.length > 0 && (
              <div className="border-t border-border/60 pt-3">
                <p className="eyebrow-mono mb-1.5">TOP SETS</p>
                {sessionSummary.top.map((t, i) => (
                  <p key={i} className="text-sm text-muted-foreground">
                    {t.name} <span className="stat-num text-foreground">{t.weight}×{t.reps}</span>
                  </p>
                ))}
              </div>
            )}
            <div className="border-t border-border/60 pt-3">
              <div className="led-bar">
                {Array.from({ length: sessionsThisWeek(program, weekRef.current) }).map((_, i) => (
                  <span key={i} className={`led-cell ${i < sessionSummary.weekDone ? 'lit' : ''}`} />
                ))}
              </div>
              <p className="eyebrow-mono mt-1.5">WEEK {sessionSummary.weekDone}/{sessionsThisWeek(program, weekRef.current)} SESSIONS</p>
            </div>
          </div>
        )}

        <div>
          <p className="eyebrow-mono mb-2">wk {weekRef.current} · day {dayNumber} · logged</p>
          <p className="text-sm text-muted-foreground">{program.name}</p>
        </div>
        {/* Week LED bar */}
        <div className="w-full max-w-xs">
          <div className="led-bar">
            {/* `<=`, not `<`. This walked a 0-based index before it walked day
                numbers, and `i < dayNumber` lit dayNumber cells — the current
                day included. Carrying the comparison over unchanged onto
                1-based days silently dropped one, so finishing day 1 showed no
                progress at all. */}
            {scheduledDayNumbers(program, weekRef.current).map(d => (
              <span key={d} className={`led-cell ${d <= dayNumber ? 'lit' : ''}`} />
            ))}
          </div>
          <p className="eyebrow-mono mt-2">week progress</p>
        </div>
        <div className="flex flex-col gap-3 w-full max-w-xs">
          {nextScheduledDay != null && (
            <button onClick={() => { setSessionComplete(false); setLoading(true); router.push(`/train/${slug}/${nextScheduledDay}`) }}
              className="pill-volt w-full py-3.5 text-sm lowercase transition-opacity">
              next session →
            </button>
          )}
          {/* Completed sessions stay reviewable — logs, swaps, and edits all
              still work; re-completing an already-counted day is harmless. */}
          <button onClick={() => setSessionComplete(false)}
            className="pill-quiet w-full py-2.5 text-sm lowercase hover:text-foreground transition-colors">
            review / edit session
          </button>
          <button onClick={() => router.push('/dashboard')}
            className="w-full py-2.5 text-sm lowercase text-muted-foreground hover:text-foreground transition-colors">
            back home
          </button>
        </div>
      </div>
    )
  }

  const isTestWeek = plan.dayType === 'test'
  const missingMaxes = program.requiredMaxes.filter(d => !maxes[d.key])
  // Session progress for the header LED bar: logged blocks / total items.
  const loggedBlocks = new Set(sessionLogs.filter(l => l.completed && l.log_type !== 'session_complete').map(l => l.block_name)).size
  // Cells in the day header's progress strip: what can actually be LOGGED.
  // The prep is prescribed and not logged, so counting it left every finished
  // session permanently one short (Codex r2).
  const progressCells = plan.items.filter(i => i.kind !== 'prep').length

  return (
    <div className="min-h-screen bg-background text-foreground pb-24">
      <header className={` sticky top-0 z-10 border-b px-4 py-3 ${isTestWeek ? 'border-brand/60 ' : 'border-border'}`}>
        <div className="flex items-center gap-3">
          <button onClick={() => router.push(`/train/${slug}`)} title="Back to week" className="p-2 border border-border/70 text-muted-foreground hover:text-foreground transition-colors">
            <ArrowLeft size={15} />
          </button>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="eyebrow-mono">wk {String(weekRef.current).padStart(2, '0')} · day {dayNumber}</span>
              {isTestWeek && <span className="pill-volt px-2 py-0.5 text-[10px] lowercase">test week</span>}
            </div>
            <h1 className="font-display text-xl lowercase truncate mt-0.5">{plan.dayName.toLowerCase()}</h1>
          </div>
          <div className="flex flex-col items-end gap-1.5 shrink-0">
            <div className="flex items-center gap-2">
              <span className="status-dot" />
              <span className="eyebrow-mono">{program.name.split(' ')[0].toUpperCase()}</span>
            </div>
            <div className="led-bar led-bar-fit">
              {Array.from({ length: Math.max(progressCells, 1) }).map((_, i) => (
                <span key={i} className={`led-cell ${i < loggedBlocks ? 'lit' : ''}`} />
              ))}
            </div>
          </div>
        </div>
        {isTestWeek && <div className="hazard mt-2 -mx-4" />}
      </header>

      {logWriteError && (
        <div className="sticky top-[60px] z-10 bg-status-danger-fill/10 border-b border-status-danger-fill/40 px-4 py-2 flex items-start gap-2">
          <AlertTriangle size={14} className="text-status-danger-ink shrink-0 mt-0.5" />
          <p className="text-xs text-status-danger-ink flex-1">{logWriteError}</p>
          <button onClick={() => setLogWriteError(null)} className="text-[10px] lowercase text-status-danger-ink hover:text-status-danger-ink px-2">Dismiss</button>
        </div>
      )}

      <main className="max-w-lg mx-auto px-4 pt-5 space-y-4">
        <p className="text-xs text-muted-foreground italic border-l-2 border-border pl-3">{plan.sessionIntent}</p>

        {/* Time crunch: offered on a gym day until anything is logged. After
            that the session is drawn from what it was trained under, so a
            toggle would change nothing — and a toggle racing a set save could
            record a plan without the exercise that set belongs to. Not offered
            on a session already edited by hand either: its overrides are
            reapplied after the reduction, so the day would not be short. */}
        {plan.dayType === 'gym' && !sessionComplete && !started && !swapTarget && !isTrained(sessionLogs)
          && !hasOverrides(overrides) && (
          <button
            onClick={() => {
              const url = new URL(window.location.href)
              url.searchParams.set('short', timeCrunch ? '0' : '1')
              window.history.replaceState(null, '', url)
              // The loader replaces the cards (and this button) until the
              // rebuild lands, so nothing can be logged or toggled mid-flight.
              setLoading(true)
              loadDay()
            }}
            className="pill-quiet w-full px-4 py-2.5 text-sm lowercase"
          >
            {timeCrunch
              ? 'back to the full session'
              : `time crunch · main lifts only, up to ${TIME_CONSTRAINED_MAX_SETS} sets each`}
          </button>
        )}

        {(() => {
          // The miss-trend deload question (FOR-337). Next week is the one it
          // would change; a week already a deload, already answered, or the
          // macro's own deload or test week is never asked about.
          if (!userId || !program || !deloadState || priorMisses == null) return null
          const target = weekRef.current + 1
          const inMacro = ((target - 1) % program.macroWeeks) + 1
          if (inMacro >= program.macroWeeks - 1) return null
          if (deloadState.weeks.includes(target) || deloadState.dismissed.includes(target)) return null
          const rated = Object.values(liveLights).flat().filter(isLights)
          const sessions = rated.length ? [rated.filter(l => l === 0).length, ...priorMisses] : priorMisses
          if (!shouldAskDeload(sessions)) return null
          return (
            <DeloadAsk supabase={supabase} slug={slug} startedAt={loadedRunStart} week={target}
              onAnswered={(key, weeks) => setDeloadState(d => d && (key === 'deload_weeks' ? { ...d, weeks } : { ...d, dismissed: weeks }))} />
          )
        })()}

        {(() => {
          // The knee score that gates Thursday's sprint ladder (FOR-359): asked
          // on Thursday and the next morning, only in a week whose Thursday ran
          // the ladder (a deload or test week runs an easy spin instead).
          if (!userId || !program?.kneeGate || !kneeScores || !loadedRunStart || !deloadState) return null
          if (dayNumber !== 4 && dayNumber !== 5) return null
          const week = weekRef.current
          // forceDeload as the real Thursday was built: a flagged deload week
          // runs an easy spin, so it collects no score (Codex PR #121 r1, P2).
          const thursday = program.buildDay(week, 4, {}, undefined, { forceDeload: deloadState.weeks.includes(week) })
          if (!thursday.items.some(i => i.slot !== 'cond_engine')) return null
          const when = dayNumber === 4 ? 'thu' : 'fri'
          return (
            // Keyed on the saved score: when a returning tab re-reads a score
            // changed elsewhere, the card shows that one (Codex PR #121 r4).
            <KneeScore key={`${week}-${when}-${kneeScores[week]?.[when] ?? 'none'}`}
              supabase={supabase} slug={slug} startedAt={loadedRunStart} week={week} when={when}
              initial={kneeScores[week]?.[when] ?? null}
              onSaved={(n) => setKneeScores(k => ({ ...(k ?? {}), [week]: { ...(k?.[week] ?? {}), [when]: n } }))} />
          )
        })()}

        {missingMaxes.length > 0 && plan.dayType === 'gym' && (
          <div className="bg-status-danger-fill/5 border border-status-danger-fill/30 rounded-lg px-4 py-3">
            <p className="text-xs text-status-danger-ink">
              Missing maxes: {missingMaxes.map(d => d.label).join(', ')} — prescribed weights can&apos;t be computed. Enter them below.
            </p>
          </div>
        )}

        {(() => {
          const logsFor = (it: { name: string; slot: string }) => sessionLogs.filter(l => ownsLog(it, l))
          const firstLog = (name: string) => sessionLogs.find(l => l.block_name === name)
          type Item = DayPlan['items'][number]
          const swapFor = (item: LiftPrescription | PlyoPrescription) =>
            item.slot.startsWith('custom_') ? undefined : () =>
              setSwapTarget({ slot: item.slot, originalName: item.subbedFrom ?? item.name, currentName: item.name })
          const renderCard = (item: Item, i: number) => (
            <>
              {item.kind === 'lift' && (
                <LiftCard item={item} index={i} initialLogs={logsFor(item)} onLog={sets => logLiftSets(item, sets)} onSwap={swapFor(item)} history={liftHistory[item.slot]?.filter(h => h.name === item.name)}
                  onSetComplete={entry => {
                    setRestTrigger(t => t + 1)
                    // A classic lift waits for its lights: a miss is not a PR.
                    if (!usesLights(item.slot, item.name, item.maxKey)) checkPR(item, entry)
                  }}
                  onRated={entry => { if ((entry.lights ?? 0) > 0) checkPR(item, entry) }}
                  onSetCountChange={n => void changeSetCount(item, n)} onRemove={() => removeExercise(item)} />
              )}
              {item.kind === 'plyo' && (
                <PlyoCard item={item} index={i} initialLogs={logsFor(item)} onLog={(sets, n) => logPlyoSets(item, sets, n)} onSwap={swapFor(item)} onSetComplete={() => setRestTrigger(t => t + 1)}
                  onSetCountChange={n => void changeSetCount(item, n)} onRemove={() => removeExercise(item)} />
              )}
              {item.kind === 'metcon' && (
                <MetconCard item={item} initialLog={firstLog(item.name)} onLog={r => {
                  const secs = r.timeMin || r.timeSec ? (parseInt(r.timeMin || '0') * 60) + parseInt(r.timeSec || '0') : null
                  logSimple(item.name, 'metcon', r.notes, {
                    metcon_format: item.format,
                    metcon_time_seconds: secs,
                    metcon_rounds: r.rounds ? parseInt(r.rounds) : null,
                  })
                }} />
              )}
              {item.kind === 'outside' && (
                <OutsideCard item={item} initialLog={firstLog(item.title)} onLog={n => logSimple(item.title, 'monostructural', n)} />
              )}
            </>
          )
          // Consecutive items sharing a superset id render as one linked unit.
          const groups: Array<{ superset?: string; entries: Array<{ item: Item; i: number }> }> = []
          plan.items.forEach((item, i) => {
            // Prep groups on its own kind, not on a superset id: the six drills are
            // a sequence, not a circuit, and the linked-superset rail says
            // "alternate sets", which is the wrong instruction for a warm-up.
            const ss = item.kind === 'prep' ? 'prep' : item.kind === 'lift' || item.kind === 'plyo' ? item.superset : undefined
            const last = groups[groups.length - 1]
            if (ss && last?.superset === ss) last.entries.push({ item, i })
            else groups.push({ superset: ss, entries: [{ item, i }] })
          })
          return groups.map(g =>
            g.entries[0].item.kind === 'prep' ? (
              <div key={`prep-${g.entries[0].i}`} className="panel-mount" style={{ animationDelay: `${g.entries[0].i * 45}ms` }}>
                <div className="readout-rule mb-2" />
                <PrepCard items={g.entries.map(e => e.item as PrepPrescription)} />
              </div>
            ) : g.entries.length > 1 ? (
              <div key={`ss-${g.superset}-${g.entries[0].i}`} className="panel-mount" style={{ animationDelay: `${g.entries[0].i * 45}ms` }}>
                <div className="readout-rule mb-2" />
                <div className="relative pl-3">
                  {/* Link rail — one circuit, alternate between these cards */}
                  <span className="absolute left-0 top-1 bottom-1 w-[2px] bg-brand/60" aria-hidden="true" />
                  <span className="absolute left-0 top-1 w-2 h-[2px] bg-brand/60" aria-hidden="true" />
                  <span className="absolute left-0 bottom-1 w-2 h-[2px] bg-brand/60" aria-hidden="true" />
                  <div className="eyebrow-mono text-brand mb-2 flex items-center gap-1.5">
                    <Link2 size={11} /> LINKED // SUPERSET · ALTERNATE SETS
                  </div>
                  <div className="space-y-2">
                    {g.entries.map(({ item, i }) => (
                      <div key={`${item.slot}-${'name' in item ? item.name : ''}-${'sets' in item ? item.sets : 0}-${i}`}>{renderCard(item, i)}</div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div key={`${g.entries[0].item.slot}-${'name' in g.entries[0].item ? g.entries[0].item.name : ''}-${'sets' in g.entries[0].item ? g.entries[0].item.sets : 0}-${g.entries[0].i}`} className="panel-mount" style={{ animationDelay: `${g.entries[0].i * 45}ms` }}>
                <div className="readout-rule mb-2" />
                {renderCard(g.entries[0].item, g.entries[0].i)}
              </div>
            ),
          )
        })()}

        {/* Session edit rail — add exercises / restore hidden ones */}
        {plan.dayType !== 'rest' && (
          <div className="flex items-center gap-3">
            <button onClick={() => setShowAddExercise(true)}
              className="flex-1 py-2.5 border border-border text-muted-foreground text-[10px] font-semibold lowercase hover:text-brand hover:border-brand/50 transition-colors flex items-center justify-center gap-1.5">
              <Plus size={12} /> Add Exercise
            </button>
            {(overrides.removedSlots?.length ?? 0) > 0 && (
              <button onClick={() => void updateOverrides({ ...overrides, removedSlots: [] })}
                className="py-2.5 px-3 border border-border text-muted-foreground text-[10px] font-semibold lowercase hover:text-foreground transition-colors">
                Restore hidden ({overrides.removedSlots!.length})
              </button>
            )}
          </div>
        )}

        {(isTestWeek || missingMaxes.length > 0) && (
          <MaxesCard maxDefs={program.requiredMaxes} current={maxes} onSave={saveMaxes} />
        )}

        <button onClick={() => void completeSession()}
          className="pill-volt w-full py-4 text-sm lowercase transition-opacity flex items-center justify-center gap-2.5">
          <Trophy size={16} />
          finish session
        </button>
      </main>

      {swapTarget && (
        <SwapModal
          target={swapTarget}
          onPick={(name, repeatMeso) => void applySwap(name, repeatMeso)}
          onRevert={() => void applySwap(null)}
          onClose={() => { if (!swapping) setSwapTarget(null) }}
          busy={swapping}
        />
      )}

      {showAddExercise && (
        <AddExerciseModal onPick={addExercise} onClose={() => setShowAddExercise(false)} />
      )}

      {/* PR moment — fires when a logged set beats an all-time best */}
      {prToast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-[85] panel-mount pointer-events-none">
          <div className="tile-lg px-5 py-3 text-center">
            <span className="chip-live">new record</span>
            <p className="stat-num text-2xl mt-1.5">{prToast.weight}<span className="text-[11px] font-medium tracking-normal text-muted-foreground ml-1">lb × {prToast.reps}</span></p>
            <p className="eyebrow-mono mt-0.5">{prToast.name.toLowerCase()}</p>
          </div>
        </div>
      )}

      <RestTimer trigger={restTrigger} />
    </div>
  )
}
