// Step 6b: the Sunday review (FOR-421; spec 6.2). Skipped when nothing was
// added and the dad never checked in. Exactly one question, at most one
// promotion. Code decides what is in it; the model words it.

import type { PracticeConfig } from './config'
import type { PracticeItem } from './types'
import { textProblems } from './validate'

/** Skip rule (code): nothing added or merged this week AND no check-in. */
export function shouldSendReview(addedThisWeek: number, checkinsThisWeek: number): boolean {
  return addedThisWeek > 0 || checkinsThisWeek > 0
}

/**
 * Items to offer for dropping: trying with no completion in
 * `dropTryingAfterDays`, inbox items older than `dropInboxAfterDays`, and
 * anything the dad said did not fit.
 */
export function dropProposals(
  library: PracticeItem[],
  lastDone: (id: string) => string | null,
  saidNoFit: Set<string>,
  now: Date,
  cfg: PracticeConfig,
): string[] {
  const day = 86_400_000
  return library.filter(i => {
    if (saidNoFit.has(i.id) && (i.status === 'inbox' || i.status === 'trying')) return true
    if (i.status === 'trying') {
      // The clock starts at the later of his last completion and when he
      // (re)started trying it: a completion from before a restart does not count.
      const marks = [lastDone(i.id), i.statusChangedAt].filter((x): x is string => !!x)
      const since = marks.length ? marks.reduce((a, b) => (a > b ? a : b)) : `${i.dateAdded}T00:00:00Z`
      return now.getTime() - new Date(since).getTime() >= cfg.dropTryingAfterDays * day
    }
    if (i.status === 'inbox') return now.getTime() - new Date(`${i.dateAdded}T00:00:00Z`).getTime() > cfg.dropInboxAfterDays * day
    return false
  }).map(i => i.id)
}

export interface ReviewDraft {
  added: string
  promote: { add: string; out: string | null; because: string } | null
  drop: string[]
  flags: string[]
  question: string
}

export function reviewProblems(r: ReviewDraft): string[] {
  const out: string[] = []
  const q = r.question.trim()
  if (!q) out.push('no question')
  if ((q.match(/\?/g) ?? []).length !== 1 || !q.endsWith('?')) out.push('the review asks exactly one question')
  for (const t of [r.added, q, r.promote?.because ?? '', ...r.flags]) out.push(...textProblems(t))
  return out
}
