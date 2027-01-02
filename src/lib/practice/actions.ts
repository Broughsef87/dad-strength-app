// The dad's own actions on his library and stack (FOR-418, FOR-420). Every
// change goes through the plain-code rules (canTransition, tryAdd); the route
// only authenticates. The database still refuses a 6th habit he did not choose to add.
import type { SupabaseClient } from '@supabase/supabase-js'
import { config, type PracticeConfig } from './config'
import { canTransition } from './status'
import { contentHash } from './canonical'
import { constraintLabel, hitConstraint } from './constraints'
import { counts, rootOf } from './merge'
import { statusAfterRemoval, swappable, tryAdd, type StackHabit } from './stack'
import { SLOTS, SLOT_LABEL, type PracticeItem, type ReadState, type Slot, type Status } from './types'
import { sounds } from './words'

export type ActionResult =
  | { ok: true; message: string }
  | { ok: false; code: 'not_found' | 'refused' | 'swap_required' | 'covered' | 'db'; message: string
      /** swap_required: the one to take out. Absent when every habit is still in its trial: he picks. */
      suggestOut?: { practiceId: string; title: string }
      /** covered: the habits in his stack this looks like. */
      covers?: { practiceId: string; title: string; itemId: string | null }[] }

const refused = (message: string): ActionResult => ({ ok: false, code: 'refused', message })
const dbFail: ActionResult = { ok: false, code: 'db', message: 'Couldn\'t save that. Try again.' }

/** An update counts only when it changed a row: an error, or RLS matching nothing, is a failure. */
const changed = (r: { error: unknown; data: unknown }) => !r.error && Array.isArray(r.data) && r.data.length > 0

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
  if (to === 'trying') return refused('Use "Try" to put a habit in your stack.')
  const rs = item.practice_sources?.read_state ?? 'unreadable'
  const t = canTransition(item.status, to, 'dad', rs)
  if (!t.ok) return refused(t.reason ?? 'not allowed')

  if (to === 'merged') {
    if (!into || into === id) return refused('Pick the item to merge into.')
    const target = await loadItem(db, into)
    if (!target || target.status === 'merged') return refused('That item can\'t take a merge.')
    if (!changed(await db.from('practice_items').update({ status: 'merged', merged_into: into }).eq('id', id).select('id'))) return dbFail
    // The pair's link, whichever way round it was filed, now records the merge.
    // Two that only sounded alike have no link yet, and undo needs one to remember he split them.
    const linked = await db.from('practice_item_links').update({ kind: 'merged_into', confidence: 'high', dad_resolution: null })
      .or(`and(item_id.eq.${id},other_item_id.eq.${into}),and(item_id.eq.${into},other_item_id.eq.${id})`).select('id')
    if (!changed(linked)) await db.from('practice_item_links').insert({ user_id: userId, item_id: id, other_item_id: into, kind: 'merged_into', reason: 'You combined these.', confidence: 'high' })
    return { ok: true, message: 'Merged.' }
  }

  // Keeping a habit leaves it in the stack; the practice reads kept too.
  if (to === 'kept') {
    if (!changed(await db.from('practice_items').update({ status: 'kept' }).eq('id', id).select('id'))) return dbFail
    if ((await db.from('practice_practices').update({ status: 'kept' }).eq('primary_item_id', id)).error) return dbFail
    return { ok: true, message: 'Kept.' }
  }

  // Leaving trying or kept for the inbox or dropped takes the habit out of the stack first.
  if (item.status === 'trying' || item.status === 'kept') {
    const r = await removeHabitForItem(db, userId, id, to === 'dropped')
    if (!r.ok) return r
  }
  const patch: Record<string, unknown> = { status: to }
  if (item.status === 'merged') patch.merged_into = null
  if (!changed(await db.from('practice_items').update(patch).eq('id', id).select('id'))) return dbFail
  if (item.status === 'merged' && item.merged_into) {
    // Undoing a merge: the pair is a resolved overlap now, so it is not offered
    // or merged again (the link stays as the record).
    await db.from('practice_item_links').update({ kind: 'overlaps', dad_resolution: 'keep_both' })
      .eq('kind', 'merged_into')
      .or(`and(item_id.eq.${id},other_item_id.eq.${item.merged_into}),and(item_id.eq.${item.merged_into},other_item_id.eq.${id})`)
  }
  const words: Record<string, string> = { inbox: 'Back in your inbox.', dropped: 'Dropped.' }
  return { ok: true, message: words[to] ?? 'Saved.' }
}

interface StackRow { id: string; practice_id: string; slot: Slot; added_at: string; practice_practices: { title: string; what: string; status: string; primary_item_id: string | null } | null }

async function loadStack(db: SupabaseClient): Promise<StackRow[]> {
  const { data } = await db.from('practice_stack')
    .select('id, practice_id, slot, added_at, practice_practices(title, what, status, primary_item_id)')
    .is('removed_at', null)
  return (data ?? []) as unknown as StackRow[]
}

interface PairLink { item_id: string; other_item_id: string; kind: string; dad_resolution: string | null }
interface Facts { rows: StackRow[]; stack: StackHabit[]; library: PracticeItem[]; links: PairLink[]; constraints: string[] }

const DONE_WINDOW_DAYS = 14
const DAY = 86_400_000

/** What the rules decide from: his stack with real completion and source counts, his library, pairs and constraints. Null when a read failed. */
async function loadFacts(db: SupabaseClient, now = new Date()): Promise<Facts | null> {
  const [rows, items, links, profile, done] = await Promise.all([
    loadStack(db),
    db.from('practice_items').select('id, source_id, creator, status, merged_into, practice_sources(read_state)'),
    db.from('practice_item_links').select('item_id, other_item_id, kind, dad_resolution'),
    db.from('practice_profile').select('constraints').maybeSingle(),
    db.from('practice_checkins').select('ref_id, created_at').eq('kind', 'habit_done').gte('created_at', new Date(now.getTime() - DONE_WINDOW_DAYS * DAY).toISOString()),
  ])
  if (items.error || links.error || profile.error || done.error) return null
  const library = ((items.data ?? []) as unknown as { id: string; source_id: string; creator: string | null; status: Status; merged_into: string | null; practice_sources: { read_state: ReadState } | null }[])
    .map((r): PracticeItem => ({
      id: r.id, sourceId: r.source_id, creator: r.creator, topic: null, secondaryTopics: [], coreIdeas: [], practiceWhat: null,
      status: r.status, mergedInto: r.merged_into, readState: r.practice_sources?.read_state ?? 'unreadable', dateAdded: '',
    }))
  const ticks = (done.data ?? []) as { ref_id: string; created_at: string }[]
  const stack = rows.map((r): StackHabit => {
    // A tick is one row a day, so the rows are the days. A habit added 4 days ago is
    // judged on those 4, and ticks from an earlier run of it do not count.
    const days = Math.min(DONE_WINDOW_DAYS, Math.max(1, Math.ceil((now.getTime() - Date.parse(r.added_at)) / DAY)))
    const itemId = r.practice_practices?.primary_item_id
    return {
      practiceId: r.practice_id, title: r.practice_practices?.title ?? '', slot: r.slot,
      status: r.practice_practices?.status === 'kept' ? 'kept' : 'trying', addedAt: r.added_at,
      recentCompletion: Math.min(1, ticks.filter(t => t.ref_id === r.practice_id && Date.parse(t.created_at) >= Date.parse(r.added_at)).length / days),
      sources: itemId ? counts(itemId, library).sources : 0,
    }
  })
  return { rows, stack, library, links: (links.data ?? []) as PairLink[], constraints: (profile.data as { constraints: string[] | null } | null)?.constraints ?? [] }
}

type Cover = { practiceId: string; title: string; itemId: string | null }

/**
 * Habits in the stack that already cover this one (spec 5.1, merge before you
 * add): the merge judge marked the pair as similar, or the words are the same.
 * A pair he has called different, or that disagrees, is not covered.
 */
function coveredBy(f: Facts, id: string | null, what: string, leaving?: string): Cover[] {
  const byId = new Map(f.library.map(i => [i.id, i]))
  return f.rows.filter(r => r.practice_id !== leaving).flatMap((r): Cover[] => {
    const p = r.practice_practices
    if (!p) return []
    const pair = id && p.primary_item_id ? f.links.filter(l => {
      const other = l.item_id === id ? l.other_item_id : l.other_item_id === id ? l.item_id : null
      return other !== null && rootOf(other, byId) === p.primary_item_id
    }) : []
    const settled = pair.some(l => l.kind === 'contradicts' || !!l.dad_resolution)
    const similar = !settled && (pair.some(l => l.kind === 'overlaps') || sounds(what, p.title) || sounds(what, p.what ?? ''))
    return similar ? [{ practiceId: r.practice_id, title: p.title, itemId: p.primary_item_id }] : []
  })
}

/** The habit a swap takes out. With room in the stack nothing is taken out, whatever an old page asked for. */
const leavingOf = (stack: StackHabit[], swapOut: string | undefined, cfg: PracticeConfig) => (stack.length >= cfg.stackCap ? swapOut : undefined)

const askCovered = (covers: Cover[]): ActionResult => ({
  ok: false, code: 'covered', covers, message: `This looks like ${covers.map(c => `"${c.title}"`).join(' and ')}, already in your stack.`,
})
const ruledOut = (raw: string): ActionResult => refused(`Not added: "${constraintLabel(raw)}" is on your "doesn't work for me" list.`)

const askSwap = (out: StackHabit | undefined, cfg: PracticeConfig): ActionResult => ({
  ok: false, code: 'swap_required', message: `Your stack is full at ${cfg.stackCap}. Swap one out, or add this without swapping.`,
  ...(out ? { suggestOut: { practiceId: out.practiceId, title: out.title } } : {}),
})

export const HABIT_MAX = 120
const oneLine = (s: string) => s.trim().replace(/\s+/g, ' ')

/**
 * A habit he typed himself (FOR-532): no link, no model. It is filed the way
 * pasted text is (a source and an item), then goes through tryItem, so the cap,
 * the swap and the trial are the same rules, and taking it out puts it back in
 * his ideas like any other. Typing the same habit again finds the first one, so
 * its history on the month page carries on.
 */
export async function addHabit(
  db: SupabaseClient, userId: string, typed: string, slot: Slot, howLong?: string, swapOut?: string, cfgOver: Partial<PracticeConfig> = {}, separate = false, over = false,
): Promise<ActionResult> {
  const cfg = config(cfgOver)
  if (!SLOTS.includes(slot)) return refused('Pick a time of day.')
  const title = oneLine(typed)
  if (!title) return refused('Write the habit first.')
  if (title.length > HABIT_MAX) return refused(`Keep it under ${HABIT_MAX} characters.`)
  const how_long = oneLine(howLong ?? '') || null
  const same = title.toLowerCase()

  // Refuse or ask before anything is written, so a "not now" leaves nothing behind.
  const facts = await loadFacts(db)
  if (!facts) return dbFail
  const { stack } = facts
  if (stack.some(h => oneLine(h.title).toLowerCase() === same)) return refused('That habit is already in your stack.')

  // "habit:" keeps this apart from the same words pasted as a source to read.
  const hash = await contentHash(`habit:${same}`)
  const findSource = async () => db.from('practice_sources').select('id').eq('user_id', userId).eq('content_hash', hash).maybeSingle()
  const found = await findSource()
  if (found.error) return dbFail
  const known = (found.data as { id: string } | null)?.id
  const covers = separate ? [] : coveredBy(facts, facts.library.find(i => i.sourceId === known)?.id ?? null, title, leavingOf(stack, over ? undefined : swapOut, cfg))
  if (covers.length) return askCovered(covers)
  const no = hitConstraint(facts.constraints, title, slot)
  if (no) return ruledOut(no)
  if (!over && stack.length >= cfg.stackCap && !stack.some(h => h.practiceId === swapOut)) return askSwap(swappable(stack, new Date(), cfg)[0], cfg)

  let sourceId = known
  if (!sourceId) {
    const ins = await db.from('practice_sources').insert({ user_id: userId, content_hash: hash, source_type: 'text', title, read_state: 'full' }).select('id').single()
    // Two taps at once: the unique index refuses the second, which uses the first's.
    sourceId = ins.error ? (ins.error.code === '23505' ? ((await findSource()).data as { id: string } | null)?.id : undefined) : (ins.data as { id: string }).id
    if (!sourceId) return dbFail
  }
  const findItem = async () => db.from('practice_items').select('id, status').eq('source_id', sourceId).maybeSingle()
  const prior = await findItem()
  if (prior.error) return dbFail
  let item = prior.data as { id: string; status: Status } | null
  if (!item) {
    const ins = await db.from('practice_items').insert({
      user_id: userId, source_id: sourceId, title, practice_what: title, practice_how_long: how_long,
    }).select('id, status').single()
    item = (ins.error ? (ins.error.code === '23505' ? (await findItem()).data : null) : ins.data) as { id: string; status: Status } | null
    if (!item) return dbFail
  } else {
    // Dropped or combined before: typing it again brings it back.
    if (item.status === 'dropped' || item.status === 'merged') {
      const back = await setItemStatus(db, userId, item.id, 'inbox')
      if (!back.ok) return back
    }
  }
  // What he typed this time is what the habit says now. tryItem writes it with
  // the status, once the habit is in the stack: another tab that loses that race
  // changes nothing, and a write that fails is not passed over on the next try.
  return tryItem(db, userId, item.id, slot, swapOut, cfgOver, separate, { title, how_long }, over)
}

/** Put an inbox item's practice in the stack. When it is full: swapping out the one the dad chose, or past the cap when he chose that (`over`, FOR-569). */
export async function tryItem(
  db: SupabaseClient, userId: string, id: string, slot: Slot, swapOut?: string, cfgOver: Partial<PracticeConfig> = {}, separate = false,
  typed?: { title: string; how_long: string | null }, over = false,
): Promise<ActionResult> {
  const cfg = config(cfgOver)
  if (!SLOTS.includes(slot)) return refused('Pick a time of day.')
  const item = await loadItem(db, id)
  if (!item) return { ok: false, code: 'not_found', message: 'That item is gone.' }
  if (typed) Object.assign(item, { title: typed.title, practice_what: typed.title, practice_how_long: typed.how_long })
  const rs = item.practice_sources?.read_state ?? 'unreadable'
  const t = canTransition(item.status, 'trying', 'dad', rs)
  if (!t.ok) return refused(t.reason ?? 'not allowed')
  if (!item.practice_what) return refused('This item has no practice to try.')

  // One practice per item: reuse it if he tried this before.
  const { data: existing } = await db.from('practice_practices').select('id').eq('primary_item_id', id).limit(1)
  let practiceId: string | undefined = existing?.[0]?.id
  const title = item.title ?? item.practice_what.slice(0, 80)

  const facts = await loadFacts(db)
  if (!facts) return dbFail
  const { rows: stackRows, stack, links } = facts
  const leaving = leavingOf(stack, over ? undefined : swapOut, cfg)
  const covers = coveredBy(facts, id, item.practice_what, leaving)

  // Does it contradict a habit he kept, and did he not choose this one? (spec 4.4, 5.2)
  const keptItems = stackRows.filter(r => r.practice_practices?.status === 'kept' && r.practice_id !== leaving).map(r => r.practice_practices?.primary_item_id)
  const contradictsKept = links.some(l => l.kind === 'contradicts' &&
    ((l.item_id === id && keptItems.includes(l.other_item_id) && (!l.dad_resolution || l.dad_resolution === 'keep_mine')) ||
      (l.other_item_id === id && keptItems.includes(l.item_id) && (!l.dad_resolution || l.dad_resolution === 'switch'))))
  const no = hitConstraint(facts.constraints, [title, item.practice_what, item.practice_when].join(' '), slot)

  const decision = tryAdd(stack, {
    practiceId: practiceId ?? `new:${id}`, title, slot, sources: counts(id, facts.library).sources, dadAsked: true, fitsWindow: true,
    contradictsKept, coveredBy: separate ? null : covers[0]?.practiceId ?? null, minutes: minutesOf(item.practice_how_long), hitsConstraint: no !== null,
  }, cfg, new Date(), over)

  if (decision.kind === 'merge') return askCovered(covers)
  if (decision.kind === 'refused') return no ? ruledOut(no) : refused(`Not added: ${decision.reason}.`)
  let swapped: { stackId: string; practiceId: string; practiceStatus: string; itemId: string | null; itemStatus: Status | null } | null = null
  if (decision.kind === 'swap_required') {
    const out = swapOut && stack.find(h => h.practiceId === swapOut)
    if (!out) {
      return askSwap(stack.find(h => h.practiceId === decision.suggestOut), cfg)
    }
    const row = stackRows.find(r => r.practice_id === out.practiceId)!
    const outItem = row.practice_practices?.primary_item_id ? await loadItem(db, row.practice_practices.primary_item_id) : null
    swapped = { stackId: row.id, practiceId: out.practiceId, practiceStatus: row.practice_practices?.status ?? 'trying', itemId: outItem?.id ?? null, itemStatus: outItem?.status ?? null }
  }

  // The practice first: nothing in the stack changes until it exists. Two taps
  // at once: a unique index keeps one practice per item, and the loser reuses it.
  if (!practiceId) {
    const ins = await db.from('practice_practices').insert({
      user_id: userId, title, what: item.practice_what, when: item.practice_when, how_long: item.practice_how_long, primary_item_id: id,
    }).select('id').single()
    if (ins.error) {
      if (ins.error.code !== '23505') return dbFail
      const { data: again } = await db.from('practice_practices').select('id').eq('primary_item_id', id).limit(1)
      if (!again?.[0]?.id) return dbFail
      practiceId = again[0].id as string
    } else {
      practiceId = ins.data.id as string
      await db.from('practice_practice_items').insert({ practice_id: practiceId, item_id: id, user_id: userId })
    }
  }

  // A swap takes the old habit out, then puts the new one in; if the new one
  // cannot go in, the old one is put back as it was.
  if (swapped) {
    const r = await removeHabit(db, userId, swapped.practiceId, false, 'swap_out')
    if (!r.ok) return r
  }
  // Past the cap already, a swap still lands past it. The database takes a 6th
  // only from a row that says so.
  const past = over || stack.length - (swapped ? 1 : 0) >= cfg.stackCap ? { over_cap: true } : {}
  const putBack = async () => {
    if (!swapped) return
    await db.from('practice_stack').update({ removed_at: null, ...past }).eq('id', swapped.stackId)
    await db.from('practice_practices').update({ status: swapped.practiceStatus }).eq('id', swapped.practiceId)
    if (swapped.itemId && swapped.itemStatus) await db.from('practice_items').update({ status: swapped.itemStatus }).eq('id', swapped.itemId)
  }

  const add = await db.from('practice_stack').insert({ user_id: userId, practice_id: practiceId, slot, position: stack.length, ...past }).select('id').single()
  if (add.error) {
    await putBack()
    return add.error.code === '23514' ? refused(`Your stack already holds ${cfg.stackCap}.`)
      : add.error.code === '23505' ? refused('That habit is already in your stack.') : dbFail
  }
  // The habit takes its words from the idea every time it goes in, so what a
  // failed add left on it does not outlive the next one.
  const okPractice = changed(await db.from('practice_practices').update({
    status: 'trying', started_trying_at: new Date().toISOString(), title, what: item.practice_what, how_long: item.practice_how_long,
  }).eq('id', practiceId).select('id'))
  const okItem = okPractice && changed(await db.from('practice_items').update({
    status: 'trying', ...(typed ? { title, practice_what: title, practice_how_long: typed.how_long } : {}),
  }).eq('id', id).eq('status', 'inbox').select('id'))
  if (!okPractice || !okItem) {
    // Half an add is worse than none: take the new row out and restore the old.
    await db.from('practice_stack').update({ removed_at: new Date().toISOString() }).eq('id', (add.data as { id: string }).id)
    await putBack()
    return okPractice ? refused('That item changed while you were adding it. Try again.') : dbFail
  }
  await db.from('practice_stack_events').insert({ user_id: userId, practice_id: practiceId, kind: 'add', actor: 'dad' })
  // He said they are different: that settles each pair, so it is not asked again.
  // An idea filed into one of those habits is part of it, so its pair is settled too.
  if (separate) {
    const byId = new Map(facts.library.map(i => [i.id, i]))
    for (const c of covers) {
      if (!c.itemId) continue
      await settleDifferent(db, userId, id, c.itemId)
      const parts = links.filter(l => l.kind === 'overlaps' && !l.dad_resolution).flatMap(l => (l.item_id === id ? [l.other_item_id] : l.other_item_id === id ? [l.item_id] : []))
      for (const p of parts) if (p !== c.itemId && rootOf(p, byId) === c.itemId) await settleDifferent(db, userId, id, p)
    }
  }
  return { ok: true, message: `Added to your ${SLOT_LABEL[slot]} habits for a ${cfg.trialDays}-day trial.` }
}

/** Take a habit out of the stack. Its item goes back to the inbox unless he dropped it. */
export async function removeHabit(
  db: SupabaseClient, userId: string, practiceId: string, drop: boolean, kind: 'remove' | 'swap_out' = 'remove',
): Promise<ActionResult> {
  const { data: row } = await db.from('practice_stack').select('id').eq('practice_id', practiceId).is('removed_at', null).maybeSingle()
  if (!row) return { ok: false, code: 'not_found', message: 'That habit isn\'t in your stack.' }
  // Only one of two requests can take it out: the second finds it already gone,
  // so two swaps of the same habit cannot both put a new one in.
  const out = await db.from('practice_stack').update({ removed_at: new Date().toISOString() }).eq('id', (row as { id: string }).id).is('removed_at', null).select('id')
  if (out.error) return dbFail
  if (!out.data?.length) return { ok: false, code: 'not_found', message: 'That habit isn\'t in your stack.' }
  const next = statusAfterRemoval(drop)
  if ((await db.from('practice_practices').update({ status: drop ? 'dropped' : 'candidate' }).eq('id', practiceId)).error) return dbFail
  const { data: p } = await db.from('practice_practices').select('primary_item_id').eq('id', practiceId).maybeSingle()
  const itemId = (p as { primary_item_id: string | null } | null)?.primary_item_id
  if (itemId) {
    const item = await loadItem(db, itemId)
    if (item && item.status !== next && canTransition(item.status, next, 'dad', item.practice_sources?.read_state ?? 'full').ok) {
      if ((await db.from('practice_items').update({ status: next }).eq('id', itemId)).error) return dbFail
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

/** The dad's answer to his Sunday review's one question. Only the answer changes (a trigger holds that too). */
export async function answerReview(db: SupabaseClient, reviewId: string, answer: string): Promise<ActionResult> {
  const a = answer.trim()
  if (!a) return refused('Write an answer first.')
  if (a.length > 1000) return refused('Keep the answer under 1,000 characters.')
  if (!changed(await db.from('practice_reviews').update({ answer: a }).eq('id', reviewId).select('id'))) {
    return { ok: false, code: 'not_found', message: 'That review is gone.' }
  }
  return { ok: true, message: 'Thanks. That goes into next week.' }
}

/** "Keep both" on a similar-items note: the pair is a resolved overlap and is never offered again. */
export async function keepBoth(db: SupabaseClient, id: string, other: string): Promise<ActionResult> {
  if (id === other) return refused('Pick the similar item.')
  const { data, error } = await db.from('practice_item_links').update({ dad_resolution: 'keep_both' })
    .eq('kind', 'overlaps').is('dad_resolution', null)
    .or(`and(item_id.eq.${id},other_item_id.eq.${other}),and(item_id.eq.${other},other_item_id.eq.${id})`)
    .select('id')
  if (error) return dbFail
  if (!data?.length) return refused('Those two are not marked as similar.')
  return { ok: true, message: 'Kept both. You won\'t be asked about these two again.' }
}

const pairFilter = (a: string, b: string) => `and(item_id.eq.${a},other_item_id.eq.${b}),and(item_id.eq.${b},other_item_id.eq.${a})`

async function settleDifferent(db: SupabaseClient, userId: string, id: string, other: string): Promise<void> {
  const { data } = await db.from('practice_item_links').update({ dad_resolution: 'keep_both' }).eq('kind', 'overlaps').or(pairFilter(id, other)).select('id')
  if (!data?.length) await db.from('practice_item_links').insert({ user_id: userId, item_id: id, other_item_id: other, kind: 'overlaps', reason: 'You said these are different.', dad_resolution: 'keep_both' })
}

export const NOTE_MAX = 300

/**
 * His answer to two ideas that disagree (FOR-419; spec 4.4): keep one of them,
 * or both with a note. The answer is stored on the pair, which clears the flag
 * for good. No status and no habit changes by itself.
 */
export async function answerContradiction(db: SupabaseClient, id: string, other: string, keep: string, note?: string): Promise<ActionResult> {
  if (id === other || (keep !== 'both' && keep !== id && keep !== other)) return refused('Pick one of the two, or both.')
  const words = oneLine(note ?? '')
  if (words.length > NOTE_MAX) return refused(`Keep the note under ${NOTE_MAX} characters.`)
  const read = await db.from('practice_item_links').select('id, item_id, dad_resolution').eq('kind', 'contradicts').or(pairFilter(id, other)).maybeSingle()
  if (read.error) return dbFail
  const link = read.data as { id: string; item_id: string; dad_resolution: string | null } | null
  if (!link) return refused('Those two are not marked as disagreeing.')
  // The link runs from the newer idea to the one he had: "switch" takes the newer.
  const dad_resolution = keep === 'both' ? 'keep_both' : keep === link.item_id ? 'switch' : 'keep_mine'
  const put = await db.from('practice_item_links').update({ dad_resolution, dad_note: words || null }).eq('id', link.id).is('dad_resolution', null).select('id')
  if (put.error) return dbFail
  if (!changed(put)) return refused('You already answered this one.')
  return { ok: true, message: 'Saved. You won\'t be asked about these two again.' }
}

/** A change he made himself counts as practicing, not collecting (spec 4.6). Never fails the change it records. */
export async function noteChange(db: SupabaseClient, userId: string, refId: string | null): Promise<void> {
  const { error } = await db.from('practice_checkins').insert({ user_id: userId, kind: 'status_change', ref_id: refId })
  if (error) console.error('practice status_change not recorded', error.code)
}
