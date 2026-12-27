// Step 4: merge overlaps, flag contradictions, count sources (FOR-419; spec 4).
// The model judges each candidate pair; this file decides what that judgment
// does. Nothing here deletes, and nothing here touches the habit stack.

import type { PracticeConfig } from './config'
import type { PracticeItem } from './types'
import { isRead } from './types'

export type Verdict = 'same_idea' | 'overlaps_partly' | 'adds_new' | 'contradicts' | 'unrelated'
export type Confidence = 'high' | 'medium' | 'low'

export interface MergeJudgment {
  candidateId: string
  verdict: Verdict
  confidence: Confidence
  reason: string
}

/** A contradiction the dad already answered, by unordered item pair. */
export const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`)

const WORD = /[a-z][a-z']{3,}/g
const STOP = new Set(['that', 'this', 'with', 'your', 'from', 'have', 'they', 'what', 'when', 'into', 'than', 'then', 'them', 'just', 'more', 'only', 'about', 'there', 'their', 'would', 'which', 'it\'s', 'don\'t', 'you\'re'])
function words(ideas: string[]): Set<string> {
  const out = new Set<string>()
  for (const idea of ideas) for (const w of idea.toLowerCase().match(WORD) ?? []) if (!STOP.has(w)) out.add(w)
  return out
}
function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let n = 0
  for (const w of a) if (b.has(w)) n++
  return n / Math.min(a.size, b.size)
}

/**
 * Up to `mergeCandidates` existing items worth asking the model about: read,
 * not dropped, not themselves merged, sharing the topic or a secondary tag, or
 * sharing enough words. Ranked by word overlap.
 */
export function shortlist(item: PracticeItem, library: PracticeItem[], cfg: PracticeConfig): PracticeItem[] {
  if (!isRead(item.readState)) return []
  const mine = words(item.coreIdeas)
  const tags = new Set([item.topic, ...item.secondaryTopics].filter(Boolean))
  return library
    .filter(o => o.id !== item.id && isRead(o.readState) && o.status !== 'dropped' && o.status !== 'merged')
    .map(o => {
      const shared = [o.topic, ...o.secondaryTopics].some(t => t && tags.has(t))
      return { o, score: overlap(mine, words(o.coreIdeas)) + (shared ? 0.25 : 0) }
    })
    .filter(x => x.score >= 0.25)
    .sort((a, b) => b.score - a.score)
    .slice(0, cfg.mergeCandidates)
    .map(x => x.o)
}

export type MergeDecision =
  | { action: 'merge'; into: string; reason: string }
  | { action: 'ask'; into: string; reason: string }
  | { action: 'standalone' }

export interface StepFourOutcome {
  decision: MergeDecision
  /** New contradictions to show the dad; pairs he already answered are left out. */
  contradictions: { otherId: string; reason: string }[]
  /** The source adds nothing new: "This repeats X. Nothing new to try." */
  echoOf: string | null
}

const RANK: Record<Verdict, number> = { same_idea: 0, overlaps_partly: 1, contradicts: 2, adds_new: 3, unrelated: 4 }
const CONF: Record<Confidence, number> = { high: 0, medium: 1, low: 2 }

export function decide(item: PracticeItem, judgments: MergeJudgment[], answeredPairs: Set<string>): StepFourOutcome {
  const contradictions = judgments
    .filter(j => j.verdict === 'contradicts' && !answeredPairs.has(pairKey(item.id, j.candidateId)))
    .map(j => ({ otherId: j.candidateId, reason: j.reason }))

  // An unread source is never merged and never counted (spec 2.2, 4.8).
  if (!isRead(item.readState)) return { decision: { action: 'standalone' }, contradictions: [], echoOf: null }

  const overlaps = judgments
    .filter(j => j.verdict === 'same_idea' || j.verdict === 'overlaps_partly')
    .sort((a, b) => RANK[a.verdict] - RANK[b.verdict] || CONF[a.confidence] - CONF[b.confidence])
  const best = overlaps[0]
  const echo = judgments.find(j => j.verdict === 'same_idea' && j.confidence === 'high')

  let decision: MergeDecision = { action: 'standalone' }
  if (best) {
    decision = best.confidence === 'high'
      ? { action: 'merge', into: best.candidateId, reason: best.reason }
      : { action: 'ask', into: best.candidateId, reason: best.reason } // "Looks similar to X. Merge?"
  }
  return { decision, contradictions, echoOf: echo ? echo.candidateId : null }
}

/** The item a merged item finally lives in, following merged_into links. */
export function rootOf(id: string, byId: Map<string, PracticeItem>): string {
  const seen = new Set<string>()
  let cur = id
  while (true) {
    const it = byId.get(cur)
    if (!it?.mergedInto || seen.has(cur)) return cur
    seen.add(cur)
    cur = it.mergedInto
  }
}

/**
 * Source and creator counts for a parent item (spec 4.3). Counts read sources
 * only: the parent plus everything merged into it, directly or through another
 * merged item. Title-only and unreadable sources never count.
 */
export function counts(parentId: string, library: PracticeItem[]): { sources: number; creators: number } {
  const byId = new Map(library.map(i => [i.id, i]))
  const sources = new Set<string>()
  const creators = new Set<string>()
  for (const it of library) {
    if (rootOf(it.id, byId) !== parentId || !isRead(it.readState)) continue
    sources.add(it.sourceId)
    if (it.creator) creators.add(it.creator.trim().toLowerCase())
  }
  return { sources: sources.size, creators: creators.size }
}

// ── Flags (spec 4.6): code computes, the model only words them ──────────────

/**
 * One creator backs more than half of a topic's items, or more than
 * `concentrationOfFirst` of the dad's first `concentrationFirstN` items.
 * Returns the creator, or null. With `only`, asks about that one creator.
 */
export function creatorConcentration(library: PracticeItem[], cfg: PracticeConfig, only?: string): { creator: string; why: string } | null {
  const ordered = library.filter(i => isRead(i.readState) && i.creator).sort((a, b) => a.dateAdded.localeCompare(b.dateAdded))
  const first = ordered.slice(0, cfg.concentrationFirstN)
  const who = only?.trim().toLowerCase()
  const tally = (xs: PracticeItem[]) => {
    const m = new Map<string, number>()
    for (const x of xs) m.set(x.creator!.trim().toLowerCase(), (m.get(x.creator!.trim().toLowerCase()) ?? 0) + 1)
    return who === undefined ? m : new Map([...m].filter(([c]) => c === who))
  }
  for (const [c, n] of tally(first)) {
    if (n >= cfg.concentrationOfFirst && n / first.length > cfg.concentrationShare) {
      return { creator: c, why: `${n} of your first ${first.length} sources` }
    }
  }
  const byTopic = new Map<string, PracticeItem[]>()
  for (const i of ordered) if (i.topic) byTopic.set(i.topic, [...(byTopic.get(i.topic) ?? []), i])
  for (const [topic, xs] of byTopic) {
    if (xs.length < 4) continue // two of three is not a pattern
    for (const [c, n] of tally(xs)) if (n / xs.length > cfg.concentrationShare) return { creator: c, why: `${n} of ${xs.length} ${topic} sources` }
  }
  return null
}

/**
 * Collecting more than practicing: `shinyItems` or more added in the last
 * `shinyWindowDays` while no habit was marked done and no item changed status.
 */
export function shinyObjectTrap(
  library: PracticeItem[],
  checkins: { kind: string; createdAt: string }[],
  now: Date,
  cfg: PracticeConfig,
): boolean {
  const since = now.getTime() - cfg.shinyWindowDays * 86_400_000
  const added = library.filter(i => new Date(`${i.dateAdded}T12:00:00Z`).getTime() >= since).length
  if (added < cfg.shinyItems) return false
  const acted = checkins.some(c => (c.kind === 'habit_done' || c.kind === 'status_change') && new Date(c.createdAt).getTime() >= since)
  return !acted
}
