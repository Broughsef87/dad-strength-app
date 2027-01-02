// Add a habit (FOR-532): a habit he types goes straight into his stack, through
// the same rules as "try". Runs addHabit against an in-memory database that
// holds the unique indexes and the 5-habit cap the real one does. No network,
// no model. Its own file, so reverting the feature does not take the check too.
import { readFileSync } from 'node:fs'
const { addHabit, removeHabit, setItemStatus, HABIT_MAX } = await import('../../src/lib/practice/actions.ts')

let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }
const UID = 'u1'
let seq = 0

const UNIQUE = {
  practice_sources: (a, b) => a.content_hash && a.content_hash === b.content_hash,
  practice_items: (a, b) => a.source_id === b.source_id,
  practice_practices: (a, b) => a.primary_item_id && a.primary_item_id === b.primary_item_id,
  practice_stack: (a, b) => a.practice_id === b.practice_id && !a.removed_at && !b.removed_at,
}
function fakeDb(state, fail = {}) {
  const join = (t, row, cols) => ({
    ...row,
    ...(t === 'practice_items' && cols.includes('practice_sources(') ? { practice_sources: state.practice_sources.find(s => s.id === row.source_id) } : {}),
    ...(t === 'practice_stack' && cols.includes('practice_practices(') ? { practice_practices: state.practice_practices.find(p => p.id === row.practice_id) } : {}),
  })
  return { from(t) {
    const rows = state[t] ??= []
    const f = []
    let op = 'select', payload, cols = '', one = false
    const run = () => {
      if (fail[t] === op) return { data: null, error: { code: '57014' } }
      if (op === 'insert') {
        const r = { id: `${t}-${++seq}`, status: t === 'practice_items' ? 'inbox' : 'candidate', merged_into: null, core_ideas: [], added_at: new Date(seq * 1000).toISOString(), removed_at: null, ...payload }
        if (UNIQUE[t] && rows.some(x => UNIQUE[t](x, r))) return { data: null, error: { code: '23505' } }
        if (t === 'practice_stack' && rows.filter(x => !x.removed_at).length >= 5 && !(Array.isArray(payload) ? payload : [payload]).every(x => x.over_cap)) return { data: null, error: { code: '23514' } }
        rows.push(r)
        return { data: one ? r : [r], error: null }
      }
      const hit = rows.filter(r => f.every(x => x(r)))
      if (op === 'update') { hit.forEach(r => Object.assign(r, payload)); return { data: hit.map(r => ({ id: r.id })), error: null } }
      const d = hit.map(r => join(t, r, cols))
      return { data: one ? d[0] ?? null : d, error: null }
    }
    const b = {
      select(c = '') { cols = c; return b }, insert(p) { op = 'insert'; payload = p; return b }, update(p) { op = 'update'; payload = p; return b },
      eq(k, v) { f.push(r => r[k] === v); return b }, gte(k, v) { f.push(r => r[k] >= v); return b }, in(k, v) { f.push(r => v.includes(r[k])); return b }, is(k, v) { f.push(r => (r[k] ?? null) === v); return b }, or() { f.push(() => false); return b },
      limit() { return b }, single() { one = true; return b }, maybeSingle() { one = true; return b },
      then(a, z) { return Promise.resolve().then(run).then(a, z) },
    }
    return b
  } }
}
const fresh = () => ({ practice_sources: [], practice_items: [], practice_practices: [], practice_stack: [], practice_stack_events: [], practice_item_links: [], practice_practice_items: [] })
const live = s => s.practice_stack.filter(r => !r.removed_at)
const pid = (s, title) => s.practice_practices.find(p => p.title === title)?.id

{
  const s = fresh(), db = fakeDb(s)
  const r = await addHabit(db, UID, '  Read   10 pages ', 'evening', ' 10 minutes ')
  ok('add: one live habit in the slot he picked, tidied to one line', r.ok && live(s).length === 1 && live(s)[0].slot === 'evening' && s.practice_practices[0].title === 'Read 10 pages')
  ok('add: it is a trial like any other', s.practice_practices[0].status === 'trying' && !!s.practice_practices[0].started_trying_at && s.practice_items[0].status === 'trying' && /7-day trial/.test(r.message))
  ok('add: it is filed as a read text source, with its length', s.practice_sources[0].source_type === 'text' && s.practice_sources[0].read_state === 'full' && s.practice_practices[0].how_long === '10 minutes')
  const twice = await addHabit(db, UID, 'read 10 PAGES', 'morning')
  ok('add: the same habit again is refused, nothing doubled', !twice.ok && twice.code === 'refused' && /already/.test(twice.message) && live(s).length === 1 && s.practice_items.length === 1)

  const id = pid(s, 'Read 10 pages')
  await removeHabit(db, UID, id, true)
  const back = await addHabit(db, UID, 'read 10 pages', 'night')
  ok('add: one he stopped comes back as the same habit, so its history carries on', back.ok && live(s).length === 1 && live(s)[0].practice_id === id && live(s)[0].slot === 'night' && s.practice_items.length === 1)
  ok('add: it says what he typed this time', s.practice_practices[0].title === 'read 10 pages' && s.practice_practices[0].how_long === null)
  await removeHabit(db, UID, id, false)
  ok('take out: a typed habit goes back to his ideas and can be tried again', s.practice_items[0].status === 'inbox' && (await addHabit(db, UID, 'read 10 pages', 'work')).ok)
}
{
  const s = fresh(), db = fakeDb(s)
  for (const n of ['a', 'b', 'c', 'd', 'e']) await addHabit(db, UID, n, 'morning')
  ok('cap: five fit', live(s).length === 5)
  const full = await addHabit(db, UID, 'f', 'morning')
  ok('cap: a sixth asks which one comes out, and writes nothing', !full.ok && full.code === 'swap_required' && !!full.suggestOut?.practiceId && s.practice_items.length === 5 && s.practice_sources.length === 5)
  const bogus = await addHabit(db, UID, 'f', 'morning', undefined, 'not-his')
  ok('swap: a habit not in the stack is not a swap', !bogus.ok && bogus.code === 'swap_required' && live(s).length === 5)
  const c = pid(s, 'c')
  const r = await addHabit(db, UID, 'f', 'evening', undefined, c)
  ok('swap: the one he chose leaves for his ideas, the new one is in, still five', r.ok && live(s).length === 5 && !live(s).some(x => x.practice_id === c) && s.practice_items.find(i => i.title === 'c').status === 'inbox')
  const over = await addHabit(db, UID, 'past five', 'night', undefined, undefined, {}, false, true)
  ok('over: he can add it without swapping, and all six are in (FOR-569)', over.ok && live(s).length === 6 && live(s).some(x => x.over_cap && x.slot === 'night'))
}
{
  const s = fresh(), db = fakeDb(s)
  ok('refused: blank, too long, and a time that is not a slot', !(await addHabit(db, UID, '   ', 'morning')).ok && !(await addHabit(db, UID, 'x'.repeat(HABIT_MAX + 1), 'morning')).ok && !(await addHabit(db, UID, 'x', 'noon')).ok && s.practice_sources.length === 0)
  const broken = await addHabit(fakeDb(s, { practice_items: 'insert' }), UID, 'walk', 'morning')
  ok('a failed save says so', !broken.ok && broken.code === 'db' && live(s).length === 0)
  ok('and the next try finishes it', (await addHabit(db, UID, 'walk', 'morning')).ok && s.practice_sources.length === 1 && live(s).length === 1)
  await Promise.all([addHabit(db, UID, 'stretch', 'morning'), addHabit(db, UID, 'stretch', 'morning')])
  ok('two taps at once: one habit', s.practice_practices.filter(p => p.title === 'stretch').length === 1 && live(s).length === 2)
  const m = s.practice_items.find(i => i.title === 'walk')
  await setItemStatus(db, UID, m.id, 'inbox')
  Object.assign(m, { status: 'merged', merged_into: s.practice_items.find(i => i.title === 'stretch').id })
  ok('one he had combined comes back on its own', (await addHabit(db, UID, 'walk', 'morning')).ok && m.status === 'trying' && m.merged_into === null)
}

{
  // A second tab read an empty stack, then the first tab's add finished.
  const s = fresh(), db = fakeDb(s)
  await addHabit(db, UID, 'walk', 'morning', '20 minutes')
  let stale = true
  const late = { from: t => { const b = db.from(t); if (t === 'practice_stack' && stale) { stale = false; b.is('id', 'none') } return b } }
  const r = await addHabit(late, UID, 'walk', 'morning', '10 minutes')
  ok('a late add that is refused leaves the first one as he saved it', !r.ok && s.practice_practices[0].how_long === '20 minutes' && s.practice_items[0].practice_how_long === '20 minutes' && live(s).length === 1)
}

{
  // Two tabs bring back a stopped habit at once; the other one lands just before this tab's stack row.
  const s = fresh(), db = fakeDb(s)
  await addHabit(db, UID, 'walk', 'morning', '20 minutes')
  await removeHabit(db, UID, pid(s, 'walk'), false)
  let other = null
  const late = { from(t) {
    const b = db.from(t), insert = b.insert
    if (t === 'practice_stack') b.insert = p => {
      insert(p); const then = b.then
      b.then = (res, rej) => (other ??= addHabit(db, UID, 'walk', 'morning', '30 minutes')).then(() => then(res, rej))
      return b
    }
    return b
  } }
  const lost = await addHabit(late, UID, 'walk', 'morning', '10 minutes')
  ok('two tabs: the other one got in and this one is told so', (await other).ok && !lost.ok && live(s).length === 1)
  ok('the losing tab leaves the length the other one saved', s.practice_practices[0].how_long === '30 minutes')
}

const read = p => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8')
const route = read('app/api/practice/action/route.ts'), form = read('components/AddHabit.tsx')
ok('the action route runs addHabit, behind the pro gate', /b\.action === 'add_habit' \? await addHabit\(supabase, user\.id/.test(route) && route.indexOf('requirePro(supabase') < route.indexOf('await addHabit('))
ok('the form posts there with a slot and his swap choice, and never writes a table itself', /action: 'add_habit', title, slot/.test(form) && /swapOut: out/.test(form) && !/supabase/.test(form))
ok('the form is on the Today card for pro, and on /practice', /\{isPro && <AddHabit /.test(read('components/TodayCard.tsx')) && /<AddHabit /.test(read('app/practice/page.tsx')))

ok('a full stack offers adding without swapping beside the swap, and only that button sends it', /full && <button type="button"[^>]*onClick=\{\(\) => void save\(separate, true\)\}[^>]*>add without swapping</.test(form) && /void save\(separate, false\)/.test(form) && /without \? \{ over: true \} : out/.test(form))
ok('a full stack always re-reads the list he picks from', /setOut\(pick\)\n[^\n]*\n\s*await onAdded\(\)/.test(form))
ok('the form reads the clock when it opens', /const start = [^\n]*setSlot\(nowSlot\(new Date\(\)\.getHours\(\)\)\)/.test(form))
console.log(`add-habit: ${checks - fails}/${checks} checks passed`)
process.exit(fails ? 1 : 0)
