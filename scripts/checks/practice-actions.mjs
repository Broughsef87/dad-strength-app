// Daily Practice actions (FOR-418, FOR-420): the dad's library and stack
// actions run against an in-memory database that refuses a 6th live habit the
// way the real trigger does. Runs the code; no network, no model.
// Its own file, so reverting the feature does not take the check with it.
const P = '../../src/lib/practice/'
const { setItemStatus, tryItem, removeHabit, minutesOf } = await import(P + 'actions.ts')

let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }
const UID = 'u1'
let seq = 0

function fakeDb(state, { capTrigger = true } = {}) {
  const join = (table, row, cols) => {
    const out = { ...row }
    if (table === 'practice_items' && cols.includes('practice_sources(')) out.practice_sources = { read_state: state.practice_sources.find(s => s.id === row.source_id)?.read_state }
    if (table === 'practice_stack' && cols.includes('practice_practices(')) out.practice_practices = state.practice_practices.find(p => p.id === row.practice_id) ?? null
    return out
  }
  return {
    from(table) {
      state[table] ??= []
      const filters = []
      let op = 'select', payload = null, cols = '*', single = false, maybe = false, lim = Infinity
      const run = () => {
        const rows = state[table]
        if (op === 'insert') {
          const list = (Array.isArray(payload) ? payload : [payload]).map(r => ({ id: `${table.slice(9, 13)}-${++seq}`, added_at: new Date(seq * 1000).toISOString(), removed_at: null, ...r }))
          if (capTrigger && table === 'practice_stack' && rows.filter(o => o.user_id === UID && !o.removed_at).length + list.length > 5)
            return { data: null, error: { code: '23514', message: 'stack cap' } }
          rows.push(...list)
          const d = list.map(r => join(table, r, cols))
          return { data: single ? d[0] : d, error: null }
        }
        const hit = rows.filter(r => filters.every(f => f(r)))
        if (op === 'update') { hit.forEach(r => Object.assign(r, payload)); return { data: null, error: null } }
        const d = hit.slice(0, lim).map(r => join(table, r, cols))
        if (maybe) return { data: d[0] ?? null, error: null }
        return { data: single ? d[0] ?? null : d, error: single && !d[0] ? { message: 'none' } : null }
      }
      const b = {
        select(c = '*') { cols = c; return b },
        insert(p) { op = 'insert'; payload = p; return b },
        update(p) { op = 'update'; payload = p; return b },
        eq(k, v) { filters.push(r => r[k] === v); return b },
        is(k, v) { filters.push(r => (r[k] ?? null) === v); return b },
        limit(n) { lim = n; return b },
        single() { single = true; return b },
        maybeSingle() { maybe = true; return b },
        then(res, rej) { return Promise.resolve(run()).then(res, rej) },
      }
      return b
    },
  }
}

/** A library with n read inbox items that each carry a practice, plus one unread item. */
function library(n) {
  const s = { practice_sources: [], practice_items: [], practice_item_links: [], practice_practices: [], practice_practice_items: [], practice_stack: [], practice_stack_events: [] }
  for (let i = 1; i <= n; i++) {
    s.practice_sources.push({ id: `s${i}`, user_id: UID, read_state: 'full' })
    s.practice_items.push({ id: `i${i}`, user_id: UID, source_id: `s${i}`, title: `Item ${i}`, status: 'inbox', merged_into: null, core_ideas: ['idea'],
      practice_what: `Practice ${i}`, practice_when: 'after dinner', practice_how_long: '5 minutes' })
  }
  s.practice_sources.push({ id: 'su', user_id: UID, read_state: 'unreadable' })
  s.practice_items.push({ id: 'iu', user_id: UID, source_id: 'su', title: null, status: 'inbox', merged_into: null, core_ideas: [], practice_what: null, practice_when: null, practice_how_long: null })
  return s
}
const item = (s, id) => s.practice_items.find(i => i.id === id)
const live = (s) => s.practice_stack.filter(r => !r.removed_at)
const practiceOf = (s, itemId) => s.practice_practices.find(p => p.primary_item_id === itemId)

// ── minutes ────────────────────────────────────────────────────────────────
ok('minutes: "10 minutes" is 10', minutesOf('10 minutes') === 10)
ok('minutes: "1 hour" is 60, "1.5 hrs" is 90', minutesOf('1 hour') === 60 && minutesOf('1.5 hrs') === 90)
ok('minutes: "5 min" is 5, unclear or empty is 0', minutesOf('5 min') === 5 && minutesOf('a while') === 0 && minutesOf(null) === 0)

// ── try it ─────────────────────────────────────────────────────────────────
{
  const s = library(7), db = fakeDb(s)
  const r = await tryItem(db, UID, 'i1', 'morning')
  ok('try: an inbox item with a practice goes into the stack', r.ok && live(s).length === 1 && live(s)[0].slot === 'morning')
  ok('try: the item and its practice read trying', item(s, 'i1').status === 'trying' && practiceOf(s, 'i1')?.status === 'trying' && !!practiceOf(s, 'i1')?.started_trying_at)
  ok('try: the practice is linked to its item and an add event is written', s.practice_practice_items.length === 1 && s.practice_stack_events.some(e => e.kind === 'add' && e.actor === 'dad'))
  ok('try: the reply names the slot and the trial length', /morning habits for a \d+-day trial/.test(r.message))

  const again = await tryItem(db, UID, 'i1', 'evening')
  ok('try: an item already trying is refused, stack unchanged', !again.ok && again.code === 'refused' && live(s).length === 1)
  const unread = await tryItem(db, UID, 'iu', 'morning')
  ok('try: an unread item has nothing to try', !unread.ok && unread.code === 'refused' && live(s).length === 1)
  const badSlot = await tryItem(db, UID, 'i2', 'midnight')
  ok('try: an unknown slot is refused', !badSlot.ok && item(s, 'i2').status === 'inbox')
  const gone = await tryItem(db, UID, 'nope', 'morning')
  ok('try: a missing item is not_found', !gone.ok && gone.code === 'not_found')

  for (const id of ['i2', 'i3', 'i4', 'i5']) await tryItem(db, UID, id, 'evening')
  ok('try: five habits fit', live(s).length === 5)

  const full = await tryItem(db, UID, 'i6', 'morning')
  ok('cap: a 6th asks for a swap and names one to take out', !full.ok && full.code === 'swap_required' && !!full.suggestOut?.practiceId && live(s).length === 5 && item(s, 'i6').status === 'inbox')

  const outId = practiceOf(s, 'i3').id
  const swapped = await tryItem(db, UID, 'i6', 'morning', outId)
  ok('swap: the chosen habit leaves, the new one joins, still five', swapped.ok && live(s).length === 5 && !live(s).some(r => r.practice_id === outId) && item(s, 'i6').status === 'trying')
  ok('swap: the habit taken out goes back to the inbox, with a swap_out event', item(s, 'i3').status === 'inbox' && s.practice_stack_events.some(e => e.kind === 'swap_out' && e.practice_id === outId))
  const bogus = await tryItem(db, UID, 'i7', 'morning', 'not-in-stack')
  ok('swap: a swap target not in the stack asks again instead of swapping', !bogus.ok && bogus.code === 'swap_required' && live(s).length === 5)

  const retry = await tryItem(db, UID, 'i3', 'evening', practiceOf(s, 'i6').id)
  ok('retry: trying an item again reuses its practice', retry.ok && s.practice_practices.filter(p => p.primary_item_id === 'i3').length === 1)
}

{ // The database cap holds even when the code's view of the stack is wrong.
  const s = library(6), db = fakeDb(s)
  for (const id of ['i1', 'i2', 'i3', 'i4', 'i5']) await tryItem(db, UID, id, 'morning')
  // A stale reader sees an empty stack; the insert must still be refused by the cap.
  const staleDb = { from(t) { const q = db.from(t); if (t !== 'practice_stack') return q; const sel = q.select.bind(q); q.select = (c) => { const r = sel(c); return c && c.includes('practice_practices(') ? { is: async () => ({ data: [], error: null }) } : r }; return q } }
  const r = await tryItem(staleDb, UID, 'i6', 'evening')
  ok('cap: the database refuses a 6th habit the code missed (23514 → refused)', !r.ok && r.code === 'refused' && live(s).length === 5 && item(s, 'i6').status === 'inbox')
}

{ // A habit he kept blocks one that contradicts it.
  const s = library(3), db = fakeDb(s)
  await tryItem(db, UID, 'i1', 'morning')
  await setItemStatus(db, UID, 'i1', 'kept')
  s.practice_item_links.push({ item_id: 'i2', other_item_id: 'i1', kind: 'contradicts' })
  const r = await tryItem(db, UID, 'i2', 'evening')
  ok('contradiction: an item that contradicts a kept habit is refused', !r.ok && /contradicts a habit you kept/.test(r.message) && live(s).length === 1)
  const fine = await tryItem(db, UID, 'i3', 'evening')
  ok('contradiction: an unrelated item still goes in', fine.ok && live(s).length === 2)
}

// ── take out, drop ─────────────────────────────────────────────────────────
{
  const s = library(3), db = fakeDb(s)
  await tryItem(db, UID, 'i1', 'morning'); await tryItem(db, UID, 'i2', 'morning')
  const out = await removeHabit(db, UID, practiceOf(s, 'i1').id, false)
  ok('take out: habit leaves the stack, item back to inbox, practice a candidate', out.ok && live(s).length === 1 && item(s, 'i1').status === 'inbox' && practiceOf(s, 'i1').status === 'candidate')
  const drop = await removeHabit(db, UID, practiceOf(s, 'i2').id, true)
  ok('drop: habit leaves the stack, item and practice dropped', drop.ok && live(s).length === 0 && item(s, 'i2').status === 'dropped' && practiceOf(s, 'i2').status === 'dropped')
  ok('take out and drop each write a remove event', s.practice_stack_events.filter(e => e.kind === 'remove').length === 2)
  const twice = await removeHabit(db, UID, practiceOf(s, 'i2').id, true)
  ok('take out: a habit not in the stack is not_found', !twice.ok && twice.code === 'not_found')
}

// ── library status ─────────────────────────────────────────────────────────
{
  const s = library(4), db = fakeDb(s)
  const viaStatus = await setItemStatus(db, UID, 'i1', 'trying')
  ok('status: "trying" is refused here, it goes through try it', !viaStatus.ok && item(s, 'i1').status === 'inbox')

  await tryItem(db, UID, 'i1', 'morning')
  const keep = await setItemStatus(db, UID, 'i1', 'kept')
  ok('keep: a trying item is kept and stays in the stack', keep.ok && item(s, 'i1').status === 'kept' && practiceOf(s, 'i1').status === 'kept' && live(s).length === 1)
  const dropKept = await setItemStatus(db, UID, 'i1', 'dropped')
  ok('drop a kept item: it leaves the stack and reads dropped', dropKept.ok && item(s, 'i1').status === 'dropped' && live(s).length === 0)
  const restore = await setItemStatus(db, UID, 'i1', 'inbox')
  ok('restore: a dropped item goes back to the inbox', restore.ok && item(s, 'i1').status === 'inbox')

  await tryItem(db, UID, 'i2', 'evening')
  const park = await setItemStatus(db, UID, 'i2', 'inbox')
  ok('park: moving a trying item to inbox takes its habit out', park.ok && item(s, 'i2').status === 'inbox' && live(s).length === 0)

  const noTarget = await setItemStatus(db, UID, 'i3', 'merged')
  ok('merge: needs a target', !noTarget.ok && item(s, 'i3').status === 'inbox')
  const self = await setItemStatus(db, UID, 'i3', 'merged', 'i3')
  ok('merge: not into itself', !self.ok && item(s, 'i3').status === 'inbox')
  s.practice_item_links.push({ item_id: 'i3', other_item_id: 'i4', kind: 'overlaps', confidence: 'medium' })
  const merge = await setItemStatus(db, UID, 'i3', 'merged', 'i4')
  ok('merge: the dad accepts an overlap; item points at its target and the link becomes merged_into',
    merge.ok && item(s, 'i3').status === 'merged' && item(s, 'i3').merged_into === 'i4' && s.practice_item_links[0].kind === 'merged_into')
  const chain = await setItemStatus(db, UID, 'i4', 'merged', 'i3')
  ok('merge: nothing merges into an item that is itself merged', !chain.ok && item(s, 'i4').status === 'inbox')
  const undo = await setItemStatus(db, UID, 'i3', 'inbox')
  ok('undo merge: back to the inbox with no target', undo.ok && item(s, 'i3').status === 'inbox' && item(s, 'i3').merged_into === null)
  const unreadMerge = await setItemStatus(db, UID, 'iu', 'merged', 'i4')
  ok('merge: an unread item is never merged', !unreadMerge.ok && item(s, 'iu').status === 'inbox')
}

console.log(`practice-actions: ${checks - fails}/${checks} checks passed — try, swap at the cap, take out, drop, keep, merge and undo, each through the plain-code rules`)
process.exit(fails ? 1 : 0)
