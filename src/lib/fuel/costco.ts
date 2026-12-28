// ── Shopping at Costco (FOR-442) ─────────────────────────────────────────────
// The pack a Costco shopper picks up, beside what the dinners need. Display
// only, like buyable.ts: nothing stored changes, a tick made in one view is
// the same tick in the other, and recipes keep their own amounts.
//
// Pack sizes were read on 2026-12-27 from app.warehouserunner.com, which lists
// what warehouses carry. They vary by warehouse, and the switch says so. An
// item with no known pack keeps its normal amount: chicken, beef and fish are
// sold by the pound there, so the pounds needed are the useful number.
import type { ListItem } from './types'

interface Pack {
  /** Item names it covers, as the library or the starter list writes them. */
  items: string[]
  pack: string
  /** How much one pack holds, by the unit the list counts in. Absent: only the size is known. */
  holds?: Record<string, number>
}

// Counts marked "about" are ours, not the label's: the bag is sold by weight and
// the list counts pieces, so each is set low rather than leave a dinner short.
const PACKS: Pack[] = [
  { items: ['broccoli'], pack: '3 lb bag', holds: { oz: 48 } },
  { items: ['green beans'], pack: '2 lb bag', holds: { oz: 32 } },
  { items: ['asparagus'], pack: '2.25 lb pack', holds: { oz: 36 } },
  { items: ['brussels sprouts'], pack: '2 lb bag', holds: { oz: 32 } },
  { items: ['baby potatoes'], pack: '5 lb bag', holds: { oz: 80 } },
  { items: ['cilantro'], pack: '1 lb bag', holds: { oz: 16 } },
  { items: ['bell pepper'], pack: '6 pack', holds: { each: 6 } },
  { items: ['avocado'], pack: '6 pack', holds: { each: 6 } },
  { items: ['english cucumber'], pack: '3 pack', holds: { each: 3 } },
  { items: ['lemon'], pack: '5 lb bag', holds: { each: 15 } },
  { items: ['lime'], pack: '3 lb bag', holds: { each: 15 } }, // about
  { items: ['yellow onion', 'red onion'], pack: '10 lb bag', holds: { each: 14 } }, // about
  { items: ['russet potato'], pack: '10 lb bag', holds: { each: 12 } }, // about
  { items: ['sweet potato'], pack: '6.5 lb bag', holds: { each: 8 } }, // about
  { items: ['carrot'], pack: '6 lb bag', holds: { each: 25 } }, // about
  { items: ['garlic'], pack: '2 lb bag', holds: { clove: 100 } }, // about
  { items: ['ground turkey 93/7'], pack: '4 packs of 1.67 lb', holds: { oz: 106 } },
  { items: ['raw shrimp, peeled'], pack: '2 lb bag', holds: { oz: 32 } },
  { items: ['egg', 'breakfast eggs'], pack: '2 dozen', holds: { each: 24 } },
  { items: ['butter'], pack: '4 lb pack', holds: { tbsp: 128 } },
  { items: ['greek yogurt', 'nonfat greek yogurt', 'breakfast yogurt'], pack: '48 oz tub', holds: { oz: 48 } },
  { items: ['chicken stock'], pack: 'case of 6 cartons', holds: { 'cup dry': 24, cup: 24 } },
  { items: ['crushed tomatoes'], pack: 'case of 8 cans (28 oz)', holds: { oz: 224 } },
  { items: ['rice', 'jasmine rice'], pack: '25 lb bag', holds: { 'cup dry': 55 } }, // about
  { items: ['olive oil'], pack: '2 l bottle', holds: { tbsp: 135, tsp: 405 } },
  // The starter list's own things: no amount on the line, so the size alone.
  { items: ['bananas'], pack: '3 lb bunch' },
  { items: ['mandarins'], pack: '4 lb bag' },
  { items: ['snack apples'], pack: '5 lb bag' },
  { items: ['strawberries'], pack: '2 lb box' },
  { items: ['blueberries'], pack: '18 oz box' },
  { items: ['milk'], pack: '3 half gallons' },
  { items: ['cottage cheese'], pack: '48 oz tub' },
  { items: ['sliced cheese'], pack: '2 lb pack' },
  { items: ['mini cheese rounds'], pack: '36 pack' },
  { items: ['coffee'], pack: '48 oz can' },
  { items: ['peanut butter'], pack: '2 jars (48 oz)' },
  { items: ['oats'], pack: '10 lb box' },
  { items: ['protein bars'], pack: '20 pack' },
  { items: ['chewy bars'], pack: '42 pack' },
  { items: ['mixed nuts'], pack: '40 oz jar' },
]
const BY_ITEM = new Map(PACKS.flatMap((p) => p.items.map((i) => [i, p] as const)))
/** Every name with a pack, so the check can hold each to a name the list really uses. */
export const COSTCO_ITEMS = [...BY_ITEM.keys()]

/** What to pick up at Costco for one line, or null when no pack is known for it in the unit it is counted in. */
export function costcoPack(i: Pick<ListItem, 'item' | 'qty' | 'unit' | 'second_trip'>): string | null {
  // The second shop is the small one at the local store: fresh fish and
  // produce bought close to the night. It is never a bulk shop.
  if (i.second_trip) return null
  const p = BY_ITEM.get(i.item.trim().toLowerCase())
  if (!p) return null
  if (!(i.qty > 0)) return p.pack
  const holds = p.holds?.[i.unit]
  if (!holds) return null
  const n = Math.ceil(i.qty / holds - 1e-9)
  return n <= 1 ? p.pack : `${n} × ${p.pack}`
}

/**
 * The walk. Costco publishes none and it differs by building; this is the
 * order shoppers most often describe, cold and fresh around the outside, then
 * the dry aisles. A section it does not name keeps the household's own order,
 * after these.
 */
const COSTCO_WALK = ['Produce', 'Meat & Seafood', 'Dairy', 'Frozen', 'Pantry', 'Snacks']
export const costcoOrder = (household: string[]): string[] => [...COSTCO_WALK, ...household.filter((s) => !COSTCO_WALK.includes(s))]

// Which store he shops at is this phone's business, like the theme: no row, no
// migration, and a storage that refuses simply means the usual list.
const KEY = 'dad-strength-fuel-costco'
export const readCostco = (): boolean => { try { return localStorage.getItem(KEY) === 'on' } catch { return false } }
export const writeCostco = (on: boolean): void => { try { if (on) localStorage.setItem(KEY, 'on'); else localStorage.removeItem(KEY) } catch { /* the switch still works until reload */ } }
