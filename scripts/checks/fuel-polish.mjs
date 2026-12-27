// ── Fuel polish (FOR-439 PR 1) — a standing check, its own file ─────────────
// Kept apart from the Fuel flow so a revert of the polish is caught. Each of
// these is RENDERED, and each fails on the code before FOR-439:
//   H1  one commit, named for the menu, pinned above the nav; picking a menu
//       only selects it; "keep this menu" is gone
//   H3  each list row is a checkbox (role + aria-checked) with a real box
//   H4  the quantity sits right on one line; a phone shows one unit
//   H6  focus is ink, not volt; the "saved" tag is ink
//   M6  rows suppress text selection and the tap flash
//   L1  small controls on the Fuel page have 44px hit areas
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildShoppingList } from '../../src/lib/fuel/solve.ts'
import { rotationEntries } from '../../src/lib/fuel/rotation.ts'
import * as planBuilderModule from '../../src/components/fuel/PlanBuilder.tsx'
import * as checklistModule from '../../src/components/fuel/Checklist.tsx'

let failures = 0, passes = 0
const assert = (cond, msg) => { if (cond) passes++; else { failures++; console.log('  ✗ ' + msg) } }
const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const readLF = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const read = (rel) => JSON.parse(readLF(rel))
const unwrap = (mod) => { const e = mod.default && typeof mod.default === 'object' ? mod.default : mod; return typeof e.default === 'function' ? e.default : mod.default }
const PlanBuilder = unwrap(planBuilderModule), Checklist = unwrap(checklistModule)
const { fmtQtyParts } = checklistModule.default && typeof checklistModule.default === 'object' ? checklistModule.default : checklistModule

const base = read('fixtures/fuel-seed.json')
const rotB = read('fixtures/fuel-seed-rotation-b.json')
const rotC = read('fixtures/fuel-seed-rotation-c.json')
const expansion = read('fixtures/fuel-seed-library-expansion.json')
const meals = [...base.fuel_meals, ...rotB.fuel_meals_new, ...expansion.fuel_meals_new]
const rotations = [...rotB.fuel_rotations, ...rotC.fuel_rotations]
const members = [...rotB.fuel_rotation_meals, ...rotC.fuel_rotation_meals]
const andrew = {
  people_count: 2, nights_per_week: 4, cook_cap_minutes: 30, shop_cadence_days: 14, prep_diversion_pct: 50,
  dietary_rules: { protein_floor_g_per_person: 40, fish_per_week: 1, ground_turkey_per_week: 1, steak_per_month: 2, no_tilapia: true, vegetable_every_night: true, minimal_added_fat: true, frugal_reuse: true },
  inventory: [], store_section_order: base.store_section_order,
}
const plan = { entries: rotationEntries('rotation-a', members, meals, andrew), rotation: 'rotation-a' }

// ── H1 ──
{
  const html = renderToStaticMarkup(createElement(PlanBuilder, { household: andrew, meals, initial: plan, building: false, onBuild: () => {}, rotations, members }))
  const bar = html.match(/<div class="sticky bottom-\[92px\][^"]*"><button[^>]*class="pill-volt[^"]*"[^>]*>([^<]*)<\/button><\/div>/)
  assert(!!bar, 'H1: the one volt commit sits in a sticky bar above the nav')
  assert(bar && /^use everyday menu 1 →$/.test(bar[1]), `H1: the commit is named for the menu — got ${bar && bar[1]}`)
  assert((html.match(/pill-volt/g) || []).length === 1, 'H1: still one volt control on the menu')
  assert(!/keep this menu/.test(html), 'H1: "keep this menu" is gone')
  const pb = readLF('src/components/fuel/PlanBuilder.tsx')
  const startFrom = pb.slice(pb.indexOf('const startFrom'), pb.indexOf('const cap = '))
  assert(startFrom.length > 0 && !/setChoosing\(false\)/.test(startFrom), 'H1: picking a menu selects it and leaves the chooser open')
  // Antigravity on #136: with one other menu, picking it empties `others`; the toggle must stay so the open chooser can close.
  assert(/\(others\.length > 0 \|\| choosing\) && \(/.test(pb), 'H1: the hide-menus toggle stays while the chooser is open')
  // Antigravity on #136: a done step never shows a locked tooltip.
  const fp = readLF('src/app/fuel/page.tsx')
  assert(/title=\{locked && !current && !done \? why : undefined\}/.test(fp), 'H2: a done chip carries no "locked" tooltip')
}

// ── H3 / H4 / H6 / M6 ──
{
  const built = buildShoppingList(andrew, meals, plan)
  const html = renderToStaticMarkup(createElement(Checklist, { listId: 'l1', version: 1, versions: [1], items: built.items, sectionOrder: andrew.store_section_order, onRowItems: () => {}, send: async () => null, refetch: async () => null, full: new Map(), onHave: async () => true, onSome: async () => true, onRegenerate: () => {} }))
  const rows = html.match(/<button[^>]*role="checkbox"[^>]*>/g) || []
  const bought = built.items.filter((i) => i.qty > 0).length
  assert(rows.length > 0 && rows.length >= bought, `H3: every list row is a checkbox — ${rows.length} of ${bought}`)
  assert(rows.every((r) => /aria-checked="(true|false)"/.test(r) && /tap-row/.test(r)), 'H3/M6: each row carries aria-checked and the tap-row class')
  assert((html.match(/class="check-box/g) || []).length === rows.length, 'H3: each row draws a real box, not a dash')
  assert(!/day-pill/.test(html), 'H3: the low-contrast dash is gone from the list')
  assert(/<span class="whitespace-nowrap"><b>/.test(html), 'H4: the quantity never wraps (it sits under the name since FOR-446, to give the have/need switch its room)')
  const [phone, wide] = fmtQtyParts({ qty: 42, unit: 'oz' })
  assert(phone === '2.6 lb' && wide === '42 oz', `H4: 42 oz shows one unit on a phone (${phone}) and both when wide (${wide})`)
  const [one, none] = fmtQtyParts({ qty: 2.5, unit: 'each', item: 'yellow onion' })
  assert(one === '3' && none === null, `H4/H5: a single-unit quantity has no second unit, and rows still round to what you buy (${one})`)
  const [eggs, dozen] = fmtQtyParts({ qty: 13, unit: 'each', item: 'eggs' })
  assert(eggs === '13' && dozen === '2 dozen', `H4/H5: eggs show the count on a phone and dozens when wide (${eggs} · ${dozen})`)
  const [stock] = fmtQtyParts({ qty: 6, unit: 'cup', item: 'chicken stock' })
  assert(stock === '2 cartons (32 oz)', `H5: the row renders the buyable amount, not the cook amount (${stock})`)
  const css = readLF('src/app/globals.css')
  assert(/\.check-box \{[^}]*border: 1\.5px solid hsl\(var\(--muted-foreground\)\)/.test(css), 'H3: the box border is the muted ink at 1.5px')
  assert(/\.tap-row \{[^}]*user-select: none;[^}]*-webkit-tap-highlight-color: transparent;[^}]*touch-action: manipulation/.test(css), 'M6: rows suppress selection and the tap flash')
  assert(/:focus-visible \{\s*outline: 2px solid hsl\(var\(--foreground\)\)/.test(css), 'H6: focus is an ink ring')
  const cl = readLF('src/components/fuel/Checklist.tsx')
  assert(/className="text-foreground inline-flex items-center gap-1" aria-label=\{`save state/.test(cl), 'H6: the "saved" tag is ink')
}

// ── L1 / M1 ──
{
  const pg = readLF('src/app/fuel/page.tsx')
  assert(/min-h-\[44px\] min-w-\[44px\] text-\[12px\] lowercase" onClick=\{\(\) => setStep\(list && !stale \? 'list' : 'plan'\)\}>back/.test(pg), 'L1: back is a 44px target')
  assert(/px-1 min-h-\[44px\]" onClick=\{\(\) => setAhead\(true\)\}>planning ahead\?/.test(pg), 'L1: "planning ahead?" is a 44px target')
  assert(/min-w-\[44px\] min-h-\[44px\][^"]*" onClick=\{[^}]*\}\)\}>×<\/button>/.test(readLF('src/components/fuel/IntakeForm.tsx')), 'L1: × is a 44px target')
  assert(/pb-36 \[scroll-padding-bottom:96px\]/.test(pg), 'M1: the page scrolls clear of the nav')
}

console.log(failures ? `\nfuel-polish: ${failures} of ${failures + passes} checks FAILED` : `fuel-polish: ${passes} checks passed — one named commit above the nav, real checkboxes, quantities on one line, ink focus`)
process.exit(failures ? 1 : 0)
