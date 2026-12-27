// "Doesn't work for me" (FOR-420; spec 5.3): what the dad has ruled out, kept
// in practice_profile.constraints as "<slot or any>: <what>" and honored until
// he takes it off the list. No words after the colon rules out the whole slot.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { ActionResult } from './actions'
import { SLOTS, SLOT_LABEL, type Slot } from './types'
import { habitWords } from './words'

export const CONSTRAINT_MAX = 80
export const CONSTRAINTS_MAX = 20

export interface Constraint { slot: Slot | 'any'; what: string }

/** Read one stored line. Text that is not in our form rules out those words at any time. */
export function parseConstraint(raw: string): Constraint {
  const m = raw.match(/^(\w+):\s*(.*)$/)
  return m && (m[1] === 'any' || SLOTS.includes(m[1] as Slot)) ? { slot: m[1] as Slot | 'any', what: m[2].trim() } : { slot: 'any', what: raw.trim() }
}

/** How it reads on screen: "writing (night)", "anything (work)", "cold showers". */
export function constraintLabel(raw: string): string {
  const { slot, what } = parseConstraint(raw)
  return `${what || 'anything'}${slot === 'any' ? '' : ` (${SLOT_LABEL[slot]})`}`
}

/** The first thing he ruled out that this habit, in this slot, runs into; or null. */
export function hitConstraint(constraints: string[], habit: string, slot: Slot): string | null {
  const words = habitWords(habit), text = habit.toLowerCase()
  return constraints.find(raw => {
    const c = parseConstraint(raw)
    if (c.slot !== 'any' && c.slot !== slot) return false
    if (!c.what) return c.slot !== 'any'
    const need = [...habitWords(c.what)]
    return need.length ? need.every(w => words.has(w)) : text.includes(c.what.toLowerCase())
  }) ?? null
}

const refused = (message: string): ActionResult => ({ ok: false, code: 'refused', message })
const dbFail: ActionResult = { ok: false, code: 'db', message: 'Couldn\'t save that. Try again.' }

/** Add or take off one line. `tz` is only for a dad with no profile row yet, whose zone would otherwise default to Denver. */
export async function setConstraint(
  db: SupabaseClient, userId: string, slot: Slot | 'any', typed: string, on: boolean, tz?: string,
): Promise<ActionResult> {
  const what = typed.trim().replace(/\s+/g, ' ')
  if (what.length > CONSTRAINT_MAX) return refused(`Keep it under ${CONSTRAINT_MAX} characters.`)
  if (!what && slot === 'any') return refused('Say what doesn\'t work, or pick a time of day.')
  const line = `${slot}: ${what}`.trim()
  const same = (raw: string) => { const c = parseConstraint(raw); return c.slot === slot && c.what.toLowerCase() === what.toLowerCase() }

  const read = await db.from('practice_profile').select('constraints, updated_at').eq('user_id', userId).maybeSingle()
  if (read.error) return dbFail
  const row = read.data as { constraints: string[] | null; updated_at: string } | null
  const now = row?.constraints ?? []
  if (on === now.some(same)) return { ok: true, message: on ? 'Already on the list.' : 'Off the list.' }
  if (on && now.length >= CONSTRAINTS_MAX) return refused(`That list holds ${CONSTRAINTS_MAX}. Take one off first.`)
  const next = on ? [...now, line] : now.filter(r => !same(r))

  if (!row) {
    const ins = await db.from('practice_profile').insert({ user_id: userId, constraints: next, ...(validTz(tz) ? { tz } : {}) }).select('user_id')
    return ins.error ? dbFail : { ok: true, message: 'Saved.' }
  }
  // Only over the list just read, so a second tab's line is not lost.
  const put = await db.from('practice_profile').update({ constraints: next, updated_at: new Date().toISOString() })
    .eq('user_id', userId).eq('updated_at', row.updated_at).select('user_id')
  if (put.error || !Array.isArray(put.data) || !put.data.length) return dbFail
  return { ok: true, message: on ? 'Saved.' : 'Off the list.' }
}

function validTz(tz: string | undefined): tz is string {
  if (!tz) return false
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true } catch { return false }
}
