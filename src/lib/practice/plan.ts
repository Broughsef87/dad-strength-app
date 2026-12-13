// Step 6a: the morning plan (FOR-421; spec 6.1). Code chooses what goes in;
// the model only words it. A plan is 5 lines or fewer, one per dad per local
// day, and falls back to the stack alone when nothing changed or when the
// model's wording fails the checks twice.

import type { PracticeConfig } from './config'
import type { PracticeItem, Slot } from './types'
import { isRead, SLOTS } from './types'
import { textProblems } from './validate'

export interface PlanHabit {
  practiceId: string
  slot: Slot
  /** The habit as one plain sentence, already written (what, when, how long). */
  line: string
}

/**
 * The one inbox item to try, or null: read, in the inbox, has a practice, not
 * already in the stack, fits a free window; most sources first, then oldest.
 */
export function pickInbox(
  library: PracticeItem[],
  sourceCount: (id: string) => number,
  inStack: Set<string>,
  fits: (item: PracticeItem) => boolean = () => true,
): PracticeItem | null {
  const pool = library.filter(i =>
    i.status === 'inbox' && isRead(i.readState) && i.practiceWhat && !inStack.has(i.id) && fits(i))
  pool.sort((a, b) => sourceCount(b.id) - sourceCount(a.id) || a.dateAdded.localeCompare(b.dateAdded))
  return pool[0] ?? null
}

/**
 * The stack as plan lines, in the order of the day. With more habits than
 * room, habits sharing a time of day are joined into one line so the plan
 * never runs past the limit and still leaves `reserve` lines free.
 */
export function stackLines(stack: PlanHabit[], cfg: PracticeConfig, reserve = 0): string[] {
  const room = cfg.planMaxLines - reserve
  const ordered = [...stack].sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot))
  if (ordered.length <= room) return ordered.map(h => h.line)
  const bySlot: string[][] = []
  let last: Slot | null = null
  for (const h of ordered) {
    if (h.slot === last) bySlot[bySlot.length - 1].push(h.line)
    else bySlot.push([h.line])
    last = h.slot
  }
  // Still too many: join neighbours from the end until it fits.
  while (bySlot.length > room && bySlot.length > 1) {
    const tail = bySlot.pop()!
    bySlot[bySlot.length - 1].push(...tail)
  }
  return bySlot.map(g => g.join(' '))
}

export interface PlanInputs {
  stack: PlanHabit[]
  inboxPick: PracticeItem | null
  /** Stack unchanged since the last plan and nothing new added. */
  unchanged: boolean
  isReviewDay: boolean
  reviewWillFire: boolean
}

export interface PlanShape {
  kind: 'full' | 'stack_only'
  /** Lines code fixed; the inbox line and any wording come from the model. */
  stackLines: string[]
  inboxItemId: string | null
  reviewLine: boolean
}

/** What the plan holds, before any wording. */
export function shapePlan(inp: PlanInputs, cfg: PracticeConfig): PlanShape {
  const reviewLine = inp.isReviewDay && inp.reviewWillFire
  const steady = inp.unchanged && !inp.inboxPick
  const inboxItemId = steady ? null : inp.inboxPick?.id ?? null
  const reserve = (inboxItemId ? 1 : 0) + (reviewLine ? 1 : 0)
  return {
    kind: inboxItemId ? 'full' : 'stack_only',
    stackLines: stackLines(inp.stack, cfg, reserve),
    inboxItemId,
    reviewLine,
  }
}

export const REVIEW_LINE = 'Your weekly review is ready tonight.'
export const EMPTY_STACK_LINE = 'Your habit stack is empty.'

/** Problems with a finished plan; empty means it can be sent. */
export function planProblems(lines: string[], cfg: PracticeConfig): string[] {
  const out: string[] = []
  if (lines.length === 0) out.push('empty plan')
  if (lines.length > cfg.planMaxLines) out.push(`${lines.length} lines, the most is ${cfg.planMaxLines}`)
  for (const l of lines) {
    if (!l.trim()) out.push('blank line')
    if (/^#|^\s*[-*•]\s/.test(l)) out.push('heading or bullet')
    if (/have a great day|you('ve)? got this|let's go/i.test(l)) out.push('filler')
    out.push(...textProblems(l))
  }
  return out
}

/**
 * The plan that goes out. `worded` is the model's lines for the shape (null
 * when generation failed); it gets one retry upstream. Anything that fails the
 * checks falls back to the stack alone, never to nothing.
 */
export function finalPlan(shape: PlanShape, worded: string[] | null, cfg: PracticeConfig): { kind: 'full' | 'stack_only'; lines: string[] } {
  const fallback = (): { kind: 'stack_only'; lines: string[] } => {
    const lines = shape.stackLines.length ? [...shape.stackLines] : [EMPTY_STACK_LINE]
    if (shape.reviewLine && lines.length < cfg.planMaxLines) lines.push(REVIEW_LINE)
    return { kind: 'stack_only', lines }
  }
  if (shape.kind === 'stack_only' && !worded) return fallback()
  if (!worded || planProblems(worded, cfg).length) return fallback()
  return { kind: shape.kind, lines: worded }
}
