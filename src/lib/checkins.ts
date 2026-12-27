'use client'

import { useRef } from 'react'
import { createClient } from '../utils/supabase/client'
import { localDay } from '../utils/day'
import { GRATITUDE_MAX } from './morning'

/**
 * WRITE YOUR OWN FIELDS, NOT THE WHOLE ENTRY (FOR-231 v2, round 3).
 *
 * `daily_checkins.spirit_state` and `.mind_state` are each one jsonb column
 * with several writers. While every writer sent the whole entry, two that
 * overlap clobbered each other: tick a step, then leave a gratitude input
 * before that write lands, and the gratitude write carries the completion
 * flags it read BEFORE the tick. The tick is undone in the row while the
 * screen still shows it ticked.
 *
 * `checkin_patch` (supabase/migrations/20261003_checkin_set_path.sql) merges at
 * the path inside one INSERT ... ON CONFLICT DO UPDATE, whose right-hand side
 * reads the row inside the statement that writes it. Two concurrent calls to
 * different paths serialize on the row lock and the second applies to the
 * first's result. Neither needs to know the other exists and nothing has to
 * decide which of them wins — which is why this is a function and not a
 * queue, an outbox or a merge rule.
 *
 * THIS MODULE IS THE ONLY PLACE A CHECK-IN IS WRITTEN. Two components write
 * these columns and both own paths the other must not reach; the mapping from
 * writer to call belongs in one file so the two cannot drift apart.
 */
export type CheckinColumn = 'spirit_state' | 'mind_state'

/** One field and its new value. The path names at least one key — replacing a
 *  whole column is unrepresentable, by the function's own check. */
export type CheckinPatch = { path: string[]; value: unknown }

/**
 * What happened to a write.
 *
 * `no-entry` is the database refusing a `{morning,…}` patch because the row
 * does not hold a morning entry for its own day (SQLSTATE CK001,
 * supabase/migrations/20261009_checkin_patch_requires_entry.sql). It is not a
 * network failure and retrying the same patch cannot fix it: only a write of
 * the whole entry can. So the caller needs to tell it apart (FOR-231 v3).
 */
export type PatchResult = 'landed' | 'failed' | 'no-entry'

/** The SQLSTATE `checkin_patch` raises when a morning sub-path has no entry
 *  to land on. PostgREST passes an unknown SQLSTATE through as `error.code`. */
export const NO_ENTRY = 'CK001'

/**
 * Patch one check-in's fields, and say what happened.
 *
 * SEVERAL PATCHES ARE ONE STATEMENT, and that is the reason this takes a list
 * rather than a single path: `mind_state.objectives` and
 * `.completedObjectives` are paired BY INDEX. Written as two calls they are
 * two statements, and between them the row holds a new objective list against
 * the old list's flags.
 *
 * The row is addressed by `auth.uid()` inside the function, so there is no
 * user id to read first and none to pass. A caller with no session is refused
 * by the function (SQLSTATE 28000) and that arrives here as a failed write,
 * which is the same thing the screen already says.
 */
export async function patchCheckin(
  column: CheckinColumn,
  date: string,
  patches: CheckinPatch[],
): Promise<PatchResult> {
  if (patches.length === 0) return 'failed'
  try {
    const supabase = createClient()
    const { error } = await supabase.rpc('checkin_patch', {
      p_date: date,
      p_column: column,
      p_patches: patches,
    })
    if (!error) return 'landed'
    return error.code === NO_ENTRY ? 'no-entry' : 'failed'
  } catch { return 'failed' }
}

/** The day's objectives as the row holds them after an add or a tick. */
export type ObjectiveRow = { objectives: string[]; completed: boolean[]; applied: boolean }

const asRow = (d: unknown): ObjectiveRow | null => {
  const r = d as { objectives?: unknown; completedObjectives?: unknown; applied?: unknown } | null
  if (!r || !Array.isArray(r.objectives) || !Array.isArray(r.completedObjectives)) return null
  return {
    objectives: r.objectives.map(String),
    completed: r.completedObjectives.map(Boolean),
    applied: r.applied === true,
  }
}

/**
 * ONE MORE LINE, APPENDED IN THE ROW (Andrew 2026-12-02: "a little + sign ...
 * as many lines as someone wants"). The database reads the list under the row
 * lock and appends, so a second tab holding an older list cannot write it back
 * over the new line (Codex, PR #118 r1). `op` names the attempt: a retry of an
 * add whose answer was lost sends the same op, and the row appends it once
 * (Codex, PR #118 r2). null = no answer.
 */
export async function addObjective(date: string, text: string, op: string): Promise<ObjectiveRow | null> {
  try {
    const { data, error } = await createClient().rpc('checkin_objective_add', { p_date: date, p_text: text, p_op: op })
    return error ? null : asRow(data)
  } catch { return null }
}

/**
 * ONE FLAG, IN THE ROW, only if line `index` is still `text`. A tick from a
 * tab whose list is out of date comes back applied = false with the real list,
 * rather than ticking whatever line now sits at that index. null = no answer.
 */
export async function tickObjective(date: string, index: number, text: string, done: boolean): Promise<ObjectiveRow | null> {
  try {
    const { data, error } = await createClient().rpc('checkin_objective_tick', {
      p_date: date, p_index: index, p_text: text, p_done: done,
    })
    return error ? null : asRow(data)
  } catch { return null }
}


/** The morning entry as the row holds it after a set (FOR-463). */
export type MorningRow = {
  date: string
  protocol: { steps: unknown[] } & Record<string, unknown>
  completed: boolean[]
  gratitude: string[]
}

/**
 * SET SOME OF THE MORNING'S BLOCKS, IN THE ROW (FOR-463, Codex r1 on PR #142).
 * `flags` names only the blocks this write changes ({0: true}); the row keeps
 * every other flag as it holds it, so a tab with an older copy cannot put a
 * flag back. The entry is made only if the row has none for this day, so a
 * second tab's first tick cannot replace a morning the first tab saved.
 * `gratitude` is written only when given. Returns the entry as the row now
 * holds it; null = no answer (supabase/migrations/20261216_checkin_morning_set.sql).
 */
export async function setMorning(
  date: string,
  protocol: unknown,
  flags: Record<number, boolean>,
  gratitude?: string[],
): Promise<MorningRow | null> {
  try {
    const { data, error } = await createClient().rpc('checkin_morning_set', {
      p_date: date,
      p_protocol: protocol,
      p_flags: flags,
      p_gratitude: gratitude ? gratitude.map((l) => Array.from(l).slice(0, GRATITUDE_MAX).join('')) : null,
    })
    if (error) return null
    const m = data as MorningRow | null
    if (!m || !Array.isArray(m.protocol?.steps) || !Array.isArray(m.completed)) return null
    return {
      date: String(m.date),
      protocol: m.protocol,
      completed: m.completed.map(Boolean),
      gratitude: Array.isArray(m.gratitude) ? m.gratitude.map(String) : ['', '', ''],
    }
  } catch { return null }
}

/**
 * ONLY THE NEWEST OPERATION MAY PAINT.
 *
 * A read that started before a write must not paint its stale row over the
 * write's result, and a read that started before a newer read must not paint
 * after it. Both are the same question — which of two in-flight operations
 * describes the screen now — and the answer never looks at their contents, so
 * there is nothing to compare, nothing to vouch for and nothing to negotiate:
 * the loser is DISCARDED, never queued and never replayed.
 *
 * WRITES TAKE A CLAIM AND NEVER CHECK IT. A write paints what it just put in
 * the row, so there is no older state it could be painting over. READS CHECK:
 * if anything claimed after the read started, the row it is holding is no
 * longer what the screen should show, and it paints nothing.
 *
 * Claim before the first await; a read checks before every setState that
 * follows one, INCLUDING the one that stops a loading skeleton. A discarded
 * read leaves the skeleton to whatever claimed after it (FOR-231 v3; r4 found
 * a discarded first read showing the empty editor while the newer read was
 * still pending).
 */
export type PaintGate = {
  /** Take the newest claim. Everything claimed before it may no longer paint. */
  claim: () => number
  /** Is this claim still the newest? */
  mayPaint: (claim: number) => boolean
}

/**
 * The rule itself, as a plain factory holding one number.
 *
 * It is separated from the hook so it can be EXECUTED. This repo has no
 * component renderer, so an ordering rule written inside a component can only
 * be asserted by reading the source, and a source regex is satisfied by code
 * that is wired up wrong (FOR-256). As a factory it is ordinary JavaScript:
 * `scripts/checks/checkin-record.mjs` imports this and runs it.
 *
 * What that proves is the RULE, not its wiring. The claim/check calls inside
 * the two components are still only asserted by reading the source.
 */
export function paintGate(): PaintGate {
  let seq = 0
  return {
    claim: () => ++seq,
    mayPaint: (c) => c === seq,
  }
}

/** One gate per component, kept across renders. */
export function usePaintGate(): PaintGate {
  const gate = useRef<PaintGate | null>(null)
  if (gate.current === null) gate.current = paintGate()
  return gate.current
}

/**
 * Today's objectives as the daily objectives card saved them (its row is keyed
 * on localDay()). READ ONLY: the card stays the one writer of mind_state. The
 * morning routine reads this at build time so the model hears the real list;
 * a failed read returns [] and the routine is built without them.
 */
export async function readTodaysObjectives(): Promise<string[]> {
  try {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return []
    const { data, error } = await supabase
      .from('daily_checkins')
      .select('mind_state')
      .eq('user_id', user.id)
      .eq('date', localDay())
      .maybeSingle()
    if (error) return []
    const objs = (data?.mind_state as { objectives?: unknown } | null)?.objectives
    // The morning route accepts at most 3 objectives of 200 characters; one
    // over the limit would fail the whole build, so cut to fit here.
    return Array.isArray(objs)
      ? objs.filter((o): o is string => typeof o === 'string' && o.trim() !== '').map((o) => o.trim().slice(0, 200)).slice(0, 3)
      : []
  } catch {
    return []
  }
}
