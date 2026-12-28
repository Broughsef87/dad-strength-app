// Runnable check for FOR-446 — have / need lives on the list, and the next
// build remembers it.   npx tsx scripts/checks/fuel-have-list.mjs
//
// Runs the real solver on the fixture library through havelist.ts, and renders
// the real Checklist. The write itself is proven in fuel-db-proof.sql.
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as checklistModule from '../../src/components/fuel/Checklist.tsx'
const { fullLines, sayHave, saySome, onHandOf, rowsForBuild } = await import('../../src/lib/fuel/havelist.ts')
const { listWith, draftList, pantryBasics } = await import('../../src/lib/fuel/onhand.ts')
const unwrap = (m) => (m.default && m.default.default ? m.default.default : m.default)
const Checklist = unwrap(checklistModule)

let pass = 0
const fails = []
const ok = (label, cond) => (cond ? pass++ : fails.push(label))
const read = (rel) => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const seed = JSON.parse(read('fixtures/fuel-seed.json'))
const meals = seed.fuel_meals
const byslug = (s) => meals.find((m) => m.slug === s)
const hh = {
  people_count: 2, nights_per_week: 4, cook_cap_minutes: 30, shop_cadence_days: 7, prep_diversion_pct: 0,
  dietary_rules: { protein_floor_g_per_person: 40, fish_per_week: 1, ground_turkey_per_week: 1, steak_per_month: 2, no_tilapia: true, vegetable_every_night: true, minimal_added_fat: true, frugal_reuse: true },
  inventory: [], store_section_order: seed.store_section_order,
}
const planOf = (slugs, week = () => 1) => ({ entries: slugs.map((s, n) => ({ slug: s, week: week(n), servings: byslug(s).servings })) })
const plan = planOf(['chili-lime-thighs', 'lemon-garlic-salmon', 'greek-turkey-bowl', 'garlic-herb-thighs'])
const norm = (s) => s.trim().toLowerCase()
const basics = pantryBasics(meals)
const full = fullLines(hh, meals, plan)
const draft = draftList(hh, meals, plan).items
const thigh = draft.find((l) => /thigh/.test(l.item)), salmon = draft.find((l) => /salmon/.test(l.item)), basic = draft.find((l) => basics.has(norm(l.item)))

const build = (o = {}) => {
  const household = o.household ?? hh, p = o.plan ?? plan
  const rows = rowsForBuild({ household, meals, plan: p, prior: o.prior ?? null, last: o.last ?? null, rebuild: !!o.rebuild, savedSince: !!o.savedSince })
  return { rows, items: listWith(household, meals, p, rows).items }
}
const at = (items, l) => items.find((x) => x.key === l.key)
// What the database does with a tap: write the lines onto the stored row.
const written = (items, lines) => items.map((i) => { const c = lines.find((x) => x.key === i.key); return c ? { ...i, ...c, stocked_reason: c.stocked_reason ?? undefined, some: c.some ?? undefined } : i })

// ── A first list: basics open as "have", everything else is to buy ──
const first = build()
ok('fixture has thighs, salmon and a basic', !!thigh && !!salmon && !!basic)
ok('pantry basics open as have', draft.filter((l) => basics.has(norm(l.item))).every((l) => at(first.items, l).stocked))
ok('everything else opens as need, in full', draft.filter((l) => !basics.has(norm(l.item))).every((l) => !at(first.items, l).stocked && at(first.items, l).qty === l.qty))

// ── One tap each way ──
const [h] = sayHave(thigh, true, full), [n] = sayHave(thigh, false, full)
ok('have: nothing to buy, and says why', h.stocked && h.qty === 0 && h.said === 'have' && !!h.stocked_reason)
ok('need: the whole amount comes back', !n.stocked && n.qty === thigh.qty && n.stocked_reason === null && n.said === 'need')
const some = saySome(thigh, 1, hh, meals, plan)
ok('only some: the rest is bought, never more or less than the line', some.length >= 1 && some[0].said === 'some' && some[0].some === 1 && !some[0].stocked && some[0].qty > 0 && some[0].qty < thigh.qty)
ok('only some of zero is a need', saySome(thigh, 0, hh, meals, plan)[0].said === 'need' && saySome(thigh, NaN, hh, meals, plan)[0].said === 'need')
const partLine = at(written(first.items, some), thigh)
ok('a partly bought line says how much is on hand, in its own unit', onHandOf(partLine, full) === Math.round((thigh.qty - partLine.qty) * 100) / 100 && onHandOf(partLine, full) > 0)
ok('a line bought in full, or had, says nothing on hand', onHandOf(at(first.items, thigh), full) === null && onHandOf({ ...thigh, stocked: true, qty: 0 }, full) === null)
// two shops: the amount is everything he has, so the second line takes what the first left
{
  const two = planOf(['chili-lime-thighs', 'lemon-garlic-salmon', 'garlic-herb-thighs', 'greek-turkey-bowl'], (i) => (i < 2 ? 1 : 2))
  const h2 = { ...hh, shop_cadence_days: 14 }
  const lines = draftList(h2, meals, two).items.filter((l) => /thigh/.test(l.item))
  const said = saySome(lines[0], 0.5, h2, meals, two)
  ok('only some works out every line of that ingredient', said.length === lines.length && lines.every((l) => said.some((x) => x.key === l.key)))
}

// ── The next build remembers ──
const said = written(first.items, [...sayHave(salmon, true, full), ...sayHave(basic, false, full), ...some])
const again = build({ last: said, rebuild: true })
ok('a rebuild keeps "have"', at(again.items, salmon).stocked)
ok('a rebuild keeps "need", even on a pantry basic', !at(again.items, basic).stocked && at(again.items, basic).qty === basic.qty)
ok('a rebuild keeps "only some"', !at(again.items, thigh).stocked && at(again.items, thigh).qty === partLine.qty)
ok('rebuilding twice says the same thing', (() => {
  const twice = build({ household: { ...hh, inventory: again.rows }, last: written(again.items, []).map((i) => { const s = said.find((x) => x.key === i.key); return s?.said ? { ...i, said: s.said, some: s.some } : i }), rebuild: true })
  return JSON.stringify(twice.items.map((i) => [i.key, i.stocked, i.qty])) === JSON.stringify(again.items.map((i) => [i.key, i.stocked, i.qty]))
})())
{
  const stocked = { ...hh, inventory: [{ item: thigh.item, qty: 50, unit: 'lb' }] }
  const opened = build({ household: stocked })
  ok('saved stock opens the line as have', at(opened.items, thigh).stocked)
  const needed = written(opened.items, sayHave(thigh, false, full))
  const r = build({ household: { ...stocked, inventory: opened.rows }, last: needed, rebuild: true })
  ok('"need" on a line his saved stock covers holds on a rebuild', !at(r.items, thigh).stocked && at(r.items, thigh).qty === thigh.qty)
  const s = build({ household: { ...stocked, inventory: opened.rows }, last: needed, rebuild: true, savedSince: true })
  ok('stock counted afresh in settings since is the newer word', at(s.items, thigh).stocked)
}
ok('stock for something this menu does not cook is kept', build({ household: { ...hh, inventory: [{ item: 'ribeye', qty: 2, unit: 'lb' }] } }).rows.some((r) => r.item === 'ribeye' && r.qty === 2))

// ── The row, rendered ──
{
  const custom = { key: 'custom~00000000000000000000000000000001', item: 'birthday candles', qty: 0, unit: '', section: 'Pantry', from: [], second_trip: false, inferred: false, stocked: false, checked: false, custom: 'one-off' }
  const items = [...said.map((i) => (i.key === thigh.key ? { ...i, said: undefined, some: undefined } : i)), custom]
  const html = renderToStaticMarkup(createElement(Checklist, { listId: 'l', version: 1, versions: [1], items, sectionOrder: hh.store_section_order, onRowItems: () => {}, send: async () => null, refetch: async () => null, full, onHave: async () => true, onSome: async () => true, onRegenerate: () => {} }))
  const count = (re) => (html.match(re) || []).length
  const switches = html.match(/<button[^>]*aria-pressed="(?:true|false)"[^>]*>(?:have|need)<\/button>/g) || []
  ok(`every row has a have and a need, the ones he added included — ${switches.length} for ${items.length} rows`, switches.length === items.length * 2)
  ok('each side is at least 44px both ways', switches.every((b) => /min-h-\[44px\]/.test(b) && Number((b.match(/min-w-\[(\d+)px\]/) || [])[1]) >= 44))
  const hadN = items.filter((i) => i.stocked).length
  ok('exactly the rows he has read as have', switches.filter((b) => />have</.test(b) && /aria-pressed="true"/.test(b)).length === hadN)
  ok('a have row leaves the buy count', new RegExp(`${items.length - hadN} to buy · ${hadN} you have`).test(html.replace(/<!-- -->/g, '')))
  ok('a partly bought row says how much more, and how much is on hand', / on hand/.test(html) && /more/.test(html))
  ok('the amount on hand is one unit, so it fits a phone row', !/oz · [\d.]+ lb on hand/.test(html.replace(/<!-- -->/g, '')))
  ok('tapping the row still ticks it: every row keeps its checkbox', count(/role="checkbox"/g) === items.length)
}

// ── Wired: menu → list, with no step between ──
const pg = read('src/app/fuel/page.tsx')
ok('"use this menu" builds the list', /onBuild=\{\(p\) => void onBuild\(p\)\}/.test(pg) && !/HaveStep|'have'\)/.test(pg.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n').replace(/said: 'have'/g, '')))
ok('a have or need goes through the one database function', /db\.rpc\('fuel_set_item_have'/.test(read('src/lib/fuel/store.ts')))

if (fails.length) {
  console.error(`fuel have list: ${fails.length} of ${pass + fails.length} checks FAILED`)
  for (const f of fails) console.error('  - ' + f)
  process.exit(1)
}
console.log(`fuel have list: ${pass} checks passed — have and need on every row, and the next build remembers`)
