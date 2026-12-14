// Runnable check for src/lib/fuel/buyable.ts — list amounts you can buy (FOR-439, H5).
//   npx tsx scripts/checks/fuel-buyable.mjs
//
// The audit found the list asking for "0.75 cup dry chicken stock" and "1.5
// onion". The list shows what goes in the cart; the recipe keeps exact
// amounts. Its own file, so a revert of the list wiring cannot take it along.

import { readFileSync } from 'node:fs'
const { buyableQty, exactQty } = await import('../../src/lib/fuel/buyable.ts')

let pass = 0
const fails = []
const eq = (label, a, b) => (Object.is(a, b) ? pass++ : fails.push(`${label} — got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`))

// Whole things are bought whole.
eq('1.5 onions → 2', buyableQty({ item: 'yellow onion', qty: 1.5, unit: 'each' }), '2')
eq('0.5 avocado → 1', buyableQty({ item: 'avocado', qty: 0.5, unit: 'each' }), '1')
eq('3 limes stay 3', buyableQty({ item: 'lime', qty: 3, unit: 'each' }), '3')
eq('float dust does not add one (2.0000001 → 2)', buyableQty({ item: 'lemon', qty: 0.1 + 0.2 + 1.7, unit: 'each' }), '2')
eq('4 eggs → 4', buyableQty({ item: 'egg', qty: 4, unit: 'each' }), '4')
eq('9 eggs → a dozen', buyableQty({ item: 'egg', qty: 9, unit: 'each' }), '9 · 1 dozen')
eq('14 eggs → 2 dozen', buyableQty({ item: 'eggs', qty: 14, unit: 'each' }), '14 · 2 dozen')
eq('2.5 cloves → 3 cloves', buyableQty({ item: 'garlic', qty: 2.5, unit: 'clove' }), '3 cloves')
eq('a hair of garlic is 1 clove, singular', buyableQty({ item: 'garlic', qty: 1e-12, unit: 'clove' }), '1 clove')
eq('nothing to buy stays 0, not a rounded-up 1', buyableQty({ item: 'yellow onion', qty: 0, unit: 'each' }), '0 each')
eq('0 cups stock is no carton', buyableQty({ item: 'chicken stock', qty: 0, unit: 'cup' }), '0 cup')

// Stock comes in 32 oz cartons; canned tomatoes in 14.5 oz cans.
eq('0.75 cup stock → 1 carton', buyableQty({ item: 'chicken stock', qty: 0.75, unit: 'cup dry' }), '1 carton (32 oz)')
eq('6 cups stock → 2 cartons', buyableQty({ item: 'beef stock', qty: 6, unit: 'cup dry' }), '2 cartons (32 oz)')
eq('4 cups stock → exactly 1 carton', buyableQty({ item: 'chicken stock', qty: 4, unit: 'cup dry' }), '1 carton (32 oz)')
eq('2 cups crushed tomatoes → 2 cans', buyableQty({ item: 'crushed tomatoes', qty: 2, unit: 'cup dry' }), '2 cans (14.5 oz)')
eq('14 oz crushed tomatoes → 1 can', buyableQty({ item: 'crushed tomatoes', qty: 14, unit: 'oz' }), '1 can (14.5 oz)')
eq('fire-roasted diced → cans', buyableQty({ item: 'fire-roasted diced tomatoes', qty: 1, unit: 'cup dry' }), '1 can (14.5 oz)')
eq('fresh tomatoes are not cans', buyableQty({ item: 'tomato', qty: 2, unit: 'each' }), '2')
eq('cherry tomatoes stay ounces', buyableQty({ item: 'cherry tomato', qty: 10, unit: 'oz' }), '10 oz')

// "dry" only where it means something.
eq('rice keeps dry', buyableQty({ item: 'jasmine rice', qty: 1.5, unit: 'cup dry' }), '1.5 cup dry')
eq('black beans keep dry', buyableQty({ item: 'black beans', qty: 1, unit: 'cup dry' }), '1 cup dry')
eq('lentils keep dry', buyableQty({ item: 'brown lentils', qty: 1, unit: 'cup dry' }), '1 cup dry')
eq('orzo keeps dry', buyableQty({ item: 'acini di pepe or orzo', qty: 1, unit: 'cup dry' }), '1 cup dry')
eq('a non-dry cup loses "dry"', buyableQty({ item: 'frozen peas', qty: 1, unit: 'cup dry' }), '1 cup')

// No rule → the exact amount, unchanged.
eq('ounces unchanged', buyableQty({ item: 'asparagus', qty: 10, unit: 'oz' }), '10 oz')
eq('pounds shown past 16 oz', buyableQty({ item: 'chicken thigh', qty: 24, unit: 'oz' }), '24 oz · 1.5 lb')
eq('teaspoons unchanged', buyableQty({ item: 'cumin', qty: 2, unit: 'tsp' }), '2 tsp')
eq('exact keeps the fraction', exactQty({ qty: 0.75, unit: 'cup dry' }), '0.8 cup dry')
eq('exact onion keeps 1.5', exactQty({ qty: 1.5, unit: 'each' }), '1.5 each')

// The list is wired to it; stock on hand is not (2 cups on hand is not "1 carton").
const checklist = readFileSync(new URL('../../src/components/fuel/Checklist.tsx', import.meta.url), 'utf8')
eq('the list formats amounts through buyableQty', /export const fmtQty = [^\n]*buyableQty\(/.test(checklist), true)
const have = readFileSync(new URL('../../src/components/fuel/HaveStep.tsx', import.meta.url), 'utf8')
eq('stock on hand stays exact', /exactQty as fmtQty/.test(have), true)

// H2 step chips (Antigravity on #135): a done chip shows no locked tooltip, and a busy hold says it is busy.
const fuelPage = readFileSync(new URL('../../src/app/fuel/page.tsx', import.meta.url), 'utf8')
eq('a done chip carries no locked tooltip', /title=\{locked && !current && !done \? why : undefined\}/.test(fuelPage), true)
eq('a chip held by a save says so, not a met prerequisite', /const why = busy \? 'one moment, saving' :/.test(fuelPage), true)

if (fails.length) {
  console.error(`fuel-buyable: ${fails.length} of ${pass + fails.length} checks FAILED`)
  for (const f of fails) console.error('  - ' + f)
  process.exit(1)
}
console.log(`fuel-buyable: ${pass} checks passed — the list shows what goes in the cart; recipes and stock on hand stay exact`)
