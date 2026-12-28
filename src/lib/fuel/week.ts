// ── Fuel: which day each dinner is on (FOR-441) ─────────────────────────────
// A plan holds its dinners and which week each is in. The day is one array
// beside them (fuel_plans.dinner_days), counted from the plan's Monday: 0 is
// that Monday, 7 the second Monday of a fortnight. Every build
// stores them (settleDays); null is a plan from before that, and the spread
// below stands. Pure: the store does the I/O.
//
// A dinner moves within its own week only. The second week's fresh food is
// bought on the second trip, so a move across would cook what is not there.
import type { ListItem, MealRow, PlanEntry } from './types'
import { daysInto, newestVersion, type CycleRow } from './cycle'

type Keeps = Pick<MealRow, 'slug' | 'perishable_within_days'>

/** The first day of a week a dinner can still be put on, for a plan made `madeOn`: a Wednesday plan has no Monday left. */
function firstOpen(week: number, weekStart: string, madeOn: Date | null, dinners: number): number {
  const into = madeOn ? daysInto(weekStart, madeOn) - (week - 1) * 7 : 0
  // Never so late that the dinners do not fit.
  return Math.max(0, Math.min(into, 7 - dinners))
}

/**
 * The spread nobody chose: each week's dinners across its days, what spoils
 * soonest first. The same plan always gives the same days.
 */
export function spreadDays(entries: PlanEntry[], meals: Keeps[], weekStart: string, madeAt?: string | null): number[] {
  const keeps = new Map(meals.map((m) => [m.slug, m.perishable_within_days ?? Infinity]))
  const madeOn = madeAt ? new Date(madeAt) : null
  const days = new Array<number>(entries.length).fill(0)
  for (const week of [1, 2]) {
    const at = entries.flatMap((e, i) => (e.week === week ? [i] : []))
      .sort((a, b) => (keeps.get(entries[a].slug) ?? Infinity) - (keeps.get(entries[b].slug) ?? Infinity) || a - b)
    const from = firstOpen(week, weekStart, madeOn, at.length)
    at.forEach((i, n) => { days[i] = (week - 1) * 7 + from + Math.floor((n * (7 - from)) / at.length) })
  }
  return days
}

/** Stored days the plan can be read by: one per dinner, each in its week, no two alike. */
export function daysFit(days: unknown, entries: PlanEntry[]): days is number[] {
  return Array.isArray(days) && days.length === entries.length && new Set(days).size === days.length
    && days.every((d, i) => Number.isInteger(d) && d >= 0 && Math.floor(d / 7) + 1 === entries[i].week)
}

export interface DayPlan { week_start: string; meal_ids: PlanEntry[]; dinner_days?: unknown; created_at?: string; before?: DayPlan }

/**
 * The version whose nights a plan with none of its own takes over: the newest
 * earlier one that has them stored, else the one just before it. A build writes
 * its version first and its nights second, so a tab closed in between leaves a
 * newest plan with none, and every reader finds them again through this.
 */
export function versionBefore<T extends DayPlan & { version: number }>(plan: T, rows: T[]): T | undefined {
  const earlier = rows.filter((r) => r.week_start === plan.week_start && r.version < plan.version).sort((a, b) => b.version - a.version)
  return earlier.find((r) => daysFit(r.dinner_days, r.meal_ids)) ?? earlier[0]
}

const spreadOf = (plan: DayPlan, meals: Keeps[]) => spreadDays(plan.meal_ids, meals, plan.week_start, plan.created_at)

/** The day of every dinner on a plan, in the plan's own order: stored, else carried from the version before, else the spread. */
export function dinnerDays(plan: DayPlan, meals: Keeps[]): number[] {
  return daysFit(plan.dinner_days, plan.meal_ids) ? plan.dinner_days : plan.before ? carryDays(plan.before, plan, meals) : spreadOf(plan, meals)
}

/** One dinner to another day of its week. A dinner already there takes the day it left. */
export function moveDinner(days: number[], index: number, to: number): number[] {
  const from = days[index]
  if (from === undefined || Math.floor(from / 7) !== Math.floor(to / 7)) return days
  return days.map((d, i) => (i === index ? to : d === to ? from : d))
}

/** A menu rebuilt mid-week: a dinner still on it keeps its day, and the new ones take the days left over. */
export function carryDays(old: DayPlan, next: DayPlan, meals: Keeps[]): number[] {
  const had = dinnerDays(old, meals), fresh = spreadOf(next, meals)
  const spare = old.meal_ids.map((e, i) => ({ slug: e.slug, week: e.week, day: had[i] }))
  const out = next.meal_ids.map((e) => {
    const k = spare.findIndex((s) => s.slug === e.slug && s.week === e.week)
    return k < 0 ? -1 : spare.splice(k, 1)[0].day
  })
  const taken = new Set(out)
  const today = next.created_at ? daysInto(next.week_start, new Date(next.created_at)) : 0
  return out.map((d, i) => {
    if (d >= 0) return d
    const first = (next.meal_ids[i].week - 1) * 7
    // The day the spread gave it if free, then the days after it, then the earlier ones.
    // A day already gone when the menu was rebuilt comes last (FOR-549).
    const near = [...Array(7).keys()].map((n) => first + ((fresh[i] - first + n) % 7))
    const order = [...near.filter((x) => x >= today), ...near.filter((x) => x < today)]
    const day = order.find((x) => !taken.has(x)) ?? fresh[i]
    taken.add(day)
    return day
  })
}

/** The date of a day of the plan, at local midnight. */
export function dateOf(weekStart: string, day: number): Date {
  const [y, m, d] = weekStart.split('-').map(Number)
  return new Date(y, m - 1, d + day)
}

/**
 * The plan today's dinner is on, and which day of it today is. Not
 * activeCycle: that one hands Sunday to the plan starting tomorrow, and
 * Sunday's dinner belongs to the week that is ending.
 */
export function planForToday<T extends CycleRow>(rows: T[], today: Date): { plan: T; day: number } | null {
  const covers = [...new Set(rows.map((r) => r.week_start))]
    .map((start) => newestVersion(rows, start) as T)
    .map((plan) => ({ plan, day: daysInto(plan.week_start, today) }))
    .filter(({ plan, day }) => day >= 0 && day < Math.max(7, plan.shop_cadence_days))
  return covers.sort((a, b) => b.plan.week_start.localeCompare(a.plan.week_start))[0] ?? null
}

/** The main shop is done: something was to buy, and all of it is bought. The second trip is next week's. */
export function shopped(items: ListItem[]): boolean {
  const buy = items.filter((i) => !i.stocked && !i.second_trip)
  return buy.length > 0 && buy.every((i) => i.checked)
}

/** A dinner's name: the library's, else what the plan recorded, else its id in words. */
export function dinnerName(entry: PlanEntry, meals: Pick<MealRow, 'slug' | 'name'>[]): string {
  return meals.find((m) => m.slug === entry.slug)?.name ?? entry.as_planned?.name ?? entry.slug.replace(/^.*~/, '').replace(/-/g, ' ')
}

/** Where a meal's recipe opens from outside Fuel, at the servings the night cooks. */
export const recipeHref = (slug: string, servings: number): string => `/fuel?recipe=${encodeURIComponent(slug)}&servings=${servings}`
