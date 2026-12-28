// ── Fuel: the I/O edge ───────────────────────────────────────────────────────
// Everything that touches Supabase for Fuel lives here, thin, so the solver
// and the tick model stay pure. The ROW is authoritative for check state
// (ticks.ts): the only write to items[].checked goes through the database
// function fuel_set_item_checked, which returns the whole row's items. A
// new version is ONE database call, fuel_create_version, which inserts the
// plan and its list in the same transaction and picks the version number
// under the unique constraint — no orphan plan, no client-side race.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Household, ListItem, MealRow, Plan, RotationMealRow, RotationRow } from './types'
import { buildShoppingList, householdFor } from './solve'
import { ownMealFields, ownMealRow, type OwnMealDraft } from './ownMeal'
import { snapshot, type RulesSnapshot } from './version'
import { withoutRecord } from './record'
import type { StapleRow } from './custom'
import type { HaveLine } from './havelist'
import { dinnerDays, dinnerName, planForToday, versionBefore, type DayPlan } from './week'
import { activeCycle, historyFloor, upcomingCycle, type CycleRow } from './cycle'

// The client util returns a stub when env is missing (build time); this is
// the loosest shape both satisfy.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = SupabaseClient<any, any, any> | any

export const DEFAULT_SECTION_ORDER = ['Produce', 'Meat & Seafood', 'Snacks', 'Dairy', 'Pantry', 'Frozen']

export const DEFAULT_HOUSEHOLD: Household = {
  people_count: 2,
  nights_per_week: 4,
  cook_cap_minutes: 30,
  shop_cadence_days: 14,
  prep_diversion_pct: 0,
  dietary_rules: {
    protein_floor_g_per_person: 40,
    fish_per_week: 1,
    ground_turkey_per_week: 1,
    steak_per_month: 2,
    no_tilapia: false,
    vegetable_every_night: true,
    minimal_added_fat: false,
    frugal_reuse: true,
  },
  inventory: [],
  store_section_order: DEFAULT_SECTION_ORDER,
}

/** Postgres/PostgREST codes that mean "the migration is not applied here". */
export function isMissingTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false
  return err.code === '42P01' || err.code === 'PGRST205' || err.code === 'PGRST202' || /relation .* does not exist|Could not find the (table|function)/i.test(err.message ?? '')
}

const PLAN_COLUMNS = 'id, week_start, version, meal_ids, rules_snapshot, created_at'

export interface PlanRow {
  id: string
  week_start: string
  version: number
  meal_ids: Plan['entries']
  rules_snapshot: RulesSnapshot
  /** The menu this version was built from, as the database recorded it (FOR-279). Null on a plan built from no menu, or before the column existed. */
  rotation_slug?: string | null
  /** The day each dinner is on (FOR-441, week.ts). Null or absent: never stored, so the spread stands. */
  dinner_days?: number[] | null
  /** Not a column: the version whose nights this one takes while it has none stored (versionBefore). */
  before?: DayPlan
  /** Not a column: built here, but the nights it took over could not be read or another tab changed them. No dinner moves until it is read again. */
  nights_unread?: true
  /** When this version was built — the inventory's freshness is judged against it (Codex, round 17). */
  created_at?: string
}

export interface ListRow {
  id: string
  plan_id: string
  version: number
  items: ListItem[]
  updated_at: string
}

const MEAL_COLUMNS = 'slug, name, protein_cut, spice_profile, format, active_cook_minutes, total_minutes, servings, protein_g_per_person, perishable_within_days, rotation_note, ingredients'

/** What a meal row reads as once own meals (FOR-242) and recipes (FUEL-RECIPES) are both applied. */
const OWN_MEAL_COLUMNS = `${MEAL_COLUMNS}, user_id, steps`

/** PostgREST codes that mean "this column is not there yet" — the own-meals migration is not applied (FOR-242). */
export function isMissingColumn(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false
  return err.code === '42703' || err.code === 'PGRST204' || /column .* does not exist|Could not find the .* column/i.test(err.message ?? '')
}

/**
 * The library: the seeded meals plus this athlete's own, in ONE read (FOR-242).
 * Row security decides which rows come back — user_id IS NULL is the seeded
 * library and a value is the athlete's own — so nothing here filters by owner
 * and nothing downstream branches on where a meal came from.
 *
 * Before the own-meals migration is applied there is no user_id column and
 * there are no own meals, so the library reads exactly as it always did. That
 * is never "not ready"; any other failure is reported.
 *
 * The recipes ride along in the same read (FUEL-RECIPES): `steps` is one more
 * column of the one row, not a second fetch when a meal is opened. Before the
 * steps migration is applied the column is not there, every meal reads as it
 * did, and the recipe view says "no steps yet".
 */
export async function loadMeals(db: Db): Promise<{ meals: MealRow[]; error: { code?: string; message?: string } | null }> {
  let { data, error } = await db.from('fuel_meals').select(OWN_MEAL_COLUMNS).eq('active', true).order('slug')
  // Each column that may not be there yet comes off in the order it arrived:
  // the recipes first (FUEL-RECIPES), then the owner (FOR-242).
  if (error && isMissingColumn(error)) ({ data, error } = await db.from('fuel_meals').select(`${MEAL_COLUMNS}, user_id`).eq('active', true).order('slug'))
  if (error && isMissingColumn(error)) ({ data, error } = await db.from('fuel_meals').select(MEAL_COLUMNS).eq('active', true).order('slug'))
  return { meals: (data ?? []) as MealRow[], error }
}

/**
 * A meal write as it was before recipes (FUEL-RECIPES). The app deploys on
 * merge and the steps migration is applied separately, so for a while the
 * column may not be there: a meal saved WITHOUT steps must go on saving exactly
 * as it did, and is retried once without the key. A meal saved WITH steps is
 * not retried — dropping what the athlete typed and reporting success would be
 * a silent loss — so that one fails and says so.
 */
function withoutSteps<T extends { steps?: unknown }>(row: T): Omit<T, 'steps'> {
  const rest = { ...row }
  delete rest.steps
  return rest
}

/**
 * Add a meal of the athlete's own. The slug is minted from the name ONCE, here,
 * and the database's CHECK refuses it if it is not in the owner's namespace.
 * The same name twice mints the same slug and the UNIQUE constraint refuses the
 * second — reported as words rather than as a constraint name.
 */
export async function createOwnMeal(db: Db, userId: string, draft: OwnMealDraft): Promise<{ meal: MealRow | null; error: { code?: string; message?: string } | null }> {
  const row = ownMealRow(userId, draft)
  if (!row) return { meal: null, error: { message: 'that name leaves nothing to build a slug from — give it a letter or a number' } }
  let { data, error } = await db.from('fuel_meals').insert(row).select(OWN_MEAL_COLUMNS).single()
  if (error && isMissingColumn(error) && !row.steps) ({ data, error } = await db.from('fuel_meals').insert(withoutSteps(row)).select(`${MEAL_COLUMNS}, user_id`).single())
  if (error?.code === '23505') return { meal: null, error: { code: error.code, message: `you already have a meal called "${draft.name.trim()}"` } }
  return { meal: (data as MealRow) ?? null, error }
}

/**
 * Edit one of the athlete's own meals. The SLUG IS NEVER TOUCHED, however the
 * name changes: fuel_rotation_meals.meal_slug references it, and fuel_plans and
 * stored lists carry it, so a rename that moved the slug would orphan a plan
 * the athlete has already shopped. Row security does the ownership check — a
 * seeded row is not visible to an UPDATE at all.
 *
 * THE CUT is refused by the database while a stored night WITHOUT A RECORD
 * stands on the meal: that night is still counted by resolving its slug against
 * the library as it stands now, so the edit would rewrite what last month
 * allowed. A night with a record is counted on the record, and does not freeze
 * anything (FOR-247). The form locks on the same predicate, and this is the
 * boundary that actually holds it — a stale second tab and a direct API call
 * both come through here (Codex r7).
 */
export async function updateOwnMeal(db: Db, slug: string, draft: OwnMealDraft): Promise<{ meal: MealRow | null; error: { code?: string; message?: string } | null }> {
  const fields = ownMealFields(draft)
  let { data, error } = await db.from('fuel_meals').update(fields).eq('slug', slug).select(OWN_MEAL_COLUMNS).single()
  if (error && isMissingColumn(error) && !fields.steps) ({ data, error } = await db.from('fuel_meals').update(withoutSteps(fields)).eq('slug', slug).select(`${MEAL_COLUMNS}, user_id`).single())
  return { meal: (data as MealRow) ?? null, error }
}

/**
 * Retire one of the athlete's own meals (FOR-242 AC6, FOR-247). RETIRE, NOT
 * DELETE — `active` flips and the row stays, because stored plans and lists
 * carry its slug. It then leaves every library read, so it cannot be picked,
 * and a plan rebuilt with it drops that night by name.
 *
 * Nothing else is written: this is the one field that changes, sent alone, so a
 * retire can never carry a stale copy of the rest of the meal with it. Row
 * security decides whose meal it is — a seeded row, or someone else's, is
 * invisible to an UPDATE and comes back as no row. The database refuses a meal
 * a night without a record still stands on, and says why in words.
 */
export async function retireOwnMeal(db: Db, slug: string): Promise<{ error: { code?: string; message?: string } | null }> {
  const { data, error } = await db.from('fuel_meals').update({ active: false }).eq('slug', slug).select('slug').maybeSingle()
  if (error) return { error }
  if (!data) return { error: { message: 'that meal is not one of yours to retire' } }
  return { error: null }
}

/**
 * The rotations and their membership (FOR-238) — library data, like the
 * meals, read once. Before the rotations migration is applied the tables do
 * not exist: Fuel runs exactly as it did, with no rotations and no switcher,
 * and that is never "not ready". Any other failure is reported.
 */
export async function loadRotations(db: Db): Promise<{ rotations: RotationRow[]; members: RotationMealRow[]; error: { code?: string; message?: string } | null }> {
  const [r, m] = await Promise.all([
    db.from('fuel_rotations').select('slug, name, sort_order, note').order('sort_order').order('slug'),
    db.from('fuel_rotation_meals').select('rotation_slug, meal_slug, week, sort_order').order('rotation_slug').order('sort_order'),
  ])
  const error = r.error ?? m.error
  if (error) return { rotations: [], members: [], error: isMissingTable(error) ? null : error }
  return { rotations: (r.data ?? []) as RotationRow[], members: (m.data ?? []) as RotationMealRow[], error: null }
}

export async function loadHousehold(db: Db, userId: string): Promise<{ household: Household | null; updatedAt: string | null; error: { code?: string; message?: string } | null }> {
  const { data, error } = await db.from('fuel_household').select('*').eq('user_id', userId).maybeSingle()
  if (!data) return { household: null, updatedAt: null, error }
  return {
    updatedAt: typeof data.updated_at === 'string' ? data.updated_at : null,
    household: {
      people_count: data.people_count,
      nights_per_week: data.nights_per_week,
      cook_cap_minutes: data.cook_cap_minutes,
      shop_cadence_days: data.shop_cadence_days,
      prep_diversion_pct: data.prep_diversion_pct,
      dietary_rules: { ...DEFAULT_HOUSEHOLD.dietary_rules, ...(data.dietary_rules ?? {}) },
      inventory: Array.isArray(data.inventory) ? data.inventory : [],
      store_section_order: Array.isArray(data.store_section_order) && data.store_section_order.length ? data.store_section_order : DEFAULT_SECTION_ORDER,
    },
    error,
  }
}

export async function saveHousehold(db: Db, userId: string, h: Household, expectedUpdatedAt?: string | null, expectedInventory?: Household['inventory']) {
  const row = {
    user_id: userId,
    people_count: h.people_count,
    nights_per_week: h.nights_per_week,
    cook_cap_minutes: h.cook_cap_minutes,
    shop_cadence_days: h.shop_cadence_days,
    prep_diversion_pct: h.prep_diversion_pct,
    dietary_rules: h.dietary_rules,
    inventory: h.inventory,
    store_section_order: h.store_section_order,
    updated_at: new Date().toISOString(),
  }
  // A settings page that loaded an older row must not write its inventory
  // over a newer count from another device. "Have it" leaves updated_at
  // unchanged, so the inventory this page loaded is checked as well.
  if (expectedUpdatedAt || expectedInventory) {
    let query = db.from('fuel_household').update(row).eq('user_id', userId)
    if (expectedUpdatedAt) query = query.eq('updated_at', expectedUpdatedAt)
    if (expectedInventory) query = query.eq('inventory', JSON.stringify(expectedInventory))
    const { data, error } = await query.select('updated_at').maybeSingle()
    if (error) return { error, updatedAt: null }
    if (!data) return { error: { message: 'Fuel settings were changed somewhere else since this page loaded — reload, then save again' }, updatedAt: null }
    return { error: null, updatedAt: typeof data.updated_at === 'string' ? data.updated_at : row.updated_at }
  }
  // No household was loaded, so this is the first save: insert, never upsert.
  // If another tab saved first, the primary key refuses this one.
  const saved = await db.from('fuel_household').insert(row).select('updated_at').maybeSingle()
  if (saved.error?.code === '23505') return { error: { message: 'Fuel settings were changed somewhere else since this page loaded — reload, then save again' }, updatedAt: null }
  return { error: saved.error, updatedAt: typeof saved.data?.updated_at === 'string' ? saved.data.updated_at : row.updated_at }
}

/**
 * What step 2 gathered, saved as the household's rows on hand before a build
 * (FOR-281). ONE column: the rules and the people are not this write's to
 * carry, so a rule changed in another tab is never put back by a build here.
 *
 * `updated_at` is deliberately NOT moved. That stamp is how the page tells
 * stock counted since the newest plan from stock a week has been eating
 * (inventoryFresh, FOR-177 round 17), and this save lands a moment before the
 * plan it is for — on the client's clock, against the database's. Stamping it
 * would make "was it saved after the plan?" a race between two clocks, and
 * last week's stock would count again unasked whenever the phone ran ahead.
 * Only a save from settings says the stock was counted afresh.
 */
export async function saveOnHand(db: Db, userId: string, rows: Household['inventory'], loaded: Household['inventory']): Promise<{ error: { code?: string; message?: string } | null; changedElsewhere: boolean }> {
  // Only over the inventory this page LOADED (Codex r1, r2): step 2 opened on
  // that copy of the stock, so if it has changed since — a pound added to the
  // freezer in another tab's settings, or another tab's step 2 building its
  // own list — writing these rows would erase that, or leave the newest list
  // snapshotting rows the household no longer holds. The column itself is the
  // witness, compared by the database as jsonb: no row matched means it moved,
  // nothing is written, and the athlete is told to reload.
  const { data, error } = await db.from('fuel_household').update({ inventory: rows }).eq('user_id', userId).eq('inventory', JSON.stringify(loaded)).select('user_id').maybeSingle()
  if (error) return { error, changedElsewhere: false }
  if (!data) return { error: { message: 'what you have on hand was changed somewhere else since this page loaded — reload, then tick what you have again' }, changedElsewhere: true }
  return { error: null, changedElsewhere: false }
}

/**
 * The live cycle's newest plan and its list. A fortnight plan stays live for
 * fourteen days from its start (cycle.ts), so the second week — and the
 * second trip — is still on the page.
 */
export async function loadActive(db: Db, userId: string, today: Date): Promise<{ plan: PlanRow | null; list: ListRow | null; upcoming: PlanRow | null; recent: PlanRow[]; newestPlanAt: string | null; newestPlanKnown: boolean; error: { code?: string; message?: string } | null }> {
  // When was ANY plan last built? Unbounded, so a break longer than the
  // history window cannot pass off eaten stock as never counted (Codex, round
  // 18). A lookup that FAILS is reported as unknown, never as "none": unknown
  // is not fresh (FOR-233, finding 3).
  const { data: newest, error: newestError } = await db.from('fuel_plans').select('created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(1).maybeSingle()
  const newestPlanAt = typeof newest?.created_at === 'string' ? newest.created_at : null
  const newestPlanKnown = !newestError
  // Bounded by START, not by row count: every start from five weeks back
  // (any live fortnight, and the four weeks the steak rule is judged over)
  // forward (anything planned ahead), all versions, so a busy cycle's
  // history cannot crowd the live cycle out (Codex, round 5). The rows come
  // back as `recent` for the rules that look across cycles (Codex, round 10).
  // The menu each plan was built from comes with it (FOR-279). Before that
  // migration is applied the column is not there: the plans are read as they
  // always were, and which menu each ran is worked out from its nights.
  const recentPlans = (columns: string) => db.from('fuel_plans').select(columns)
    .eq('user_id', userId).gte('week_start', historyFloor(today)).order('week_start', { ascending: false }).order('version', { ascending: false }).limit(500)
  let { data: rows, error } = await recentPlans(`${PLAN_COLUMNS}, rotation_slug, dinner_days`)
  if (error && isMissingColumn(error)) ({ data: rows, error } = await recentPlans(`${PLAN_COLUMNS}, rotation_slug`))
  if (error && isMissingColumn(error)) ({ data: rows, error } = await recentPlans(PLAN_COLUMNS))
  if (error || !rows?.length) return { plan: null, list: null, upcoming: null, recent: [], newestPlanAt, newestPlanKnown, error: error ?? newestError }
  const recent = withBefore(rows as PlanRow[])
  const candidates = recent.map((r) => ({ ...r, shop_cadence_days: Number(r.rules_snapshot?.shop_cadence_days ?? 7) }))
  // A cycle planned ahead is loadable before it is live (Codex, round 4) —
  // but it never STANDS IN for a live one: with nothing live, the page must
  // be able to plan the current week, not only rebuild the cycle ahead
  // (Codex, round 17).
  const upcoming = upcomingCycle<PlanRow & CycleRow>(candidates, today)
  const plan = activeCycle<PlanRow & CycleRow>(candidates, today)
  if (!plan) return { plan: null, list: null, upcoming, recent, newestPlanAt, newestPlanKnown, error: newestError }
  const { data: list, error: lerr } = await db.from('fuel_lists').select('id, plan_id, version, items, updated_at')
    .eq('plan_id', plan.id).order('version', { ascending: false }).limit(1).maybeSingle()
  return { plan, list: (list as ListRow | null) ?? null, upcoming, recent, newestPlanAt, newestPlanKnown, error: lerr ?? newestError }
}

/** Every plan with the version its nights come from, for the ones that have none stored. */
const withBefore = (rows: PlanRow[]): PlanRow[] => rows.map((r) => (r.dinner_days ? r : { ...r, before: versionBefore(r, rows) }))

export interface Tonight { slug: string; name: string; servings: number; minutes: number | null; hasRecipe: boolean }

/** Tonight's dinner, for the Today list (FOR-441), or null: no plan covers today, or nothing is on it tonight. Undefined when it could not be read. */
export async function loadTonight(db: Db, userId: string, today: Date): Promise<Tonight | null | undefined> {
  const read = (columns: string) => db.from('fuel_plans').select(columns).eq('user_id', userId).gte('week_start', historyFloor(today)).order('version', { ascending: false }).limit(500)
  let { data, error } = await read(`${PLAN_COLUMNS}, dinner_days`)
  if (error && isMissingColumn(error)) ({ data, error } = await read(PLAN_COLUMNS))
  if (error) return undefined
  if (!data?.length) return null
  const on = planForToday<PlanRow & CycleRow>(withBefore(data as PlanRow[]).map((r) => ({ ...r, shop_cadence_days: Number(r.rules_snapshot?.shop_cadence_days ?? 7) })), today)
  if (!on) return null
  const { data: rows, error: mealsError } = await db.from('fuel_meals').select('slug, name, active_cook_minutes, perishable_within_days').eq('active', true).in('slug', [...on.plan.meal_ids, ...(on.plan.before?.meal_ids ?? [])].map((e) => e.slug))
  if (mealsError) return undefined
  const meals = (rows ?? []) as Pick<MealRow, 'slug' | 'name' | 'active_cook_minutes' | 'perishable_within_days'>[]
  const entry = on.plan.meal_ids[dinnerDays(on.plan, meals).indexOf(on.day)]
  if (!entry) return null
  const meal = meals.find((m) => m.slug === entry.slug)
  return { slug: entry.slug, name: dinnerName(entry, meals), servings: entry.servings, minutes: meal?.active_cook_minutes ?? null, hasRecipe: !!meal }
}

/**
 * Put every dinner of a plan on its day (FOR-441). `was` is the plan's stored
 * days as this page read them: when another tab has moved a dinner since, the
 * database writes nothing. That, and a superseded plan, come back as `stale`.
 */
export async function setDinnerDays(db: Db, planId: string, days: number[], was: number[] | null): Promise<{ days: number[] | null; error: { code?: string; message?: string } | null; stale: boolean }> {
  if (typeof db.rpc !== 'function') return { days: null, error: { message: 'no client' }, stale: false }
  const { data, error } = await db.rpc('fuel_set_dinner_days', { p_plan_id: planId, p_days: days, p_was: was })
  return { days: (data as number[] | null) ?? null, error, stale: error?.code === SUPERSEDED || error?.code === DAYS_MOVED }
}

/**
 * Store the days of a version just built (FOR-441). A dinner still on the menu
 * keeps its night; the rest take the spread. Read from the versions it replaces
 * only now, never from the page: the new version froze them (FU001), so a night
 * another tab moved in the meantime is in what is read here, and none can move
 * after. A version whose own days were never stored is passed over for one that
 * has them. Storing the spread too keeps the week put when the phone changes
 * time zone. `carried` says an earlier version had nights to keep.
 */
export async function settleDays(db: Db, userId: string, built: PlanRow, meals: Pick<MealRow, 'slug' | 'perishable_within_days'>[]): Promise<{ days: number[] | null; carried: boolean; before?: DayPlan }> {
  let before: PlanRow | undefined
  if (built.version > 1) {
    const read = () => db.from('fuel_plans').select(`${PLAN_COLUMNS}, dinner_days`).eq('user_id', userId).eq('week_start', built.week_start).lt('version', built.version).order('version', { ascending: false }).limit(50)
    let { data, error } = await read()
    if (error) ({ data, error } = await read())
    if (error || !data?.length) return { days: null, carried: true }
    before = versionBefore(built, data as PlanRow[])
  }
  const days = dinnerDays({ ...built, before }, meals)
  const keep = () => setDinnerDays(db, built.id, days, built.dinner_days ?? null).catch(() => null)
  let saved = await keep()
  if (!saved?.days && !saved?.stale) saved = await keep()
  if (saved?.days || !before) return { days: saved?.days ?? null, carried: !!before }
  // Not saved: the plan still takes its nights from the version before, unless another tab got there first.
  return { days: null, carried: true, ...(saved?.stale ? {} : { before }) }
}

/** The newest list for a plan — used to resume a cycle the athlete chose. */
export async function loadListFor(db: Db, planId: string): Promise<ListRow | null> {
  const { data } = await db.from('fuel_lists').select('id, plan_id, version, items, updated_at')
    .eq('plan_id', planId).order('version', { ascending: false }).limit(1).maybeSingle()
  return (data as ListRow | null) ?? null
}

/** Every version of a cycle, oldest first — proof that regeneration keeps history. */
export async function loadVersions(db: Db, userId: string, weekStart: string): Promise<Array<{ version: number; created_at: string; id: string }>> {
  const { data } = await db.from('fuel_plans').select('id, version, created_at').eq('user_id', userId).eq('week_start', weekStart).order('version', { ascending: true })
  return (data ?? []) as Array<{ version: number; created_at: string; id: string }>
}

/**
 * Solve, then write version + 1 in ONE transaction: plan row and list row
 * together, the version number chosen inside the database under the unique
 * constraint. Old versions are never touched (L7).
 *
 * THE MERGE (FOR-240): the athlete's staples are merged into the items when
 * the version is created. One items array, so a custom line ticks through the
 * same function and inherits the same superseded-list guard (FU001). The
 * DATABASE is the only source of staple lines (Andrew's ruling A): the client
 * sends the solver's lines only, and fuel_create_version_with_staples drops
 * anything custom it is sent and rebuilds the staples from its own read under
 * the version's per-cycle lock, then writes through fuel_create_version. No
 * client read races the write in either direction: a staple saved in the gap
 * is on the new version and one stopped in the gap is not (Codex r1, r2).
 * One-offs are not carried. The list the page holds is the one the database
 * stored. Before the custom-items migration is applied that function does not
 * exist and there are no staples, so the version is written as it always was;
 * any other failure is reported, never retried around the lock.
 */
export async function createVersion(db: Db, weekStart: string, household: Household, meals: MealRow[], plan: Plan, inventoryCounted = true): Promise<{ plan: PlanRow | null; list: ListRow | null; error: { code?: string; message?: string } | null }> {
  if (typeof db.rpc !== 'function') return { plan: null, list: null, error: { message: 'no client' } }
  const list = buildShoppingList(householdFor(household, inventoryCounted), meals, plan)
  // The record of what each night WAS is the database's to write (FOR-247): a
  // night carried over from a stored plan arrives holding the record of THAT
  // build, and sending it would be this client asserting history.
  const sent = plan.entries.map(withoutRecord)
  const args = { p_week_start: weekStart, p_meal_ids: sent, p_rules_snapshot: snapshot(household, plan, inventoryCounted), p_items: list.items }
  let { data, error } = await db.rpc('fuel_create_version_with_staples', args)
  if (error && isMissingTable(error)) ({ data, error } = await db.rpc('fuel_create_version', args))
  if (error || !data) return { plan: null, list: null, error }
  const row = data as { plan_id: string; list_id: string; version: number; updated_at: string; items?: ListItem[] }
  const stored = Array.isArray(row.items) ? row.items : list.items
  // The nights as the database STORED them, records included — the page keeps
  // this row in its history, and a history row missing its records would lock
  // meals the database no longer freezes until the next reload. If the read
  // fails the nights sent stand in: unrecorded, so they lock more than they
  // need to, never less.
  const mealIds = (await storedNights(db, row.plan_id)) ?? sent
  return {
    plan: { id: row.plan_id, week_start: weekStart, version: row.version, meal_ids: mealIds, rules_snapshot: snapshot(household, plan, inventoryCounted), rotation_slug: plan.rotation ?? null, created_at: row.updated_at },
    list: { id: row.list_id, plan_id: row.plan_id, version: row.version, items: stored, updated_at: row.updated_at },
    error: null,
  }
}

/**
 * A stored plan's nights, read back after the write (FOR-247). It CANNOT throw
 * and cannot fail the build: the version has already been written by the time
 * this runs, so any failure here — an error, no row, no client able to read —
 * returns null and the caller keeps what it sent. Reporting a landed write as a
 * failure would invite a second build of the same version.
 */
async function storedNights(db: Db, planId: string): Promise<Plan['entries'] | null> {
  try {
    const { data } = await db.from('fuel_plans').select('meal_ids').eq('id', planId).maybeSingle()
    return Array.isArray(data?.meal_ids) ? (data.meal_ids as Plan['entries']) : null
  } catch {
    return null
  }
}

/** The one write to checked. Returns the row's items as the row now holds them. */
/** The SQLSTATE the tick function raises for a list whose cycle has a newer version (FOR-233, the write-side guard). */
export const SUPERSEDED = 'FU001'
/** The dinners of this plan were moved since they were read (fuel_set_dinner_days). */
export const DAYS_MOVED = 'FU002'

export async function setItemChecked(db: Db, listId: string, key: string, checked: boolean): Promise<{ items: ListItem[] | null; error: { code?: string; message?: string } | null; superseded: boolean }> {
  if (typeof db.rpc !== 'function') return { items: null, error: { message: 'no client' }, superseded: false }
  const { data, error } = await db.rpc('fuel_set_item_checked', { p_list_id: listId, p_key: key, p_checked: checked })
  return { items: (data as ListItem[] | null) ?? null, error, superseded: error?.code === SUPERSEDED }
}

/** Have or need, on the list itself (FOR-446): one guarded write, answered with the row's items, refused on a superseded list exactly as a tick is. */
export async function setItemHave(db: Db, listId: string, lines: HaveLine[]): Promise<{ items: ListItem[] | null; error: { code?: string; message?: string } | null; superseded: boolean }> {
  if (typeof db.rpc !== 'function') return { items: null, error: { message: 'no client' }, superseded: false }
  const { data, error } = await db.rpc('fuel_set_item_have', { p_list_id: listId, p_lines: lines })
  return { items: (data as ListItem[] | null) ?? null, error, superseded: error?.code === SUPERSEDED }
}

/** Re-read the row's items — the truth, for reconciliation after a reload or a reconnect. */
export async function readItems(db: Db, listId: string): Promise<ListItem[] | null> {
  const { data } = await db.from('fuel_lists').select('items').eq('id', listId).maybeSingle()
  return (data?.items as ListItem[] | undefined) ?? null
}

// ── The athlete's own items (FOR-240) ───────────────────────────────────────
/**
 * The staples still on: what every list built from now on carries. Before the
 * custom-items migration is applied the table does not exist — no staples, the
 * feature stays hidden, and Fuel runs as it did; that is never "not ready".
 */
export async function loadStaples(db: Db, userId: string): Promise<{ staples: StapleRow[]; available: boolean; error: { code?: string; message?: string } | null }> {
  const { data, error } = await db.from('fuel_staples').select('id, item, store_section').eq('user_id', userId).is('removed_at', null).order('created_at')
  if (error) return { staples: [], available: false, error: isMissingTable(error) ? null : error }
  return { staples: (data ?? []) as StapleRow[], available: true, error: null }
}

/** A new staple. The same item in the same aisle twice is refused by the unique index (23505) and reported as a duplicate. */
export async function addStaple(db: Db, userId: string, item: string, section: string): Promise<{ staple: StapleRow | null; duplicate: boolean; error: { code?: string; message?: string } | null }> {
  const { data, error } = await db.from('fuel_staples').insert({ user_id: userId, item: item.trim(), store_section: section }).select('id, item, store_section').single()
  return { staple: (data as StapleRow | null) ?? null, duplicate: error?.code === '23505', error }
}

/** Stop a staple on lists built from now on. The row is stamped, never deleted, and lists already built keep their copy. */
export async function stopStaple(db: Db, userId: string, id: string): Promise<{ error: { code?: string; message?: string } | null }> {
  const { error } = await db.from('fuel_staples').update({ removed_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId)
  return { error }
}

/**
 * Put a line on ONE list: a one-off, or a staple's own line — keyed on the
 * staple, so it is the very line every later version merges. Guarded like a
 * tick: refused on a superseded list (FU001), and it returns the row's items.
 */
export async function addCustomItem(db: Db, listId: string, item: string, section: string, stapleId: string | null = null): Promise<{ items: ListItem[] | null; error: { code?: string; message?: string } | null; superseded: boolean }> {
  if (typeof db.rpc !== 'function') return { items: null, error: { message: 'no client' }, superseded: false }
  const { data, error } = await db.rpc('fuel_add_custom_item', { p_list_id: listId, p_item: item, p_section: section, p_staple_id: stapleId })
  return { items: (data as ListItem[] | null) ?? null, error, superseded: error?.code === SUPERSEDED }
}

/** Take one of the athlete's lines off ONE list. The database refuses a solver line. */
export async function removeCustomItem(db: Db, listId: string, key: string): Promise<{ items: ListItem[] | null; error: { code?: string; message?: string } | null; superseded: boolean }> {
  if (typeof db.rpc !== 'function') return { items: null, error: { message: 'no client' }, superseded: false }
  const { data, error } = await db.rpc('fuel_remove_custom_item', { p_list_id: listId, p_key: key })
  return { items: (data as ListItem[] | null) ?? null, error, superseded: error?.code === SUPERSEDED }
}
