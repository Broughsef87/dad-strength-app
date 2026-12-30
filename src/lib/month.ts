// The month page (FOR-529): one row per thing, one column per day, a mark
// where it was done. Pure functions, so scripts/checks/month-grid.mjs can run
// them. Nothing here is stored: every mark is read from the record the Today
// list already writes, so there is no second copy to drift.
import { localDay } from '../utils/day'
import { isRecordRow, protocolCompleteDays, type MorningState } from './adherence'
import { readEntry } from './evening'
import { readRecovery, RECOVERY_SINCE } from './recovery'
import { FIXED_MORNING, type MorningPlan } from './morning'
import { SLOTS, type Slot } from './practice/types'
import { restDays, trainingHabitsOn } from './rest'

/** A calendar month. `m` is 1 to 12. */
export interface Month { y: number; m: number }

/**
 * done: an X. audible: an X in an open box (a workout he called himself).
 * part: a single stroke (some of the morning blocks).
 * rest: he marked it as a rest day, so training was not asked of it.
 * open: a day that has come and has no mark. off: the day is ahead, or the
 * habit was not in the stack yet, so nothing was asked of it.
 */
export type Mark = 'done' | 'audible' | 'part' | 'rest' | 'open' | 'off'

export interface MonthRow { key: string; label: string; slot: Slot; marks: Mark[]; done: number; of: number; /** When a habit went into the stack. */ added?: string }

export interface StackSpan { practiceId: string; title: string; slot: Slot; addedAt: string; removedAt: string | null }

/** daily_checkins, as read for the month. */
export interface DayRow { date: string; spirit_state: MorningState | null; mind_state: Record<string, unknown> | null }

export const monthOf = (d: Date): Month => ({ y: d.getFullYear(), m: d.getMonth() + 1 })
export const sameMonth = (a: Month, b: Month): boolean => a.y === b.y && a.m === b.m
export const addMonths = (mo: Month, n: number): Month => monthOf(new Date(mo.y, mo.m - 1 + n, 1))

/** Every day of the month as a local-day key. */
export function monthDays(mo: Month): string[] {
  const n = new Date(mo.y, mo.m, 0).getDate()
  return Array.from({ length: n }, (_, i) => localDay(new Date(mo.y, mo.m - 1, i + 1)))
}

/** The month's local bounds as instants, for reads keyed on a timestamp. */
export const monthBounds = (mo: Month): { from: string; to: string } => ({
  from: new Date(mo.y, mo.m - 1, 1).toISOString(),
  to: new Date(mo.y, mo.m, 1).toISOString(),
})

export interface MonthInput {
  month: Month
  stack: StackSpan[]
  /** practice_checkins, kind habit_done. */
  ticks: { ref_id: string | null; created_at: string }[]
  /** Each finished session, and whether it was an audible. */
  sessions: { created_at: string; audible: boolean }[]
  days: DayRow[]
  hasProgram: boolean
  now: Date
}

export function monthRows({ month, stack, ticks, sessions, days, hasProgram, now }: MonthInput): MonthRow[] {
  const keys = monthDays(month)
  const today = localDay(now)

  // Today counts against a row only once it is marked: the day is not over.
  const row = (key: string, label: string, slot: Slot, mark: (day: string) => Mark): MonthRow => {
    const marks = keys.map(k => (k > today ? 'off' : mark(k)))
    const isDone = (x: Mark) => x === 'done' || x === 'audible'
    const done = marks.filter(isDone).length
    const of = marks.filter((x, i) => x !== 'off' && x !== 'rest' && (keys[i] !== today || isDone(x))).length
    return { key, label, slot, marks, done, of }
  }

  const morningDone = new Set(protocolCompleteDays(days.map(d => ({ morning: d.spirit_state?.morning, row: d.date }))))
  const morningPart = new Set(days.filter(d => {
    const s = { morning: d.spirit_state?.morning, row: d.date }
    return isRecordRow(s) && Array.isArray(s.morning?.completed) && s.morning.completed.some(Boolean)
  }).map(d => d.date))
  const evening = new Set(days.filter(d => readEntry(d.mind_state?.evening, d.date)).map(d => d.date))
  const recovered = new Set(days.filter(d => readRecovery(d.mind_state).length > 0).map(d => d.date))
  const dayOf = (s: { created_at: string }) => localDay(new Date(s.created_at))
  const trained = new Set(sessions.filter(s => !s.audible).map(dayOf))
  const called = new Set(sessions.filter(s => s.audible).map(dayOf))

  const tickDays = new Map<string, Set<string>>()
  for (const t of ticks) {
    if (!t.ref_id) continue
    tickDays.set(t.ref_id, (tickDays.get(t.ref_id) ?? new Set()).add(localDay(new Date(t.created_at))))
  }

  // The training habit is the one he had that day, so replacing it leaves past days as they were.
  const boxes = new Map(keys.map(k => [k, trainingHabitsOn(stack, k)]))
  const resting = restDays(days, [...trained, ...called, ...keys.filter(k => [...boxes.get(k)!].some(id => tickDays.get(id)?.has(k)))])

  // One row per habit, however many times it went in and out of the stack.
  const habits = new Map<string, StackSpan[]>()
  for (const s of stack) habits.set(s.practiceId, [...(habits.get(s.practiceId) ?? []), s])
  const habitRows: MonthRow[] = []
  for (const [id, spans] of habits) {
    const live = spans.find(s => !s.removedAt)
    const ticked = tickDays.get(id) ?? new Set<string>()
    const spanDays = spans.map(s => [localDay(new Date(s.addedAt)), s.removedAt ? localDay(new Date(s.removedAt)) : null] as const)
    // The day it came out is not held against it.
    const asked = (day: string) => spanDays.some(([a, b]) => day >= a && (b === null || day < b))
    const shown = live ?? spans[spans.length - 1]
    const r = row(`habit:${id}`, shown.title, shown.slot, day => (ticked.has(day) ? 'done' : asked(day) ? (boxes.get(day)!.has(id) && resting.has(day) ? 'rest' : 'open') : 'off'))
    // A habit he is not running shows only in a month where he did it.
    if (r.done > 0 || (live && r.marks.some(x => x !== 'off'))) habitRows.push({ ...r, added: shown.addedAt })
  }

  const out: MonthRow[] = []
  for (const slot of SLOTS) {
    if (slot === 'morning') out.push(row('morning', 'morning blocks', slot, day => (morningDone.has(day) ? 'done' : morningPart.has(day) ? 'part' : 'open')))
    if (slot === 'training' && (hasProgram || sessions.length > 0)) out.push(row('training', 'training', slot, day => (trained.has(day) ? 'done' : called.has(day) ? 'audible' : resting.has(day) ? 'rest' : 'open')))
    out.push(...habitRows.filter(r => r.slot === slot))
    // Before RECOVERY_SINCE no day was recorded, so those days are blank, not missed.
    if (slot === 'training' && (hasProgram || recovered.size > 0)) {
      const r = row('recovery', 'recovery', slot, day => (recovered.has(day) ? 'done' : day < RECOVERY_SINCE ? 'off' : 'open'))
      if (r.marks.some(x => x !== 'off')) out.push(r)
    }
    if (slot === 'evening') out.push(row('evening', 'evening review', slot, day => (evening.has(day) ? 'done' : 'open')))
  }
  return out
}

// ── His own order (FOR-544) ───────────────────────────────────────────────────
// Kept in month_order as row keys, top to bottom. It is only the order of these
// lines: the time of day a habit sits under on Today is its slot.

/** The rows in his order. One he has not placed yet goes at the bottom, newest last. */
export function inOrder(rows: MonthRow[], order: string[]): MonthRow[] {
  if (order.length === 0) return rows
  const at = new Map(order.map((k, i) => [k, i]))
  const place = (r: MonthRow) => at.get(r.key) ?? order.length
  const added = (r: MonthRow) => (at.has(r.key) || !r.added ? 0 : Date.parse(r.added))
  return [...rows].sort((a, b) => place(a) - place(b) || added(a) - added(b))
}

/** The order to save: `shown` as he left it. A line this month does not show keeps its place. */
export function mergeOrder(saved: string[], shown: string[]): string[] {
  const next = [...shown]
  const out = saved.map(k => (shown.includes(k) ? next.shift()! : k))
  return [...out, ...next]
}

/** Habits that were in the stack yesterday and still are: the ones a forgotten tick can be added to. */
export function yesterdayHabits(stack: StackSpan[], ticks: MonthInput['ticks'], now: Date): { practiceId: string; title: string; done: boolean }[] {
  const y = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  return stack
    .filter(s => !s.removedAt && localDay(new Date(s.addedAt)) <= y)
    .map(s => ({ practiceId: s.practiceId, title: s.title, done: ticks.some(t => t.ref_id === s.practiceId && localDay(new Date(t.created_at)) === y) }))
}

/**
 * Whether yesterday is marked as a rest day, for the same list. null when there
 * is nothing to mark: no training habit then, or he trained.
 */
export function yesterdayRest({ stack, ticks, sessions, days }: Pick<MonthInput, 'stack' | 'ticks' | 'sessions' | 'days'>, now: Date): { day: string; rest: boolean } | null {
  const day = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const boxes = trainingHabitsOn(stack, day)
  if (boxes.size === 0) return null
  const on = (r: { created_at: string }) => localDay(new Date(r.created_at)) === day
  if (sessions.some(on) || ticks.some(t => t.ref_id !== null && boxes.has(t.ref_id) && on(t))) return null
  return { day, rest: restDays(days, []).has(day) }
}

/**
 * Yesterday's morning blocks, for the same list. The row's own steps when it
 * has an entry (an older routine keeps the steps it was saved with), the fixed
 * three when it has none. Training is not here: it is never ticked by hand.
 */
export function yesterdayBlocks(days: DayRow[], now: Date): { day: string; plan: MorningPlan; blocks: { title: string; done: boolean }[] } {
  const day = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const m = days.find(d => d.date === day)?.spirit_state?.morning
  const saved = isRecordRow({ morning: m, row: day }) && m?.protocol?.steps?.length ? (m.protocol as unknown as MorningPlan) : null
  const plan = saved ?? FIXED_MORNING
  return { day, plan, blocks: plan.steps.map((s, i) => ({ title: s.title ?? s.pillar, done: saved ? Boolean(m?.completed?.[i]) : false })) }
}

// ── Goals for the month ──────────────────────────────────────────────────────
// Kept on the check-in row for the 1st, at mind_state.monthGoals, as a map of
// id to line. Each goal is its own path, so two tabs adding a goal at the same
// time both land (checkin_patch merges at the path). A removed goal is null.
export const GOAL_MAX = 80
export const GOALS_CAP = 5

export interface Goal { id: string; text: string }

export function readGoals(days: DayRow[], mo: Month): Goal[] {
  const raw = days.find(d => d.date === monthDays(mo)[0])?.mind_state?.monthGoals
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  return Object.entries(raw as Record<string, unknown>)
    .map(([id, v]) => ({ id, ...(v as { text?: unknown; at?: unknown } | null) }))
    .filter((g): g is { id: string; text: string; at?: unknown } => typeof g.text === 'string' && g.text.trim() !== '')
    .sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')))
    .map(({ id, text }) => ({ id, text }))
}
