// The home Today list's shape (FOR-455), in plain code so it can be checked.
// Groups run in slot order; a group with nothing in it is hidden, except
// Morning, which always holds the protocol row, and Evening on a night with a
// planned dinner (FOR-441). Anytime (objectives) is not a
// slot and is rendered after these by the card.
import { SLOTS, type Slot } from './practice/types'

export interface TodayHabit { practiceId: string; slot: Slot; title: string; what: string | null; howLong: string | null; addedAt?: string | null }

export type TodayGroups = Record<Slot, { show: boolean; habits: TodayHabit[] }>

export function todayGroups(habits: TodayHabit[], opts: { training: boolean; evening?: boolean }): TodayGroups {
  const out = {} as TodayGroups
  for (const slot of SLOTS) {
    const hs = habits.filter(h => h.slot === slot)
    const fixed = slot === 'morning' || (slot === 'training' && opts.training) || (slot === 'evening' && !!opts.evening)
    out[slot] = { show: fixed || hs.length > 0, habits: hs }
  }
  return out
}

/** The device's local midnight today, as an ISO instant: where "today" starts for a habit tick. */
export function localMidnightIso(now: Date): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
}

/** The day `now` is in, midnight to midnight: 23 or 25 hours when the clocks change (FOR-531). */
export function localDay(now: Date): { since: string; until: string } {
  return { since: localMidnightIso(now), until: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString() }
}

// ── The day ring, the spine and the week strip (FOR-455, "make it pop") ──
// Pure functions, so the card only draws what these return.

export interface RingPart { key: string; total: number; done: number }
export interface RingArc { key: string; start: number; end: number; fill: number }

/**
 * One arc per group, in order, sized by how many items the group holds, with
 * `gap` degrees between arcs. `fill` is the fraction of the arc that is done
 * (0..1). Angles are degrees clockwise from 12 o'clock. Empty groups get no arc.
 */
export function ringArcs(parts: RingPart[], gap = 10): RingArc[] {
  const live = parts.filter(p => p.total > 0)
  const total = live.reduce((a, p) => a + p.total, 0)
  if (total === 0) return []
  const g = live.length > 1 ? gap : 0
  let at = 0
  return live.map(p => {
    const span = (p.total / total) * 360
    // A gap never takes more than half a thin arc, so an arc never reverses (Codex r2).
    const gg = Math.min(g, span / 2)
    const arc = { key: p.key, start: at + gg / 2, end: at + span - gg / 2, fill: Math.min(1, Math.max(0, p.done / p.total)) }
    at += span
    return arc
  })
}

/**
 * The time group the clock is in now. The `training` slot is shown as
 * "midday" (Andrew, 2026-12-17): the session and the midday habits, 11 to 2.
 */
export function nowSlot(hour: number): Slot {
  if (hour >= 4 && hour < 11) return 'morning'
  if (hour >= 11 && hour < 14) return 'training'
  if (hour >= 14 && hour < 17) return 'work'
  if (hour >= 17 && hour < 21) return 'evening'
  return 'night'
}

function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

/**
 * The 7-day strip for one habit: oldest first, today last. true where a
 * check-in landed on that local day. `checkins` are the habit's created_at values.
 */
export function weekStrip(checkins: string[], now: Date): boolean[] {
  const days = new Set(checkins.map(c => localDayKey(new Date(c))))
  const out: boolean[] = []
  for (let back = 6; back >= 0; back--) {
    out.push(days.has(localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - back))))
  }
  return out
}

/** Where the strip's read starts: local midnight six days ago. */
export function weekStartIso(now: Date): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).toISOString()
}

/** Day n of a trial that began on `addedAt` (day 1 is the day it was added), or null once past `trialDays`. */
export function trialDay(addedAt: string, now: Date, trialDays: number): number | null {
  const a = new Date(addedAt)
  const start = new Date(a.getFullYear(), a.getMonth(), a.getDate())
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const n = Math.round((today.getTime() - start.getTime()) / 86_400_000) + 1
  return n >= 1 && n <= trialDays ? n : null
}

// ── The training habit (FOR-535) ──
// Ticking it opens recovery under the row. The Midday slot also holds habits
// that are not training, so the words decide. The slot was called "training"
// when habits were first put in it, so one that names only a length of time
// ("About 90 minutes, most days") is the training one.
const TRAINING_WORDS = /\b(train|training|work\s?out|workouts?|lift|lifting|gym|exercise)\b/i
// Only words for how often or when may follow the length: "20 minutes learning Spanish" is its own thing.
const ONLY_A_LENGTH = new RegExp(
  String.raw`^(?:(?:about|around|at least|up to)\s+|~\s*)?\d+(?:\s*(?:-|to)\s*\d+)?\s*(?:m|mins?|minutes?|h|hrs?|hours?)\b` +
  String.raw`(?:[\s,.()]+(?:\d+x?|x|once|twice|one|two|three|four|five|six|times?|an?|per|each|every|other|most|on|in|the|at|before|after|and` +
  String.raw`|days?|daily|week(?:s|ly|days?|ends?)?|mornings?|noon|afternoons?|evenings?|nights?|am|pm` +
   String.raw`|(?:before|after|at)\s+(?:breakfast|lunch|dinner|work|school|bed(?:time)?)` +
  String.raw`|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|mon|tue|wed|thu|fri|sat|sun))*[\s,.()]*$`, 'i')

export function isTrainingHabit(h: Pick<TodayHabit, 'slot' | 'title'>): boolean {
  return h.slot === 'training' && (TRAINING_WORDS.test(h.title) || ONLY_A_LENGTH.test(h.title.trim()))
}

/** The one that opens recovery. A habit that says training beats one that only gives a length of time. */
export function findTrainingHabit<T extends Pick<TodayHabit, 'slot' | 'title'>>(habits: T[]): T | undefined {
  const all = habits.filter(isTrainingHabit)
  return all.find(h => TRAINING_WORDS.test(h.title)) ?? all[0]
}
