// ── Fuel: have / need, on the list itself (FOR-446) ─────────────────────────
// "What do you already have?" was a step of its own before the list. Now "use
// this menu" builds the list at once and every row carries a have/need switch.
//
// Two halves, both pure:
//   1. a tap on the list → how each line it touches now stands (`HaveLine`),
//      written to the stored row by one database function;
//   2. the next build → the rows on hand it starts from (`rowsForBuild`), with
//      what he said on the list folded in, so a rebuilt menu keeps his answers.
// Amounts always come from the solver (onhand.ts), never worked out here.
import type { Household, InventoryItem, ListItem, MealRow, Plan } from './types'
import { HAVE_IT_REASON } from './solve'
import { isCustom, solverLines } from './custom'
import { clearLine, draftList, lineStates, listWith, markHave, pantryBasics, putBack, rememberRows, setSome, startRows, type PriorBuild } from './onhand'

const norm = (s: string) => s.trim().toLowerCase()
const same = (a: Pick<ListItem, 'item'>, b: Pick<ListItem, 'item'>) => norm(a.item) === norm(b.item)

/** How one line stands after a tap: exactly what the database writes onto it. */
export interface HaveLine {
  key: string
  stocked: boolean
  stocked_reason: string | null
  qty: number
  said: 'have' | 'need' | 'some'
  some: number | null
}

/** Every solver line at its full amount, by key: what a line goes back to when he needs it after all. */
export function fullLines(household: Household, meals: MealRow[], plan: Plan): Map<string, ListItem> {
  return new Map(draftList(household, meals, plan).items.map((l) => [l.key, l]))
}

/** "have": nothing to buy. "need": the whole amount — none at all shown when the library no longer has the line. */
export function sayHave(line: Pick<ListItem, 'key'>, have: boolean, full: Map<string, ListItem>): HaveLine[] {
  return [have
    ? { key: line.key, stocked: true, stocked_reason: HAVE_IT_REASON, qty: 0, said: 'have', some: null }
    : { key: line.key, stocked: false, stocked_reason: null, qty: full.get(line.key)?.qty ?? 0, said: 'need', some: null }]
}

/**
 * "only some": this much of the ingredient is in the kitchen. It is everything
 * on hand of it, so every line of that ingredient is worked out again — what
 * the first shop does not use goes on to the second. Zero is a need.
 */
export function saySome(line: ListItem, amount: number, household: Household, meals: MealRow[], plan: Plan): HaveLine[] {
  const full = fullLines(household, meals, plan)
  const own = full.get(line.key)
  if (!own || !(Number.isFinite(amount) && amount > 0)) return sayHave(line, false, full)
  return listWith(household, meals, plan, setSome([], own, amount)).items.filter((l) => same(l, own))
    .map((l) => ({ key: l.key, stocked: l.stocked, stocked_reason: l.stocked_reason ?? null, qty: l.qty, said: 'some' as const, some: amount }))
}

/** What of a line he already has, in the line's unit, when it is still partly bought. Null when nothing is, or the full amount is not known. */
export function onHandOf(line: ListItem, full: Map<string, ListItem>): number | null {
  const whole = full.get(line.key)
  if (!whole || line.stocked || isCustom(line)) return null
  const covered = Math.round((whole.qty - line.qty) * 100) / 100
  return covered > 0 ? covered : null
}

/**
 * The rows on hand a build starts from: what the household saved, what the
 * last list was told, then what is remembered and the pantry basics — the
 * same defaults step 2 opened with (FOR-440).
 *
 * `rebuild` is whether this build replaces the list those answers were given
 * on. A "have" there is about that list's own lines, so only a rebuild takes
 * it as a tick; another week remembers it through rememberRows. `savedSince`
 * is stock counted afresh in settings after that list was built: the newer
 * word, so nothing said on the list changes the stock.
 */
export function rowsForBuild(o: { household: Household; meals: MealRow[]; plan: Plan; prior: PriorBuild | null; last: ListItem[] | null; rebuild: boolean; savedSince: boolean }): InventoryItem[] {
  const { household, meals, plan } = o
  const draft = draftList(household, meals, plan).items
  const byKey = new Map(draft.map((l) => [l.key, l]))
  const last = o.last ? solverLines(o.last) : null
  const states = (rows: InventoryItem[]) => lineStates(draft, listWith(household, meals, plan, rows))
  let rows = startRows(household.inventory, draft, true, o.prior)

  if (last && !o.savedSince) {
    // Amounts first: a number is everything on hand of that ingredient, and
    // what was said about single lines since goes on top of it.
    const counted = new Set<string>()
    for (const l of last) {
      if (l.said !== 'some' || !(l.some && l.some > 0) || counted.has(norm(l.item))) continue
      counted.add(norm(l.item))
      rows = setSome(rows, l, l.some)
    }
    for (const l of last.filter((x) => x.said === 'need')) {
      const d = byKey.get(l.key)
      if (o.rebuild && d) {
        // A tick comes off first, then the stock behind it, until the line is
        // bought in full. What the stock covers of its other lines is kept.
        for (let i = 0; i < 2 && (states(rows).get(d.key)?.buying ?? d.qty) < d.qty; i++) {
          const st = states(rows)
          rows = putBack(rows, d, draft.map((line) => ({ line, state: st.get(line.key) ?? { have: false, buying: line.qty } })))
        }
      } else if (last.filter((x) => same(x, l)).every((x) => x.said === 'need')) {
        rows = clearLine(rows, l)
      }
    }
  }
  if (last && o.rebuild) for (const l of last) {
    const d = l.said === 'have' ? byKey.get(l.key) : undefined
    if (!d) continue
    const st = states(rows).get(d.key)
    if (st && !st.have) rows = markHave(rows, d, st.buying)
  }
  return rememberRows(rows, draft, pantryBasics(meals), last ? { items: last } : null, household.inventory).rows
}
