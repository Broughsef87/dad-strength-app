// ── Staples and snacks to start from (FOR-442) ───────────────────────────────
// A curated list, two dials, and he picks. What he keeps becomes ordinary
// staples (FOR-240): on every list built from now on, stopped with one tap.
// Nothing here is chosen by a model, and nothing here is a dinner ingredient
// under its own name, so a starter line never doubles one the menu already
// buys. Pure: dials in, items out.

type Contains = 'meat' | 'dairy' | 'gluten' | 'nuts'
export type Diet = 'protein' | 'vegetarian' | 'no-dairy' | 'no-gluten' | 'no-nuts'
export type Treats = 0 | 1 | 2
export interface StarterItem {
  item: string
  section: string
  kind: 'staple' | 'snack'
  /** What it usually contains. When brands differ, it is listed: the dial leaves out too much, never too little. */
  contains?: Contains[]
  /** Offered from this treats level up. Absent: not a treat. */
  treat?: 1 | 2
  /** Offered only with the high protein dial on. */
  protein?: true
  /** Lasts for weeks, so it starts unticked. */
  lasts?: true
}

export const DIETS: Array<{ id: Diet; label: string }> = [
  { id: 'protein', label: 'high protein' },
  { id: 'vegetarian', label: 'vegetarian' },
  { id: 'no-dairy', label: 'no dairy' },
  { id: 'no-gluten', label: 'no gluten' },
  { id: 'no-nuts', label: 'no nuts' },
]
export const TREATS: Array<{ level: Treats; label: string }> = [{ level: 0, label: 'none' }, { level: 1, label: 'a few' }, { level: 2, label: 'plenty' }]

export const STARTER: StarterItem[] = [
  { item: 'bananas', section: 'Produce', kind: 'staple' },
  { item: 'blueberries', section: 'Produce', kind: 'staple' },
  { item: 'breakfast eggs', section: 'Dairy', kind: 'staple' },
  { item: 'milk', section: 'Dairy', kind: 'staple', contains: ['dairy'] },
  { item: 'breakfast yogurt', section: 'Dairy', kind: 'staple', contains: ['dairy'] },
  { item: 'sliced cheese', section: 'Dairy', kind: 'staple', contains: ['dairy'] },
  { item: 'cottage cheese', section: 'Dairy', kind: 'staple', contains: ['dairy'], protein: true },
  { item: 'deli turkey', section: 'Meat & Seafood', kind: 'staple', contains: ['meat', 'dairy', 'gluten'] },
  { item: 'bread', section: 'Pantry', kind: 'staple', contains: ['gluten'] },
  { item: 'coffee', section: 'Pantry', kind: 'staple', lasts: true },
  { item: 'oats', section: 'Pantry', kind: 'staple', contains: ['gluten'], lasts: true },
  { item: 'peanut butter', section: 'Pantry', kind: 'staple', contains: ['nuts'], lasts: true },
  { item: 'protein powder', section: 'Pantry', kind: 'staple', contains: ['dairy', 'gluten'], protein: true, lasts: true },
  { item: 'mandarins', section: 'Produce', kind: 'snack' },
  { item: 'strawberries', section: 'Produce', kind: 'snack' },
  { item: 'snack apples', section: 'Produce', kind: 'snack' },
  { item: 'mini cheese rounds', section: 'Dairy', kind: 'snack', contains: ['dairy'] },
  { item: 'hummus', section: 'Dairy', kind: 'snack' },
  { item: 'protein bars', section: 'Snacks', kind: 'snack', contains: ['dairy', 'gluten', 'nuts'] },
  { item: 'mixed nuts', section: 'Snacks', kind: 'snack', contains: ['nuts'], lasts: true },
  { item: 'beef jerky', section: 'Snacks', kind: 'snack', contains: ['meat', 'gluten'], protein: true },
  { item: 'popcorn', section: 'Snacks', kind: 'snack', contains: ['dairy'], treat: 1 },
  { item: 'dark chocolate', section: 'Snacks', kind: 'snack', contains: ['dairy', 'nuts'], treat: 1 },
  { item: 'chewy bars', section: 'Snacks', kind: 'snack', contains: ['dairy', 'gluten', 'nuts'], treat: 1 },
  { item: 'tortilla chips', section: 'Snacks', kind: 'snack', treat: 2 },
  { item: 'cookies', section: 'Snacks', kind: 'snack', contains: ['dairy', 'gluten', 'nuts'], treat: 2 },
  { item: 'ice cream', section: 'Frozen', kind: 'snack', contains: ['dairy', 'gluten', 'nuts'], treat: 2 },
]

const LEAVES_OUT: Partial<Record<Diet, Contains>> = { vegetarian: 'meat', 'no-dairy': 'dairy', 'no-gluten': 'gluten', 'no-nuts': 'nuts' }
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** What the dials offer, without what is already on every list. */
export function starterFor(diets: Diet[], treats: Treats, already: string[] = []): StarterItem[] {
  const out = diets.map((d) => LEAVES_OUT[d])
  return STARTER.filter((s) =>
    !(s.contains ?? []).some((c) => out.includes(c)) &&
    (s.treat ?? 0) <= treats &&
    (!s.protein || diets.includes('protein')) &&
    !already.some((a) => same(a, s.item)))
}

/** The aisle it goes in, in this household's walk: its own when they walk it, otherwise the usual fallback. */
export const starterSection = (s: StarterItem, sectionOrder: string[], fallback: string): string => (sectionOrder.includes(s.section) ? s.section : fallback)

// Asked once per phone. Having any staple is the other way it has been answered.
const KEY = 'dad-strength-fuel-starter'
export const starterAnswered = (): boolean => { try { return localStorage.getItem(KEY) === 'done' } catch { return false } }
export const answerStarter = (): void => { try { localStorage.setItem(KEY, 'done') } catch { /* it asks again next time */ } }
