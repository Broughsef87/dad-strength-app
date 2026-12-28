// Runnable check for FOR-442 — the starter staples and snacks, and Costco mode.
//   npx tsx scripts/checks/fuel-costco.mjs
import { readFileSync, readdirSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as checklistModule from '../../src/components/fuel/Checklist.tsx'
import * as starterModule from '../../src/components/fuel/StarterList.tsx'
const C = await import('../../src/lib/fuel/costco.ts')
const S = await import('../../src/lib/fuel/starter.ts')
const { sectionsInOrder } = await import('../../src/lib/fuel/custom.ts')
const unwrap = (m) => (m.default && m.default.default ? m.default.default : m.default)
const Checklist = unwrap(checklistModule)
const StarterList = unwrap(starterModule)

let pass = 0
const fails = []
const ok = (label, cond) => (cond ? pass++ : fails.push(label))
const eq = (label, got, want) => ok(`${label} (got ${JSON.stringify(got)})`, JSON.stringify(got) === JSON.stringify(want))

// Every ingredient name the seeded library uses, with the units it is counted in.
const library = new Map()
const walk = (o) => {
  if (Array.isArray(o)) return o.forEach(walk)
  if (!o || typeof o !== 'object') return
  if (typeof o.item === 'string' && typeof o.unit === 'string') library.set(o.item, (library.get(o.item) ?? new Set()).add(o.unit))
  Object.values(o).forEach(walk)
}
const dir = new URL('../../fixtures/', import.meta.url)
for (const f of readdirSync(dir).filter((n) => /^fuel-seed.*\.json$/.test(n))) walk(JSON.parse(readFileSync(new URL(f, dir), 'utf8')))
ok('the library was read', library.size > 50)

// ── packs ───────────────────────────────────────────────────────────────────
const line = (item, qty, unit, o = {}) => ({ item, qty, unit, second_trip: false, ...o })
eq('one bag covers it', C.costcoPack(line('broccoli', 22, 'oz')), '3 lb bag')
eq('exactly one pack is one pack', C.costcoPack(line('broccoli', 48, 'oz')), '3 lb bag')
eq('more than a pack is two', C.costcoPack(line('broccoli', 49, 'oz')), '2 × 3 lb bag')
eq('float dust does not buy a second pack', C.costcoPack(line('bell pepper', 6.0000000001, 'each')), '6 pack')
eq('no known pack', C.costcoPack(line('chicken thigh, boneless skinless', 64, 'oz')), null)
eq('a unit the pack is not counted in is no pack, never a guess', C.costcoPack(line('broccoli', 2, 'each')), null)
eq('the second, local shop is never bulk', C.costcoPack(line('broccoli', 22, 'oz', { second_trip: true })), null)
eq('his own line has no amount: the size alone', C.costcoPack(line('Coffee ', 0, '')), '48 oz can')
const starterNames = new Set(S.STARTER.map((s) => s.item))
for (const n of C.COSTCO_ITEMS) {
  ok(`a pack is for a name the list uses: ${n}`, library.has(n) || starterNames.has(n))
  for (const u of library.get(n) ?? []) ok(`${n} has a pack in ${u}, the unit the list counts it in`, C.costcoPack(line(n, 1, u)) !== null || (n === 'crushed tomatoes' && u === 'cup dry'))
}

// ── the walk ────────────────────────────────────────────────────────────────
eq('every section of the household is walked once', C.costcoOrder(['Bakery', 'Produce', 'Snacks', 'Frozen', 'Deli']), ['Produce', 'Meat & Seafood', 'Dairy', 'Frozen', 'Pantry', 'Snacks', 'Bakery', 'Deli'])
const rows = ['Snacks', 'Frozen', 'Produce', 'Bakery'].map((section, n) => ({ section, key: `${section}:x:oz`, n }))
eq('no line is lost to the reorder', sectionsInOrder(rows, C.costcoOrder(['Bakery'])).map((s) => s.section), ['Produce', 'Frozen', 'Snacks', 'Bakery'])

// ── the dials ───────────────────────────────────────────────────────────────
const names = (...a) => S.starterFor(...a).map((s) => s.item)
for (const [diet, c] of [['vegetarian', 'meat'], ['no-dairy', 'dairy'], ['no-gluten', 'gluten'], ['no-nuts', 'nuts']])
  ok(`${diet} offers nothing with ${c}, at any treats level, high protein or not`, [[diet], [diet, 'protein']].every((d) => S.starterFor(d, 2).length > 5 && S.starterFor(d, 2).every((s) => !(s.contains ?? []).includes(c))))
ok('two diets both hold', S.starterFor(['no-dairy', 'no-gluten'], 2).every((s) => !(s.contains ?? []).some((c) => c === 'dairy' || c === 'gluten')))
ok('treats none has no treat', S.starterFor([], 0).every((s) => !s.treat))
ok('each treats level adds to the one before', names([], 0).length < names([], 1).length && names([], 1).length < names([], 2).length)
ok('high protein adds, and takes nothing away', names([], 1).every((n) => names(['protein'], 1).includes(n)) && names(['protein'], 1).length > names([], 1).length)
ok('what is already on every list is not offered again', !names([], 1, [' Coffee']).includes('coffee'))
for (const s of S.STARTER) ok(`never a second line for something the menu buys: ${s.item}`, !library.has(s.item))
eq('names are unique', starterNames.size, S.STARTER.length)
ok('names and aisles fit the staples table (80 and 40 characters)', S.STARTER.every((s) => s.item.length <= 80 && s.section.length <= 40))
eq('an aisle the household does not walk falls back', S.starterSection({ section: 'Snacks' }, ['Produce', 'Pantry'], 'Pantry'), 'Pantry')

// ── on the page ─────────────────────────────────────────────────────────────
const item = (o) => ({ key: `${o.section}:${o.item}:${o.unit}`, from: [], inferred: false, stocked: false, checked: false, second_trip: false, ...o })
const items = [item({ item: 'raw shrimp, peeled', qty: 20, unit: 'oz', section: 'Meat & Seafood' }), item({ item: 'broccoli', qty: 60, unit: 'oz', section: 'Produce' }), { ...item({ item: 'coffee', qty: 0, unit: '', section: 'Snacks' }), key: 'custom~1', custom: 'staple' }, item({ item: 'olive oil', qty: 3, unit: 'tbsp', section: 'Pantry' })]
const render = () => renderToStaticMarkup(createElement(Checklist, { listId: 'l1', version: 1, versions: [1], items, sectionOrder: ['Produce', 'Snacks', 'Meat & Seafood', 'Pantry'], onRowItems() {}, send: async () => null, refetch: async () => null, full: new Map(), onHave: async () => true, onSome: async () => true, onRegenerate() {} }))
const plain = render()
ok('off: no pack anywhere, the household walk', !/3 lb bag|48 oz can/.test(plain) && plain.indexOf('coffee') < plain.indexOf('raw shrimp') && /aria-checked="false"[^>]*>(<[^>]*>)*shopping at costco/.test(plain))
const store = new Map()
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k), key: () => null, length: 0 }
C.writeCostco(true)
const on = render()
ok('on: the pack, and what the dinners need beside it', /2 × 3 lb bag/.test(on) && /need 60 oz|need 3\.8 lb/.test(on) && /48 oz can/.test(on))
ok('on: the Costco walk', on.indexOf('raw shrimp') < on.indexOf('olive oil') && on.indexOf('olive oil') < on.indexOf('coffee'))
ok('on: it says sizes vary', /vary by warehouse/.test(on))
{
  const stock = [{ ...item({ item: 'chicken stock', qty: 0.75, unit: 'cup dry', section: 'Pantry' }) }, { ...item({ item: 'yellow onion', qty: 2, unit: 'each', section: 'Produce' }) }]
  const h = renderToStaticMarkup(createElement(Checklist, { listId: 'l1', version: 1, versions: [1], items: stock, sectionOrder: ['Produce', 'Pantry'], onRowItems() {}, send: async () => null, refetch: async () => null, full: new Map(), onHave: async () => true, onSome: async () => true, onRegenerate() {}, locked: true }))
  ok('on: stock says the cups the dinners use, never a carton beside a case', /need 0\.8 cup</.test(h) && !/carton \(32 oz\)/.test(h) && /need 2</.test(h))
  ok('while the setup saves, the list cannot be left for the menu', /<button[^>]*disabled=""[^>]*>(<[^>]*>)*\s*change the menu/.test(h) || /disabled=""[^>]*>(?:(?!<button).)*change the menu/.test(h))
}
C.writeCostco(false)
eq('off again leaves nothing behind', [render() === plain, store.size], [true, 0])
const setup = renderToStaticMarkup(createElement(StarterList, { sectionOrder: ['Produce', 'Pantry'], already: ['bananas'], onAdd: async () => null, onSaving() {}, onClose() {} }))
const n = S.starterFor([], 1, ['bananas']).filter((s) => !s.lasts).length
ok('the setup says how many it will add, and skips what is already on', setup.includes(`add ${n} to every list`) && !/bananas/.test(setup))

const waitingSetup = renderToStaticMarkup(createElement(StarterList, { sectionOrder: ['Produce', 'Pantry'], already: [], onAdd: async () => null, onSaving() {}, waiting: true, onClose() {} }))
ok('the setup waits for a list that is being re-read', /disabled=""[^>]*>add \d+ to every list/.test(waitingSetup) && !/disabled=""[^>]*>add \d+ to every list/.test(setup))
const page = readFileSync(new URL('../../src/app/fuel/page.tsx', import.meta.url), 'utf8')
ok('while the setup saves the page holds still: no step, menu, cycle or settings change can drop the form', /<StarterList [^>]*onSaving=\{setBusy\}/.test(page.replace(/=>/g, '')) && /locked=\{busy\}/.test(page) && ['openLive()', 'openUpcoming()'].every((f) => page.includes(`disabled={busy} onClick={() => void ${f}}`)) && ["setStep('week')}>all bought", "setStep('intake')}>fix it"].every((f) => page.includes(`disabled={busy} onClick={() => ${f}`)))
ok('and the other way: while a week is being opened the page is busy, and the setup cannot start saving into the week he is leaving', /<StarterList [^>]*waiting=\{busy \|\|/.test(page.replace(/=>/g, '')) && ['openUpcoming', 'openLive'].every((f) => {
  const body = page.slice(page.indexOf(`const ${f} = async`), page.indexOf('\n  }\n', page.indexOf(`const ${f} = async`)))
  return body.includes('busyRef.current) return') && body.indexOf('setBusy(true)') > 0 && body.indexOf('setBusy(true)') < body.indexOf('await ') && /finally \{ setBusy\(false\) \}/.test(body)
}))

if (fails.length) { console.error('fuel-costco FAILED:'); fails.forEach((f) => console.error('  x ' + f)); process.exit(1) }
console.log(`fuel-costco: ${pass} checks passed`)
