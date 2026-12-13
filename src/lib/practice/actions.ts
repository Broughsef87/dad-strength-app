// The dad's own actions on his library and stack (FOR-418, FOR-420). Every
// change goes through the plain-code rules (canTransition, tryAdd); the route
// only authenticates. The database still refuses a 6th habit whatever calls it.
import type { SupabaseClient } from '@supabase/supabase-js'
import { config, type PracticeConfig } from './config'
import { canTransition } from './status'
import { statusAfterRemoval, tryAdd, type StackHabit } from './stack'
import { SLOTS, type ReadState, type Slot, type Status } from './types'

export type ActionResult =
  | { ok: true; message: string }
  | { ok: false; code: 'not_found' | 'refused' | 'swap_required' | 'db'; message: string; suggestOut?: { practiceId: string; title: string } }

const refused = (message: string): ActionResult => ({ ok: false, code: 'refused', message })
const dbFail: ActionResult = { ok: false, code: 'db', message: 'Couldn\'t save that. Try again.' }

interface ItemRow {
  id: string; title: string | null; status: Status; merged_into: string | null
  practice_what: string | null; practice_when: string | null; practice_how_long: string | null
  core_ideas: string[]; practice_sources: { read_state: ReadState } | null
}

async function loadItem(db: SupabaseClient, id: string): Promise<ItemRow | null> {
  const { data } = await db.from('practice_items')
    .select('id, title, status, merged_into, practice_what, practice_when, practice_how_long, core_ideas, practice_sources(read_state)')
    .eq('id', id).maybeSingle()
  return (data as unknown as ItemRow) ?? null
}

/** Minutes a habit adds per day, read from "10 minutes" / "1 hour"; 0 when unclear. */
export function minutesOf(howLong: string | null): number {
  if (!howLong) return 0
  const m = howLong.match(/(\d+(?:\.\d+)?)\s*(min|minute|minutes|m|hour|hours|hr|hrs|h)\b/i)
  if (!m) return 0
  const n = Number(m[1])
  return /^h/i.test(m[2]) ? Math.round(n * 60) : Math.round(n)
}

/** Library status change by the dad: drop, restore, keep, undo a merge, accept a merge. */
export async function setItemStatus(db: SupabaseClient, userId: string, id: string, to: Status, into?: string): Promise<ActionResult> {
  const item = await loadItem(db, id)
  if (!item) return { ok: false, code: 'not_found', message: 'That item is gone.' }
  if (to === 'trying') return refused('Use "try it" to put a habit in your stack.')
  const rs = item.practice_sources?.read_state ?? 'unreadable'
  const t = canTransition(item.status, to, 'dad', rs)
  if (!t.ok) return refused(t.reason ?? 'not allowed')

  if (to === 'merged') {
    if (!into || into === id) return refused('Pick the item to merge into.')
    const target = await loadItem(db, into)
    if (!target || target.status === 'merged') return refused('That item can\'t take a merge.')
    const { error } = await db.from('practice_items').update({ status: 'merged', merged_into: into }).eq('id', id)
    if (error) return dbFail
    await db.from('practice_item_links').update({ kind: 'merged_into', confidence: 'high' }).eq('item_id', id).eq('other_item_id', into)
    return { ok: true, message: 'Merged.' }
  }

  // Keeping a habit leaves it in the stack; the practice reads kept too.
  if (to === 'kept') {
    const { error } = await db.from('practice_items').update({ status: 'kept' }).eq('id', id)
    if (error) return dbFail
    await db.from('practice_practices').update({ status: 'kept' }).eq('primary_item_id', id)
    return { ok: true, message: 'Kept.' }
  }

  // Leaving trying or kept for the inbox or dropped takes the habit out of the stack first.
  if (item.status === 'trying' || item.status === 'kept') {
    const r = await removeHabitForItem(db, userId, id, to === 'dropped')
    if (!r.ok) return r
  }
  const patch: Record<string, unknown> = { status: to }
  if (item.status === 'merged') patch.merged_into = null
  const { error } = await db.from('practice_items').update(patch).eq('id', id)
  if (error) return dbFail
  const words: Record<string, string> = { inbox: 'Back in your inbox.', dropped: 'Dropped.' }
  return { ok: true, message: words[to] ?? 'Saved.' }
}

interface StackRow { id: string; practice_id: string; slot: Slot; added_at: string; practice_practices: { title: string; status: string; primary_item_id: string | null } | null }

async function loadStack(db: SupabaseClient): Promise<StackRow[]> {
  const { data } = await db.from('practice_stack')
    .select('id, practice_id, slot, added_at, practice_practices(title, status, primary_item_id)')
    .is('removed_at', null)
  return (data ?? []) as unknown as StackRow[]
}

/** Put an inbox item's practice in the stack, swapping one out when the stack is full and the dad chose which. */
export async function tryItem(
  db: SupabaseClient, userId: string, id: string, slot: Slot, swapOut?: string, cfgOver: Partial<PracticeConfig> = {},
): Promise<ActionResult> {
  const cfg = config(cfgOver)
  if (!SLOTS.includes(slot)) return refused('Pick a time of day.')
  const item = await loadItem(db, id)
  if (!item) return { ok: false, code: 'not_found', message: 'That item is gone.' }
  const rs = item.practice_sources?.read_state ?? 'unreadable'
  const t = canTransition(item.status, 'trying', 'dad', rs)
  if (!t.ok) return refused(t.reason ?? 'not allowed')
  if (!item.practice_what) return refused('This item has no practice to try.')

  // One practice per item: reuse it if he tried this before.
  const { data: existing } = await db.from('practice_practices').select('id').eq('primary_item_id', id).limit(1)
  let practiceId: string | undefined = existing?.[0]?.id
  const title = item.title ?? item.practice_what.slice(0, 80)

  const stackRows = await loadStack(db)
  const stack: StackHabit[] = stackRows.map(r => ({
    practiceId: r.practice_id, title: r.practice_practices?.title ?? '', slot: r.slot,
    status: r.practice_practices?.status === 'kept' ? 'kept' : 'trying', addedAt: r.added_at,
    recentCompletion: 0, sources: 1,
  }))

  // Does it contradict a habit he kept? (spec 5.2)
  const keptItems = stackRows.filter(r => r.practice_practices?.status === 'kept').map(r => r.practice_practices?.primary_item_id).filter(Boolean) as string[]
  let contradictsKept = false
  if (keptItems.length) {
    const { data: links } = await db.from('practice_item_links').select('item_id, other_item_id, kind').eq('kind', 'contradicts')
    contradictsKept = (links ?? []).some((l: { item_id: string; other_item_id: string }) =>
      (l.item_id === id && keptItems.includes(l.other_item_id)) || (l.other_item_id === id && keptItems.includes(l.item_id)))
  }

  const decision = tryAdd(stack, {
    practiceId: practiceId ?? `new:${id}`, title, slot, sources: 1, dadAsked: true, fitsWindow: true,
    contradictsKept, coveredBy: null, minutes: minutesOf(item.practice_how_long), hitsConstraint: false,
  }, cfg)

  if (decision.kind === 'refused') return refused(`Not added: ${decision.reason}.`)
  if (decision.kind === 'merge') return refused('A habit in your stack already covers this.')
  if (decision.kind === 'swap_required') {
    const out = swapOut && stack.find(h => h.practiceId === swapOut)
    if (!out) {
      const s = stack.find(h => h.practiceId === decision.suggestOut)!
      return { ok: false, code: 'swap_required', message: `Your stack holds ${cfg.stackCap}. Take one out to add this.`, suggestOut: { practiceId: s.practiceId, title: s.title } }
    }
    const r = await removeHabit(db, userId, out.practiceId, false, 'swap_out')
    if (!r.ok) return r
  }

  if (!practiceId) {
    const ins = await db.from('practice_practices').insert({
      user_id: userId, title, what: item.practice_what, when: item.practice_when, how_long: item.practice_how_long, primary_item_id: id,
    }).select('id').single()
    if (ins.error) return dbFail
    practiceId = ins.data.id as string
    await db.from('practice_practice_items').insert({ practice_id: practiceId, item_id: id, user_id: userId })
  }
  const add = await db.from('practice_stack').insert({ user_id: userId, practice_id: practiceId, slot, position: stack.length })
  if (add.error) return add.error.code === '23514' ? refused(`Your stack already holds ${cfg.stackCap}.`) : dbFail
  await db.from('practice_practices').update({ status: 'trying', started_trying_at: new Date().toISOString() }).eq('id', practiceId)
  await db.from('practice_items').update({ status: 'trying' }).eq('id', id)
  await db.from('practice_stack_events').insert({ user_id: userId, practice_id: practiceId, kind: 'add', actor: 'dad' })
  return { ok: true, message: `Added to your ${slot} habits for a ${cfg.trialDays}-day trial.` }
}

/** Take a habit out of the stack. Its item goes back to the inbox unless he dropped it. */
export async function removeHabit(
  db: SupabaseClient, userId: string, practiceId: string, drop: boolean, kind: 'remove' | 'swap_out' = 'remove',
): Promise<ActionResult> {
  const { data: row } = await db.from('practice_stack').select('id').eq('practice_id', practiceId).is('removed_at', null).maybeSingle()
  if (!row) return { ok: false, code: 'not_found', message: 'That habit isn\'t in your stack.' }
  const { error } = await db.from('practice_stack').update({ removed_at: new Date().toISOString() }).eq('id', (row as { id: string }).id)
  if (error) return dbFail
  const next = statusAfterRemoval(drop)
  await db.from('practice_practices').update({ status: drop ? 'dropped' : 'candidate' }).eq('id', practiceId)
  const { data: p } = await db.from('practice_practices').select('primary_item_id').eq('id', practiceId).maybeSingle()
  const itemId = (p as { primary_item_id: string | null } | null)?.primary_item_id
  if (itemId) {
    const item = await loadItem(db, itemId)
    if (item && item.status !== next && canTransition(item.status, next, 'dad', item.practice_sources?.read_state ?? 'full').ok) {
      await db.from('practice_items').update({ status: next }).eq('id', itemId)
    }
  }
  await db.from('practice_stack_events').insert({ user_id: userId, practice_id: practiceId, kind, actor: 'dad', reason: drop ? 'dropped' : null })
  return { ok: true, message: drop ? 'Dropped.' : 'Taken out. It\'s back in your inbox.' }
}

async function removeHabitForItem(db: SupabaseClient, userId: string, itemId: string, drop: boolean): Promise<ActionResult> {
  const { data } = await db.from('practice_practices').select('id').eq('primary_item_id', itemId)
  for (const p of (data ?? []) as { id: string }[]) {
    const r = await removeHabit(db, userId, p.id, drop)
    if (!r.ok && r.code !== 'not_found') return r
  }
  return { ok: true, message: '' }
}
