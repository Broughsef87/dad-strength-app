// Step 5: the daily habit stack (FOR-420; spec 5). The rules that do not need
// the calendar. Fitting a habit to a free window is FOR-425.
//
// The stack changes only through the dad's own action or a review proposal he
// accepts. These functions decide what is allowed and what to propose; the
// database refuses a 6th active habit unless the row says he chose it (FOR-569).

import type { PracticeConfig } from './config'
import type { Slot } from './types'

export interface StackHabit {
  practiceId: string
  title: string
  slot: Slot
  status: 'trying' | 'kept'
  addedAt: string // ISO
  /** Share of the last 14 days marked done, 0..1. */
  recentCompletion: number
  sources: number
}

export interface Candidate {
  practiceId: string
  title: string
  slot: Slot | null
  sources: number
  /** The dad asked for this one himself. */
  dadAsked: boolean
  /** It fits a real free window. Until FOR-425 this comes from the dad's anchors. */
  fitsWindow: boolean
  /** It contradicts a kept habit. */
  contradictsKept: boolean
  /** A stack habit already covers it: merge instead of adding. */
  coveredBy: string | null
  /** Daily minutes it would add. */
  minutes: number
  /** Matches a "doesn't work for me" constraint the dad stored. */
  hitsConstraint: boolean
}

export type AddResult =
  | { kind: 'merge'; into: string }
  | { kind: 'add'; nowFull: boolean }
  | { kind: 'swap_required'; suggestOut: string | null }
  | { kind: 'refused'; reason: string }

/** Rank current habits weakest first: lowest completion, fewest sources, longest without being kept. */
export function weakestFirst(stack: StackHabit[]): StackHabit[] {
  return [...stack].sort((a, b) =>
    a.recentCompletion - b.recentCompletion ||
    a.sources - b.sources ||
    (a.status === b.status ? 0 : a.status === 'trying' ? -1 : 1) ||
    a.addedAt.localeCompare(b.addedAt),
  )
}

/** Habits a swap may name: kept ones, and ones whose trial has run. Weakest first. He can still pick any other himself. */
export function swappable(stack: StackHabit[], now: Date, cfg: PracticeConfig): StackHabit[] {
  return weakestFirst(stack).filter(h =>
    h.status === 'kept' || now.getTime() - new Date(h.addedAt).getTime() >= cfg.trialDays * 86_400_000)
}

/** How full the stack is, in words. Past the cap there is no "of": 6 of 5 reads as a mistake. */
export const stackCount = (n: number, cap: number): string => (n > cap ? `${n} habits` : `${n} of ${cap}`)

/** Merge before you add; at the cap, one in and one out unless he chose to add it anyway (`over`). The dad's own add uses the same rules. */
export function tryAdd(stack: StackHabit[], c: Candidate, cfg: PracticeConfig, now: Date = new Date(), over = false): AddResult {
  if (c.coveredBy) return { kind: 'merge', into: c.coveredBy }
  if (c.hitsConstraint) return { kind: 'refused', reason: 'you said this slot does not work for you' }
  if (c.contradictsKept) return { kind: 'refused', reason: 'it contradicts a habit you kept' }
  if (stack.some(h => h.practiceId === c.practiceId)) return { kind: 'refused', reason: 'already in your stack' }
  if (stack.length >= cfg.stackCap && !over) return { kind: 'swap_required', suggestOut: swappable(stack, now, cfg)[0]?.practiceId ?? null }
  return { kind: 'add', nowFull: stack.length + 1 >= cfg.stackCap }
}

/** Eligible for a review proposal (spec 5.2): all four must hold, plus the dad's constraints. */
export function eligible(c: Candidate, cfg: PracticeConfig): boolean {
  return (c.sources >= cfg.minSourcesToPromote || c.dadAsked) &&
    c.fitsWindow &&
    !c.contradictsKept &&
    !c.coveredBy &&
    !c.hitsConstraint &&
    c.minutes <= cfg.maxNewMinutesPerReview
}

/**
 * The one promotion a Sunday review may propose, or null. A candidate beats
 * the weakest habit only when it is strictly ahead on evidence; ties go to the
 * habit already in the stack. A habit still inside its trial is not swapped out.
 */
export function proposePromotion(
  stack: StackHabit[],
  candidates: Candidate[],
  now: Date,
  cfg: PracticeConfig,
): { add: string; out: string | null } | null {
  const pool = candidates.filter(c => eligible(c, cfg)).sort((a, b) => b.sources - a.sources || Number(b.dadAsked) - Number(a.dadAsked))
  const best = pool[0]
  if (!best) return null
  if (stack.length < cfg.stackCap) return { add: best.practiceId, out: null }
  const weakest = swappable(stack, now, cfg)[0]
  if (!weakest) return null
  const ahead = best.dadAsked || best.sources > weakest.sources
  return ahead ? { add: best.practiceId, out: weakest.practiceId } : null
}

/** A habit taken out of the stack goes back to the library as inbox unless the dad drops it. */
export const statusAfterRemoval = (dadChoseDrop: boolean): 'inbox' | 'dropped' => (dadChoseDrop ? 'dropped' : 'inbox')
