// Merge before you add, "doesn't work for me", swaps that respect a trial, his
// answer to two ideas that disagree, and the two library flags (FOR-420,
// FOR-419). Runs the real actions and the real drop-in against an in-memory
// database. No network, no model. Its own file, so reverting the feature does
// not take the check with it.
const P = '../../src/lib/practice/'
const { tryItem, addHabit, setItemStatus, answerContradiction, noteChange } = await import(P + 'actions.ts')
const { setConstraint, hitConstraint, constraintLabel, CONSTRAINTS_MAX } = await import(P + 'constraints.ts')
const { sounds, habitWords } = await import(P + 'words.ts')
const { dropIn } = await import(P + 'ingest.ts')

let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }
const UID = 'u1', DAY = 86_400_000
const ago = d => new Date(Date.now() - d * DAY).toISOString()
let seq = 0

function fakeDb(state) {
  const join = (t, r, cols) => ({
    ...r,
    ...(t === 'practice_items' && cols.includes('practice_sources(') ? { practice_sources: state.practice_sources.find(s => s.id === r.source_id) } : {}),
    ...(t === 'practice_stack' && cols.includes('practice_practices(') ? { practice_practices: state.practice_practices.find(p => p.id === r.practice_id) } : {}),
  })
  return { from(t) {
    const rows = state[t] ??= [], f = []
    let op = 'select', payload, cols = '', one = false, lim = Infinity
    const run = () => {
      if (op === 'insert') {
        const list = [payload].flat().map(r => ({ id: `${t}-${++seq}`, created_at: new Date().toISOString(), removed_at: null, dad_resolution: null,
          ...(t === 'practice_items' ? { status: 'inbox', merged_into: null, date_added: new Date().toISOString().slice(0, 10) } : {}),
          ...(t === 'practice_stack' ? { added_at: new Date().toISOString() } : {}), ...(t === 'practice_profile' ? { updated_at: 'v0' } : {}), ...r }))
        rows.push(...list)
        const d = list.map(r => join(t, r, cols))
        return { data: one ? d[0] : d, error: null }
      }
      const hit = rows.filter(r => f.every(x => x(r)))
      if (op === 'update') { hit.forEach(r => Object.assign(r, payload)); return { data: one ? hit[0] ?? null : hit.map(r => join(t, r, cols)), error: null } }
      const d = hit.slice(0, lim).map(r => join(t, r, cols))
      return { data: one ? d[0] ?? null : d, error: null }
    }
    const b = {
      select(c = '') { cols = c; return b }, insert(p) { op = 'insert'; payload = p; return b }, upsert(p) { op = 'insert'; payload = p; return b }, update(p) { op = 'update'; payload = p; return b },
      eq(k, v) { f.push(r => r[k] === v); return b }, is(k, v) { f.push(r => (r[k] ?? null) === v); return b }, not(k, _o, v) { f.push(r => (r[k] ?? null) !== v); return b },
      gte(k, v) { f.push(r => r[k] >= v); return b }, in(k, v) { f.push(r => v.includes(r[k])); return b }, contains() { return b },
      or(e) { const alts = [...e.matchAll(/and\(([^)]*)\)/g)].map(m => m[1].split(',').map(c => { const [k, , v] = c.split('.'); return [k, v] })); f.push(r => alts.some(a => a.every(([k, v]) => String(r[k]) === v))); return b },
      order() { return b }, limit(n) { lim = n; return b }, single() { one = true; return b }, maybeSingle() { one = true; return b }, abortSignal() { return b },
      then(a, z) { return Promise.resolve().then(run).then(a, z) },
    }
    return b
  } }
}
const fresh = () => Object.fromEntries(['sources', 'items', 'item_links', 'practices', 'practice_items', 'stack', 'stack_events', 'profile', 'checkins', 'source_text'].map(t => [`practice_${t}`, []]))
/** A library item; with `habit`, also a live habit added `habit.days` ago. */
function add(s, id, what, over = {}, habit) {
  s.practice_sources.push({ id: `s-${id}`, user_id: UID, read_state: 'full' })
  s.practice_items.push({ id, user_id: UID, source_id: `s-${id}`, title: what, creator: null, topic: 'learning', secondary_topics: [], core_ideas: ['idea'], practice_what: what, practice_when: null, practice_how_long: null, status: 'inbox', merged_into: null, flags: [], date_added: '2026-12-01', ...over })
  if (!habit) return
  const status = habit.status ?? 'trying'
  s.practice_items.at(-1).status = status
  s.practice_practices.push({ id: `p-${id}`, user_id: UID, primary_item_id: id, title: what, what, status })
  s.practice_stack.push({ id: `k-${id}`, user_id: UID, practice_id: `p-${id}`, slot: 'morning', position: 0, added_at: ago(habit.days), removed_at: null })
  for (let d = 0; d < (habit.ticks ?? 0); d++) s.practice_checkins.push({ kind: 'habit_done', ref_id: `p-${id}`, created_at: ago(d + 0.1) })
}
const live = s => s.practice_stack.filter(r => !r.removed_at)
const link = (a, b, kind, over = {}) => ({ id: `l-${a}-${b}`, user_id: UID, item_id: a, other_item_id: b, kind, reason: 'r', dad_resolution: null, ...over })

// ── words ──────────────────────────────────────────────────────────────────
ok('words: lengths, filler and endings do not count', [...habitWords('Write for 10 minutes every day')].join() === [...habitWords('writing')].join())
ok('sounds: the same habit in other words', sounds('Write one idea by hand', 'handwrite: write an idea by hand after dinner'))
ok('sounds: one shared word is not the same habit', !sounds('Read 10 pages', 'Read to my daughter') && !sounds('walk', 'walk the dog'))

// ── merge before you add ───────────────────────────────────────────────────
{
  const s = fresh(), db = fakeDb(s)
  add(s, 'have', 'Write one idea by hand', {}, { days: 20 })
  add(s, 'new', 'Write an idea down by hand after dinner')
  const r = await tryItem(db, UID, 'new', 'evening')
  ok('covered: one he already does is not added; the habit is named', !r.ok && r.code === 'covered' && r.covers[0].title === 'Write one idea by hand' && r.covers[0].itemId === 'have' && live(s).length === 1)
  const m = await setItemStatus(db, UID, 'new', 'merged', r.covers[0].itemId)
  ok('covered: combining files it under that habit and the stack count does not change', m.ok && s.practice_items[1].merged_into === 'have' && live(s).length === 1)
}
{
  const s = fresh(), db = fakeDb(s)
  add(s, 'have', 'No phone after nine', {}, { days: 20 })
  add(s, 'member', 'x', { status: 'merged', merged_into: 'have' })
  add(s, 'new', 'Leave screens downstairs')
  s.practice_item_links.push(link('new', 'member', 'overlaps'))
  ok('covered: a similar pair counts through a merged idea', (await tryItem(db, UID, 'new', 'evening')).code === 'covered')
  const yes = await tryItem(db, UID, 'new', 'evening', undefined, {}, true)
  ok('different: he says so and it goes in', yes.ok && live(s).length === 2)
  await setItemStatus(db, UID, 'new', 'inbox')
  ok('different: the pair is settled, so it is not asked again', (await tryItem(db, UID, 'new', 'evening')).ok)
}
{
  const s = fresh(), db = fakeDb(s)
  add(s, 'have', 'Read ten pages', {}, { days: 20 })
  const r = await addHabit(db, UID, 'read pages in bed', 'night')
  ok('typed: one that sounds like his is asked about before anything is written', r.code === 'covered' && s.practice_items.length === 1 && s.practice_sources.length === 1)
  ok('typed: "different" adds it', (await addHabit(db, UID, 'read pages in bed', 'night', undefined, undefined, {}, true)).ok && live(s).length === 2)
}

// ── leftovers from the reviews of #154 and #159 (FOR-543) ──────────────────
ok('sounds: the same one word for another length of time', sounds('Walk for 10 minutes', 'Walk for 20 minutes') && !sounds('walk 10 minutes', 'run 10 minutes'))
{
  // An old page still says "swap p-have out", but the stack has room again.
  const s = fresh(), db = fakeDb(s)
  add(s, 'have', 'Write one idea by hand', {}, { days: 20 })
  add(s, 'new', 'Write an idea down by hand after dinner')
  const r = await tryItem(db, UID, 'new', 'evening', 'p-have')
  ok('stale swap: with room in the stack the habit stays, so he is asked about the two', r.code === 'covered' && live(s).length === 1)
  ok('stale swap: the same for one he typed', (await addHabit(db, UID, 'write one idea by hand daily', 'evening', undefined, 'p-have')).code === 'covered' && live(s).length === 1)
}
{
  const s = fresh(), db = fakeDb(s)
  add(s, 'have', 'No phone after nine', {}, { days: 20 })
  add(s, 'member', 'x', { status: 'merged', merged_into: 'have' })
  add(s, 'other', 'Call dad')
  add(s, 'new', 'Leave screens downstairs')
  s.practice_item_links.push(link('new', 'member', 'overlaps'), link('new', 'other', 'overlaps'))
  await tryItem(db, UID, 'new', 'evening', undefined, {}, true)
  ok('different: the idea filed into that habit is settled too, one filed elsewhere is not', s.practice_item_links[0].dad_resolution === 'keep_both' && !s.practice_item_links[1].dad_resolution)
}
{
  const s = fresh(), db = fakeDb(s)
  await addHabit(db, UID, 'stretch', 'morning', '10 minutes')
  const p = s.practice_practices[0], i = s.practice_items[0]
  await setItemStatus(db, UID, i.id, 'inbox')
  // An add that failed half way left the practice reading "trying", out of the stack.
  p.status = 'trying'
  const r = await addHabit(db, UID, 'stretch', 'morning', '20 minutes')
  ok('typed again: the new length is saved on the habit and the idea, whatever state it was left in', r.ok && p.how_long === '20 minutes' && i.practice_how_long === '20 minutes' && live(s).length === 1)
  await setItemStatus(db, UID, i.id, 'inbox')
  const [a, b] = await Promise.all([addHabit(db, UID, 'stretch', 'morning', '30 minutes'), addHabit(db, UID, 'stretch', 'evening', '40 minutes')])
  const won = a.ok ? '30 minutes' : '40 minutes'
  ok('two tabs: one gets in, and the length is the one that tab typed', a.ok !== b.ok && live(s).length === 1 && p.how_long === won && i.practice_how_long === won)
  // The last write of an add fails: the habit has the new length, the idea still has the old one.
  await setItemStatus(db, UID, i.id, 'inbox')
  const failing = { from: (table) => { const q = db.from(table); const update = q.update; q.update = (v) => (table === 'practice_items' && v.status === 'trying' ? update({ ...v }).eq('id', 'no-such-row') : update(v)); return q } }
  const half = await addHabit(failing, UID, 'stretch', 'morning', '50 minutes')
  ok('a half-saved add is taken out again', !half.ok && live(s).length === 0 && i.practice_how_long === won)
  const again = await tryItem(db, UID, i.id, 'morning')
  ok('added from the library after that: the habit and the idea say the same length', again.ok && p.how_long === won && i.practice_how_long === won)
}

// ── swaps ──────────────────────────────────────────────────────────────────
{
  const s = fresh(), db = fakeDb(s)
  add(s, 'a', 'stretch', {}, { days: 2 }); add(s, 'b', 'pray', {}, { days: 30, ticks: 14 }); add(s, 'c', 'journal', {}, { days: 30, ticks: 3 })
  add(s, 'd', 'walk', {}, { days: 3 }); add(s, 'e', 'mandarin', {}, { days: 30, ticks: 9 }); add(s, 'n', 'cook')
  const r = await tryItem(db, UID, 'n', 'evening')
  ok('swap: the least done habit past its trial is suggested, never one still in it', r.code === 'swap_required' && r.suggestOut?.practiceId === 'p-c')
  const mine = await tryItem(db, UID, 'n', 'evening', 'p-a')
  ok('swap: he can still take out one in its trial himself', mine.ok && live(s).length === 5 && !live(s).some(k => k.practice_id === 'p-a'))
}
{
  const s = fresh(), db = fakeDb(s)
  for (const [n, w] of ['stretch', 'pray', 'journal', 'walk', 'mandarin'].entries()) add(s, `h${n}`, w, {}, { days: 2 })
  add(s, 'n', 'cook')
  const r = await tryItem(db, UID, 'n', 'evening')
  ok('swap: all five in their trial means no suggestion, he picks', r.code === 'swap_required' && r.suggestOut === undefined)
  s.practice_items.find(i => i.id === 'h2').status = 'kept'; s.practice_practices.find(p => p.id === 'p-h2').status = 'kept'
  ok('swap: a kept habit can be suggested', (await tryItem(db, UID, 'n', 'evening')).suggestOut?.practiceId === 'p-h2')
}

{
  const s = fresh(), db = fakeDb(s)
  add(s, 'a', 'stretch', {}, { days: 8 }); add(s, 'b', 'pray', {}, { days: 30, ticks: 7 }); add(s, 'c', 'journal', {}, { days: 30, ticks: 14 })
  add(s, 'd', 'walk', {}, { days: 30, ticks: 14 }); add(s, 'e', 'mandarin', {}, { days: 30, ticks: 14 }); add(s, 'n', 'cook')
  // Ticked every day before he restarted it eight days ago, never since.
  for (let d = 9; d < 14; d++) s.practice_checkins.push({ kind: 'habit_done', ref_id: 'p-a', created_at: ago(d) })
  ok('swap: ticks from before a restart do not count', (await tryItem(db, UID, 'n', 'evening')).suggestOut?.practiceId === 'p-a')
}
{
  const s = fresh(), db = fakeDb(s)
  add(s, 'have', 'Write one idea by hand', {}, { days: 20 })
  add(s, 'new', 'Write an idea down by hand after dinner')
  await setItemStatus(db, UID, 'new', 'merged', 'have')
  ok('combine: two that only sound alike get one link', s.practice_item_links.length === 1 && s.practice_item_links[0].kind === 'merged_into')
  await setItemStatus(db, UID, 'new', 'inbox')
  ok('combine: undoing it is remembered, so he is not asked again', (await tryItem(db, UID, 'new', 'evening')).ok)
}

// ── doesn't work for me ────────────────────────────────────────────────────
ok('constraint: words match with endings off, in that slot only', hitConstraint(['night: writing'], 'Write one line', 'night') === 'night: writing' && hitConstraint(['night: writing'], 'Write one line', 'morning') === null)
ok('constraint: any time matches every slot, and all its words are needed', hitConstraint(['any: cold showers'], 'Take a cold shower', 'morning') !== null && hitConstraint(['any: cold showers'], 'Cold brew', 'morning') === null)
ok('constraint: no words rules out the slot', hitConstraint(['work: '], 'anything', 'work') !== null && hitConstraint(['work:'], 'anything', 'evening') === null)
ok('constraint: an empty line blocks nothing', hitConstraint(['', 'any:'], 'walk', 'morning') === null)
ok('constraint: reads as he would say it', constraintLabel('night: writing') === 'writing (night)' && constraintLabel('any: cold showers') === 'cold showers')
{
  const s = fresh(), db = fakeDb(s)
  add(s, 'w', 'Write one line')
  const saved = await setConstraint(db, UID, 'night', '  writing ', true, 'America/New_York')
  ok('constraint: saved, and a new profile keeps his own time zone', saved.ok && s.practice_profile.length === 1 && s.practice_profile[0].constraints[0] === 'night: writing' && s.practice_profile[0].tz === 'America/New_York')
  ok('constraint: the same line twice is one line', (await setConstraint(db, UID, 'night', 'Writing', true)).ok && s.practice_profile[0].constraints.length === 1)
  const no = await tryItem(db, UID, 'w', 'night')
  ok('constraint: a habit that hits it is refused and says which', !no.ok && no.code === 'refused' && no.message.includes('writing (night)') && live(s).length === 0)
  const typed = await addHabit(db, UID, 'write a letter', 'night')
  ok('constraint: a typed one too, with nothing written', !typed.ok && s.practice_items.length === 1)
  ok('constraint: another time of day is fine', (await tryItem(db, UID, 'w', 'morning')).ok)
  ok('constraint: he takes it off and it stops blocking', (await setConstraint(db, UID, 'night', 'writing', false)).ok && (await addHabit(db, UID, 'write a letter', 'night')).ok)
  ok('constraint: blank for any time, and too many, are refused', !(await setConstraint(db, UID, 'any', ' ', true)).ok &&
    (s.practice_profile[0].constraints = Array.from({ length: CONSTRAINTS_MAX }, (_, n) => `any: thing${n}`), !(await setConstraint(db, UID, 'any', 'more', true)).ok))
}

// ── ideas that disagree ────────────────────────────────────────────────────
{
  const make = () => { const s = fresh(); add(s, 'kept', 'Train before work', {}, { days: 30, status: 'kept' }); add(s, 'new', 'Never exercise early'); s.practice_item_links.push(link('new', 'kept', 'contradicts')); return s }
  let s = make(), db = fakeDb(s)
  ok('disagree: unanswered, it stays out of the stack', !(await tryItem(db, UID, 'new', 'evening')).ok)
  const both = await answerContradiction(db, 'kept', 'new', 'both', ' weekends  only ')
  ok('disagree: keep both saves his note and clears the flag, whichever way round he sends the pair', both.ok && s.practice_item_links[0].dad_resolution === 'keep_both' && s.practice_item_links[0].dad_note === 'weekends only')
  ok('disagree: answering changes no status and no habit', s.practice_items[0].status === 'kept' && s.practice_items[1].status === 'inbox' && live(s).length === 1)
  ok('disagree: the first answer stands', !(await answerContradiction(db, 'new', 'kept', 'new')).ok && s.practice_item_links[0].dad_resolution === 'keep_both')
  ok('disagree: after keep both it can be tried', (await tryItem(db, UID, 'new', 'evening')).ok)
  s = make(); db = fakeDb(s)
  await answerContradiction(db, 'new', 'kept', 'kept')
  ok('disagree: keeping the one he had still blocks the other', s.practice_item_links[0].dad_resolution === 'keep_mine' && !(await tryItem(db, UID, 'new', 'evening')).ok)
  s = make(); db = fakeDb(s)
  await answerContradiction(db, 'new', 'kept', 'new')
  ok('disagree: choosing the new one lets it in', s.practice_item_links[0].dad_resolution === 'switch' && (await tryItem(db, UID, 'new', 'evening')).ok)
  ok('disagree: only one of the two, or both, can be kept', !(await answerContradiction(db, 'new', 'kept', 'other')).ok)
}

// ── counts and flags on a drop-in ──────────────────────────────────────────
const text = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ')
const distilled = { topic: 'learning', secondary_topics: [], core_ideas: ['Writing an idea down in plain words shows whether you understand it.'], practice: { what: 'Write one idea from today in plain words', when: 'after dinner', how_long: '10 minutes' }, repeats_item_id: null, weak_evidence: null, hype_note: null, reply: 'Writing shows what you understand.' }
const drop = (s, n, creator, judge = { judgments: [] }) => dropIn({ url: `https://example.com/${n}` }, {
  db: fakeDb(s), admin: fakeDb(s), userId: UID, read: async () => ({ readState: 'full', title: `T${n}`, creator, publishedAt: null, text: `${text} ${n}`, note: '' }),
  model: async o => { const v = o.step === 'distill' ? distilled : judge; const p = o.schema.safeParse(v); return p.success ? p.data : null },
})
const flagged = (s, kind) => s.practice_items.filter(i => i.flags?.some(f => f.kind === kind)).length
{
  const s = fresh()
  await drop(s, 1, 'Ann')
  const first = s.practice_items[0].id
  const r = await drop(s, 2, 'Bob', { judgments: [{ candidate_id: first, verdict: 'same_idea', confidence: 'high', reason: 'same' }] })
  ok('count: a merge says how many sources back the idea now', r.merged?.into === first && r.lines.some(l => l.includes('now has 2 sources')))
}
{
  const s = fresh()
  const lines = []
  for (let n = 1; n <= 8; n++) lines.push(...(await drop(s, n, 'Ann')).lines)
  ok('flag: one creator behind most of it is said once, not on every source', flagged(s, 'creator_concentration') === 1 && lines.filter(l => l.includes('come from Ann')).length === 1)
  ok('flag: collecting without practicing is said once', flagged(s, 'shiny_object') === 1 && lines.filter(l => l.includes('collecting more than')).length === 1)
}
{
  const s = fresh()
  await noteChange(fakeDb(s), UID, null)
  for (let n = 1; n <= 8; n++) await drop(s, n, `Person ${n}`)
  ok('flag: a week with a change he made is not a trap, and many creators are not one voice', s.practice_checkins[0].kind === 'status_change' && flagged(s, 'shiny_object') === 0 && flagged(s, 'creator_concentration') === 0)
}
{
  // The item that carries the warning is old: a failed read that finished today.
  const s = fresh()
  for (let n = 1; n <= 8; n++) await drop(s, n, 'Ann')
  const carrier = s.practice_items.find(i => i.flags.some(f => f.kind === 'creator_concentration'))
  carrier.date_added = '2026-01-01'
  const { lines } = await drop(s, 9, 'Ann')
  ok('flag: the week counts from the day it was said, not the day the item was added', !lines.some(l => l.includes('come from Ann')) && flagged(s, 'creator_concentration') === 1)
}

console.log(`practice-rules: ${checks - fails}/${checks} checks passed`)
process.exit(fails ? 1 : 0)
