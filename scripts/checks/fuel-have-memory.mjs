// Runnable check for FOR-440 — step 2 remembers the pantry and opens pantry
// basics as "have it".   npx tsx scripts/checks/fuel-have-memory.mjs
//
// Executes the real solver on the fixture library: draftList → startRows →
// rememberRows → listWith, the chain a build runs (rowsForBuild, FOR-446). Its own file, so a
// revert of the step-2 wiring cannot take the check along with it.

import { readFileSync } from 'node:fs'
const { draftList, startRows, rememberRows, pantryBasics, listWith, lineStates, putBack } = await import('../../src/lib/fuel/onhand.ts')

let pass = 0
const fails = []
const ok = (label, cond) => (cond ? pass++ : fails.push(label))
const read = (rel) => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8')

const seed = JSON.parse(read('fixtures/fuel-seed.json'))
const meals = seed.fuel_meals
const byslug = (s) => meals.find((m) => m.slug === s)
const hh = {
  people_count: 2, nights_per_week: 4, cook_cap_minutes: 30, shop_cadence_days: 7, prep_diversion_pct: 0,
  dietary_rules: { protein_floor_g_per_person: 40, fish_per_week: 1, ground_turkey_per_week: 1, steak_per_month: 2, no_tilapia: true, vegetable_every_night: true, minimal_added_fat: true, frugal_reuse: true },
  inventory: [], store_section_order: seed.store_section_order,
}
const slugs = ['chili-lime-thighs', 'lemon-garlic-salmon', 'greek-turkey-bowl', 'garlic-herb-thighs']
const plan = { entries: slugs.map((s) => ({ slug: s, week: 1, servings: byslug(s).servings })) }
const basics = pantryBasics(meals)
const draft = draftList(hh, meals, plan)
const norm = (s) => s.trim().toLowerCase()
const isBasic = (l) => basics.has(norm(l.item))

// The rule reads the library.
ok('garlic is a basic', basics.has('garlic'))
const spoonPantry = meals.flatMap((m) => m.ingredients).filter((i) => i.store_section === 'Pantry' && ['tsp', 'tbsp'].includes(i.unit)).map((i) => norm(i.item))
const spoonOnly = spoonPantry.filter((n) => meals.every((m) => m.ingredients.every((i) => norm(i.item) !== n || (i.store_section === 'Pantry' && ['tsp', 'tbsp'].includes(i.unit)))))
ok('every Pantry ingredient only ever measured by the spoon is a basic', spoonOnly.length > 0 && spoonOnly.every((n) => basics.has(n)))
ok('meat is never a basic', meals.flatMap((m) => m.ingredients).filter((i) => i.store_section === 'Meat & Seafood').every((i) => !basics.has(norm(i.item))))
ok('a staple line he added (custom) is not what "basic" means — the word is never "staple"', !/staple/i.test(read('src/lib/fuel/onhand.ts').split('FOR-440')[1].split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n')))

// AC1: step 2 lists only what this menu cooks.
const menuItems = new Set(plan.entries.flatMap((e) => byslug(e.slug).ingredients.map((i) => norm(i.item))))
ok('every draft line is an ingredient of this menu', draft.items.length > 0 && draft.items.every((l) => menuItems.has(norm(l.item))))
const stock = [{ item: 'ribeye', qty: 2, unit: 'lb' }]
ok('stock for something this menu does not cook is kept but shows no line', startRows(stock, draft.items, true).length === 1 && !draft.items.some((l) => norm(l.item) === 'ribeye'))

// AC2: first build ever — basics open ticked, nothing else does.
const first = rememberRows(startRows([], draft.items, true), draft.items, basics, null)
const firstStates = lineStates(draft.items, listWith(hh, meals, plan, first.rows))
const basicLines = draft.items.filter(isBasic)
ok('the menu has basics to tick', basicLines.length > 0)
ok('every basic opens as have it', basicLines.every((l) => firstStates.get(l.key)?.have && first.why.get(l.key) === 'pantry basic'))
ok('nothing that is not a basic opens ticked on a first build', draft.items.filter((l) => !isBasic(l)).every((l) => !firstStates.get(l.key)?.have))
ok('one tap puts a basic back on the list', (() => { const l = basicLines[0]; const back = putBack(first.rows, l); return !lineStates(draft.items, listWith(hh, meals, plan, back)).get(l.key)?.have })())

// AC3: the pantry carries over. Last week he had the salmon, and needed the garlic.
const salmon = draft.items.find((l) => /salmon/.test(l.item))
const garlic = draft.items.find((l) => norm(l.item) === 'garlic')
ok('fixture has salmon and garlic on the draft', !!salmon && !!garlic)
const lastItems = draft.items.map((l) => ({ item: l.item, stocked: l === salmon, stocked_reason: l === salmon ? 'you have it' : undefined }))
const second = rememberRows(startRows([], draft.items, true), draft.items, basics, { items: lastItems })
const secondStates = lineStates(draft.items, listWith(hh, meals, plan, second.rows))
ok('what he had last time opens had', secondStates.get(salmon.key)?.have && second.why.get(salmon.key) === 'last time')
ok('a basic he was buying last time stays a need', !secondStates.get(garlic.key)?.have && !second.why.has(garlic.key))
ok('a basic the last list never showed still opens ticked', (() => { const shown = new Set(draft.items.filter((l) => !isBasic(l)).map((l) => norm(l.item))); const r = rememberRows([], draft.items, basics, { items: [...shown].map((item) => ({ item, stocked: false })) }); return basicLines.every((l) => r.why.get(l.key) === 'pantry basic') })())

// Memory only adds: what he already said stands.
const typed = [{ item: salmon.item, qty: 0.25, unit: 'lb' }]
const withStock = rememberRows(typed, draft.items, basics, { items: lastItems })
ok('a line with stock of its own is left to the stock, not ticked whole', !withStock.why.has(salmon.key) && withStock.rows.filter((r) => norm(r.item) === norm(salmon.item)).length === 1)

// Review, head 7edf3bd: on a rebuild whose plan never cooked rice, saved rice
// is withheld by startRows and offered back — memory must not tick it whole.
const rice = draft.items.find((l) => norm(l.item) === 'rice')
ok('fixture menu cooks rice', !!rice)
const savedRice = [{ item: 'rice', qty: 1, unit: 'cup dry' }]
const withheld = startRows(savedRice, draft.items, true, { items: [{ item: 'salmon' }], inventory: [] })
ok('startRows withholds the rice on that rebuild', withheld.length === 0)
const rb = rememberRows(withheld, draft.items, basics, { items: [{ item: 'salmon', stocked: false }] }, savedRice)
ok('a basic with saved stock is left to the stock and its "still have" offer, not ticked', !rb.why.has(rice.key) && !rb.rows.some((r) => r.covers === rice.key))
ok('without saved stock the same basic still opens ticked', rememberRows(withheld, draft.items, basics, { items: [{ item: 'salmon', stocked: false }] }, []).why.get(rice.key) === 'pantry basic')

// Review, head c5ddb77: a line last time's STOCK covered is not memory. Stock
// deleted in settings since must not come back as "had it last time".
const byStock = rememberRows([], draft.items, basics, { items: draft.items.map((l) => ({ item: l.item, stocked: l === salmon, stocked_reason: l === salmon ? '1 lb on hand' : undefined })) }, [])
ok('a line covered by stock last time is not remembered once the stock is gone', !byStock.why.has(salmon.key))
const solved = listWith(hh, meals, plan, second.rows)
ok('the solver marks a ticked line with the reason memory reads', solved.items.find((l) => l.key === salmon.key)?.stocked_reason === 'you have it')

// Wired: a build runs the chain, on the newest stored list (fuel-have-list.mjs runs it end to end).
const hl = read('src/lib/fuel/havelist.ts'), pg = read('src/app/fuel/page.tsx')
ok('a build opens on startRows, then rememberRows', /let rows = startRows\(household\.inventory, draft, true, o\.prior\)/.test(hl) && /return rememberRows\(rows, draft, pantryBasics\(meals\), last \? \{ items: last \} : null, household\.inventory\)\.rows/.test(hl))
ok('the page hands it the newest stored list', /rowsForBuild\(\{[^}]*last: list\?\.items \?\? null/.test(pg) && /solverLines\(o\.last\)/.test(hl))

console.log(`fuel have memory: ${pass} passed, ${fails.length} failed`)
for (const f of fails) console.log('  ✗ ' + f)
if (fails.length) process.exit(1)
