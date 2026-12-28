'use client'

// ── /fuel — the Pro anchor, Phase 1: plan + list ────────────────────────────
// ONE GUIDED FLOW (FOR-281, FOR-446), two steps: pick the menu → your list.
// The household, the rules, prep diversion and the stock that lasts sit behind
// a gear, and a first visit starts there. What is already in the kitchen is a
// have/need switch on every row of the list; the next build starts from those
// answers (havelist.ts), saved as the household's rows on hand before the
// solve, so the build below is the one there has always been. Behind
// PremiumGate. The solver is pure (src/lib/fuel/solve.ts); this page is the
// I/O around it. Every rule or plan change writes version + 1 and keeps the
// old versions (L6, L7). Check state is row-authoritative (ticks.ts).
//
// THE CYCLE MODEL (FOR-233): the page shows ONE cycle at a time — `plan`, the
// selected cycle, which defaults to today's live cycle `live` and is always one
// tap from it — and says which; the page does NOT re-read on waking or
// reconnecting — the row is the only truth — and the database refuses a tick on
// a superseded list (fuel_set_item_checked, SQLSTATE FU001), on which the page
// re-reads both and moves to the newer list, never changing the selection
// unless it has expired; a re-read that fails is shown and keeps the
// checklist paused until a retry succeeds.
//
// ROTATIONS (FOR-238), on that sentence and not beside it: a rotation is not a
// second thing the page shows. It is where the builder STARTS a version of the
// selected cycle — each meal at its rotation's default week, the plan's own
// week the athlete's — and which rotation a plan ran is read from its own
// picks, never stored beside them. Switching rotation builds the selected
// cycle's next version, so the list regenerates under the same sentence; a new
// cycle starts from the rotation the cycle before it did not run.
//
// Why no wake refresh: it only ever made staleness visible, and its
// interleavings with navigation and with itself cost four Codex rounds
// (FOR-177 r17–19, FOR-233 r1–3); the guard makes the write correct without
// it. A household changed in another tab is seen on reload, or when a tick
// is refused.
//
// The transition: a page loaded before this change keeps its old code until
// it reloads; its ticks still go through the database, which now refuses one
// on a superseded list, and that old page shows the refusal as "not saved ·
// tap again" until it reloads. Nothing is lost that was not already dead.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Settings } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { createClient } from '../../utils/supabase/client'
import BottomNav from '../../components/BottomNav'
import PremiumGate from '../../components/PremiumGate'
import IntakeForm from '../../components/fuel/IntakeForm'
import PlanBuilder from '../../components/fuel/PlanBuilder'
import Checklist, { sendQueued } from '../../components/fuel/Checklist'
import AddItem from '../../components/fuel/AddItem'
import StarterList from '../../components/fuel/StarterList'
import WeekView from '../../components/fuel/WeekView'
import RecipeView from '../../components/fuel/RecipeView'
import type { Household, ListItem, MealRow, Plan, RotationMealRow, RotationRow } from '../../lib/fuel/types'
import {
  DEFAULT_HOUSEHOLD, addCustomItem, addStaple, createOwnMeal, createVersion, isMissingColumn, isMissingTable, loadActive, loadHousehold, loadListFor, loadMeals, loadRotations, loadStaples, loadVersions,
  readItems, removeCustomItem, saveHousehold, saveOnHand, setDinnerDays, setItemChecked, setItemHave, settleDays, retireOwnMeal, stopStaple, updateOwnMeal, type ListRow, type PlanRow,
} from '../../lib/fuel/store'
import { customKey, isCustom, stapleIdFromKey, type StapleRow } from '../../lib/fuel/custom'
import { answerStarter, starterAnswered } from '../../lib/fuel/starter'
import { fullLines, rowsForBuild, sayHave, saySome, type HaveLine } from '../../lib/fuel/havelist'
import { dinnerDays, dinnerName, recipeHref, shopped } from '../../lib/fuel/week'
import { dinnersIcs } from '../../lib/fuel/ics'
import type { OwnMealDraft } from '../../lib/fuel/ownMeal'
import { changed, inventoryFresh, listUnchanged } from '../../lib/fuel/version'
import { buildShoppingList, cycleWeeks, householdFor, inventoryWarnings, validatePlan } from '../../lib/fuel/solve'
import { activeCycle, cycleKeyFor, expired, newestVersion, nextCycleKey, nextCycleStart, planningMode, rebuildKey, upcomingCycle, type CycleRow } from '../../lib/fuel/cycle'
import { builderStart, builderStartRotation } from '../../lib/fuel/rotation'
import { planIssueSentences } from '../../lib/fuel/planner'

// 'intake' is settings, behind the gear. The flow, in order, is 'plan' (pick
// the menu), 'list', and 'week': which night each dinner is on (FOR-441).
type Step = 'intake' | 'plan' | 'list' | 'week'
const FLOW: Array<{ step: Step; label: string; short: string }> = [{ step: 'plan', label: 'the menu', short: 'menu' }, { step: 'list', label: 'your list', short: 'list' }, { step: 'week', label: 'your week', short: 'week' }]

/** "dec 14" from a YYYY-MM-DD week start, read as a local calendar date. */
const weekOfLabel = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(y, (m ?? 1) - 1, d ?? 1).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toLowerCase()
}

const asCycle = (p: PlanRow): CycleRow => ({ week_start: p.week_start, version: p.version, shop_cadence_days: Number(p.rules_snapshot?.shop_cadence_days ?? 7) })

export default function FuelPage() {
  const router = useRouter()
  const [supabase] = useState(() => createClient())
  const [userId, setUserId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [notReady, setNotReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [meals, setMeals] = useState<MealRow[]>([])
  // A meal write landed but the library re-read failed: what is on screen is out
  // of date, and a list built from it would use the old ingredients. Blocking,
  // not advisory — a message nobody acts on is not a guard (Codex r3).
  const [libraryStale, setLibraryStale] = useState(false)
  // A meal write and its re-read, in flight. Held HERE, not in PlanBuilder,
  // which remounts on a step change and would clear it (Codex r4).
  const [mealSaving, setMealSaving] = useState(false)
  // The rotations and their membership (FOR-238): library data, read once
  // like the meals. Not a selection — nothing here says which rotation the
  // page is on; a plan's rotation is read from its picks.
  const [rotations, setRotations] = useState<RotationRow[]>([])
  const [members, setMembers] = useState<RotationMealRow[]>([])
  // The athlete's own items (FOR-240). `customReady` stays false until the
  // custom-items migration is applied: no add form, and Fuel runs as it did.
  const [staples, setStaples] = useState<StapleRow[]>([])
  const [customReady, setCustomReady] = useState(false)
  const [adding, setAdding] = useState(false)
  const [household, setHousehold] = useState<Household | null>(null)
  // `plan` is the SELECTED cycle; `live` is today's live cycle, held apart so
  // the way back to it always exists (FOR-233, finding 2).
  const [plan, setPlan] = useState<PlanRow | null>(null)
  const [live, setLive] = useState<PlanRow | null>(null)
  const [list, setList] = useState<ListRow | null>(null)
  const [upcoming, setUpcoming] = useState<PlanRow | null>(null)
  // Every cycle from five weeks back, all versions — the rules that look
  // across cycles (the monthly steak allowance) read it (Codex, round 10).
  const [recent, setRecent] = useState<PlanRow[]>([])
  const [householdSavedAt, setHouseholdSavedAt] = useState<string | null>(null)
  const [newestPlanAt, setNewestPlanAt] = useState<string | null>(null)
  const [newestPlanKnown, setNewestPlanKnown] = useState(false)
  // THE GENERATION: one counter, moved by every refresh start and by every
  // path that changes the page outside a refresh — a navigation, a build, a
  // household save. A refresh takes the generation when it starts and, after
  // every await, applies NOTHING if it has moved: not its data, not its
  // failure state, not its cleanup. Only the newest refresh ever speaks; a
  // refresh voided by anything else has its pause lifted by that thing. This
  // is the writes epoch of round 18 widened to navigation and to refreshes
  // overlapping each other (FOR-233, Codex rounds 1 and 2).
  const genRef = useRef(0)
  // The page is re-reading the household and the plan — on waking, on
  // reconnect — and the checklist sends nothing until it has (Codex, round
  // 17). A re-read that FAILED is a state of its own: shown, retryable, and
  // the checklist stays paused until a retry succeeds (FOR-233, finding 1).
  const [refreshing, setRefreshing] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  // A recipe opened from the week, or by a link from Today or a calendar.
  const [recipe, setRecipe] = useState<{ slug: string; servings?: number } | null>(null)
  const [movingDinner, setMovingDinner] = useState(false)
  const [versions, setVersions] = useState<number[]>([])
  const [step, setStep] = useState<Step>('intake')
  const [busy, setBusy] = useState(false)
  // Rebuild the live cycle, or plan the NEXT one? On a cycle's final day —
  // the Sunday before the next Monday — the default is the next cycle; a
  // rebuild that kept the old start would be live for a day and gone
  // (Codex, round 3). The athlete can flip it either way.
  const [nextCycle, setNextCycle] = useState(false)
  // The rebuild-or-next choice sits behind a "planning ahead?" link (FOR-281):
  // open once asked for, and whenever the choice is already "next".
  const [ahead, setAhead] = useState(false)
  const liveCycle: CycleRow | null = plan ? asCycle(plan) : null
  // The identity the checklist keys on. Callbacks depend on THIS, not on the
  // list object, so a row update never recreates them and never re-triggers
  // the checklist's reconciliation (Codex, round 1).
  const listId = list?.id ?? null

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { router.push('/'); return }
      if (cancelled) return
      setUserId(user.id)
      const [m, h, active, rot] = await Promise.all([loadMeals(supabase), loadHousehold(supabase, user.id), loadActive(supabase, user.id, new Date()), loadRotations(supabase)])
      if (cancelled) return
      const err = m.error ?? h.error ?? active.error ?? rot.error
      if (isMissingTable(err)) { setNotReady(true); setLoading(false); return }
      if (err) setError(err.message ?? 'could not load')
      setMeals(m.meals); setRotations(rot.rotations); setMembers(rot.members)
      setHousehold(h.household); setHouseholdSavedAt(h.updatedAt)
      setPlan(active.plan); setLive(active.plan); setList(active.list); setUpcoming(active.upcoming); setRecent(active.recent); setNewestPlanAt(active.newestPlanAt); setNewestPlanKnown(active.newestPlanKnown)
      if (active.plan) {
        setVersions((await loadVersions(supabase, user.id, active.plan.week_start)).map((v) => v.version))
        setNextCycle(planningMode(asCycle(active.plan), new Date()) === 'next' && !active.upcoming)
      }
      // A persisted list whose household has since changed opens on the
      // plan step, not on the stale list.
      const persistedStale = !!(active.plan && h.household && changed(active.plan.rules_snapshot, h.household, { entries: active.plan.meal_ids }))
      const st = await loadStaples(supabase, user.id)
      if (cancelled) return
      setStaples(st.staples); setCustomReady(st.available)
      if (st.error) setError(st.error.message ?? 'could not load the items you put on every list')
      // Shopped: the list is done with, and the week is what is left to use.
      const asked = new URLSearchParams(window.location.search)
      const slug = asked.get('recipe')
      if (slug && h.household && m.meals.some((x) => x.slug === slug)) setRecipe({ slug, servings: Number(asked.get('servings')) || undefined })
      setStep(active.list && !persistedStale ? (slug || shopped(active.list.items) ? 'week' : 'list') : h.household ? 'plan' : 'intake')
      setLoading(false)
    })()
    return () => { cancelled = true }
  }, [supabase, router])

  // Re-read the household and the plan — when the database refuses a tick on
  // a superseded list, and on the retry of a re-read that failed. NOT on
  // waking or reconnecting: that wake refresh (Codex, round 17) is deleted
  // (FOR-233, Codex r3) — see the model above. Not while a build or a save is
  // in flight, and applied only if nothing moved meanwhile — a write, a
  // navigation, a newer refresh (round 18; FOR-233, Codex r2). The
  // cycle the athlete SELECTED — opened ahead, or built early — stays
  // selected at its newest version while it is still live or ahead; only an
  // expired selection gives way to today's live cycle (round 18). The
  // checklist is paused until the read lands.
  const busyRef = useRef(busy)
  busyRef.current = busy
  // The selection and the list, as refs: the refresh is not re-created when
  // they change, so it reads them here — the selection when it starts, under
  // the generation, which guarantees no navigation lands between that read
  // and its apply; the list when a refused tick answers (Codex r1, r2).
  const selectedStartRef = useRef<string | null>(null)
  selectedStartRef.current = plan?.week_start ?? null
  const listIdRef = useRef<string | null>(null)
  listIdRef.current = listId
  // Every path that changes the page outside a refresh passes through here
  // AS IT APPLIES. It moves the generation — a refresh in flight applies
  // nothing from here on — and lifts that refresh's pause, which has no owner
  // any more. A navigation also writes the selection it lands on, so a
  // refresh starting before the page has redrawn reads the new one (Codex r2).
  const moved = (selected?: PlanRow | null) => {
    genRef.current += 1
    if (selected !== undefined) selectedStartRef.current = selected?.week_start ?? null
    setRefreshing(false)
  }
  const refresh = useCallback(async () => {
    if (!userId || busyRef.current) return
    // This refresh's generation, and the selection it serves: moved by any
    // later refresh, navigation, build or save, after which this one applies
    // nothing — checked after every await.
    genRef.current += 1
    const gen = genRef.current
    const start = selectedStartRef.current
    setRefreshing(true)
    try {
      const now = new Date()
      const [h, active] = await Promise.all([loadHousehold(supabase, userId), loadActive(supabase, userId, now)])
      // Something moved meanwhile: this read is stale and whatever moved is
      // current — not a failure, just discarded.
      if (gen !== genRef.current) return
      // The read failed: shown, and the checklist stays paused until a retry
      // succeeds — ticks never resume on a guess (FOR-233, finding 1).
      if (h.error || active.error) { setRefreshFailed(true); return }
      const kept = start ? newestVersion(active.recent, start) : null
      const nextPlan = kept && !expired(asCycle(kept), now) ? kept : active.plan
      const nextList = nextPlan ? (nextPlan.id === active.plan?.id ? active.list : await loadListFor(supabase, nextPlan.id)) : null
      if (gen !== genRef.current) return
      setHousehold(h.household); setHouseholdSavedAt(h.updatedAt)
      setPlan(nextPlan); setLive(active.plan); setList(nextList); setRecent(active.recent); setNewestPlanAt(active.newestPlanAt); setNewestPlanKnown(active.newestPlanKnown)
      setUpcoming(active.upcoming && active.upcoming.week_start !== nextPlan?.week_start ? active.upcoming : null)
      setRefreshFailed(false)
      const persistedStale = !!(nextPlan && h.household && changed(nextPlan.rules_snapshot, h.household, { entries: nextPlan.meal_ids }))
      setStep((s) => ((s === 'list' && (!nextList || persistedStale)) || (s === 'week' && !nextList) ? 'plan' : s))
      if (nextPlan) {
        const vs = await loadVersions(supabase, userId, nextPlan.week_start)
        if (gen !== genRef.current) return
        setVersions(vs.map((v) => v.version))
      }
    } finally { if (gen === genRef.current) setRefreshing(false) }
  }, [supabase, userId])

  const onSaveHousehold = async (h: Household) => {
    if (!userId) return
    setBusy(true); setError(null)
    const { error: e, updatedAt } = await saveHousehold(supabase, userId, h, householdSavedAt, household?.inventory)
    setBusy(false)
    if (e) { setError(e.message); return }
    moved()
    setHousehold(h); setHouseholdSavedAt(updatedAt)
    // A rule change invalidates the list (L7): if a version exists and the
    // household differs from its snapshot, the next build writes version + 1.
    setStep('plan')
  }

  // Where a build lands, for `now`. A regeneration stays in the live cycle
  // — unless the cadence shortened past today, when it is a fresh cycle
  // keyed on this week (Codex, round 4). The next cycle starts where the
  // live one ends, or IS the cycle already planned ahead, so building twice
  // makes a version, not a second start. A fresh start keys on this week.
  // A next-cycle target that expired while the page sat open advances to
  // the cycle that covers today (Codex, round 9). Decided at BUILD time,
  // never cached from a render.
  const buildTarget = (now: Date): string => {
    if (!household) return cycleKeyFor(null, now)
    const next = !!(liveCycle && nextCycle)
    return next && liveCycle
      ? nextCycleKey(liveCycle, upcoming?.week_start ?? null, household.shop_cadence_days, now)
      : liveCycle ? rebuildKey(liveCycle, household.shop_cadence_days, now) : cycleKeyFor(null, now)
  }

  // A rebuild of the list on screen, or a new list? Judged on the start the
  // build would actually land on: a fortnight shortened to weekly in its
  // second week is a NEW start under rebuildKey (Codex, rounds 15 to 18). Saved
  // stock counts on every build (Andrew, 2026-10-12); what is gone is one tap
  // on the list.
  const rebuildOf = (start: string) => !!plan && !(liveCycle && nextCycle) && start === plan.week_start

  // Where the builder STARTS (FOR-238), decided in rotation.ts on the start
  // the build lands on — never on which toggle is set: picks already saved for
  // that start (the selected cycle rebuilt, or the cycle planned ahead), or
  // else the rotation the cycle before it did not run. A cadence shortened
  // into a new week is a new cycle, not a rebuild (Codex, FOR-238 r1). Before
  // the rotations migration is applied: the selected cycle's picks, as before.
  const startEntries = (targetStart: string, h: Household): Plan | null => {
    const entries = builderStart(targetStart, recent, rotations, members, meals, h, plan ? plan.meal_ids : null)
    // The menu those picks are goes with them (FOR-279), so the build can
    // record it on the plan.
    return entries ? { entries, rotation: builderStartRotation(targetStart, recent, rotations, members) } : null
  }

  // FOR-242: the athlete's own meal. One write, then the LIBRARY IS RE-READ —
  // the new meal is never spliced into the list by hand, because row security
  // is what decides which meals this athlete has, and a hand-built copy would
  // be a second source of the same fact. It lands in the same list as the
  // seeded meals, in the same order, and nothing downstream knows the
  // difference. Before the own-meals migration is applied the column is not
  // there: say so plainly rather than reporting a PostgREST code.
  const onSaveMeal = async (slug: string | null, draft: OwnMealDraft): Promise<string | null> => {
    if (!userId) return 'sign in to add a meal'
    setMealSaving(true)
    try {
      const res = slug ? await updateOwnMeal(supabase, slug, draft) : await createOwnMeal(supabase, userId, draft)
      if (res.error) return isMissingColumn(res.error) ? 'your own meals are not switched on yet' : (res.error.message ?? 'could not save the meal')
      const m = await loadMeals(supabase)
      if (m.error) {
        setLibraryStale(true)
        // The write LANDED. Reporting this as a failure would invite a retry that
        // hits the unique constraint on a new meal, or silently re-saves an edit —
        // so the form closes and the page says the one thing that is true: what is
        // on screen is out of date, and a list built from it would use the old
        // ingredients (Codex r2).
        setError('your meal was saved, but the library could not be re-read — reload the page before building a list')
        return null
      }
      setMeals(m.meals)
      setLibraryStale(false)
      return null
    } finally {
      setMealSaving(false)
    }
  }

  // Retire one of the athlete's own meals (FOR-242 AC6, FOR-247). The same
  // shape as a save: the one field is written, then the library is RE-READ —
  // row security and `active` decide what the library holds, so the meal is
  // never spliced out by hand. A plan rebuilt with it drops that night and
  // says so; lists already built are untouched.
  const onRetireMeal = async (slug: string): Promise<string | null> => {
    if (!userId) return 'sign in to retire a meal'
    setMealSaving(true)
    try {
      const res = await retireOwnMeal(supabase, slug)
      if (res.error) return isMissingColumn(res.error) ? 'your own meals are not switched on yet' : (res.error.message ?? 'could not retire the meal')
      const m = await loadMeals(supabase)
      if (m.error) {
        setLibraryStale(true)
        // The retire LANDED — the meal is gone from the database's library even
        // though it is still on screen. Same rule as a save (Codex r2).
        setError('your meal was retired, but the library could not be re-read — reload the page before building a list')
        return null
      }
      setMeals(m.meals)
      setLibraryStale(false)
      return null
    } finally {
      setMealSaving(false)
    }
  }

  // "Use this menu" builds the list at once (FOR-446). The rows on hand it
  // starts from are the household's, with what the last list was told folded in
  // and the pantry basics opened as "have" (rowsForBuild). They are saved as
  // the household's inventory before the solve, so the snapshot, the staleness
  // check and the unchanged-list shortcut all read the one inventory they
  // always have. Everything is worked out HERE, for the start the build lands
  // on, never carried from a render.
  const onBuild = async (p: Plan) => {
    if (!userId || !household) return
    // A meal write is in flight: its ingredients are not on screen yet, so a
    // list built now would be built from the old ones (Codex r4).
    if (mealSaving || libraryStale) { setError('your meal library is still catching up — try again in a moment, or reload'); return }
    const startingNext = !!(liveCycle && nextCycle)
    const weekStart = buildTarget(new Date())
    // Validated again HERE, against the target the build actually lands on:
    // a builder left open across a cycle boundary was enabled against a
    // target that has since moved, with a different history around it
    // (Codex, round 14). Refused with the warnings, never saved.
    const late = validatePlan(p, meals, household, { cycles: { history: recent, targetStart: weekStart, cadenceDays: household.shop_cadence_days } })
    // Refused at build time, the plan is explained in words that name the
    // night, never in rule ids (FOR-241).
    if (late.length) { setError(planIssueSentences(late, p.entries, meals).join(' · ')); return }
    // The unchanged-plan shortcut is a regeneration shortcut only: the next
    // cycle is always a new version under a new start — and so is a cycle
    // that expired while the page stayed open (Codex, round 8). The list is
    // reused only while its start is still the one a rebuild would get —
    // and only when a fresh solve comes out identical, because the library
    // itself can have been corrected since (Codex, round 11).
    // The build this one would REBUILD, when it is one: a tick stands only if
    // that build's own snapshot holds it (Codex r2, r4). Its stock all counts:
    // there is no step left to offer a row back on, and a row the page did not
    // count would be erased by the save below. Each shows on the list as
    // "have", one tap from "need".
    const rebuild = rebuildOf(weekStart)
    const savedSince = inventoryFresh(householdSavedAt, newestPlanAt, newestPlanKnown)
    const prior = plan && rebuild && (plan.rules_snapshot?.inventory_counted ?? true) ? { items: null, inventory: plan.rules_snapshot?.inventory ?? [] } : null
    const onHand = rowsForBuild({ household, meals, plan: p, prior, last: list?.items ?? null, rebuild, savedSince })
    const h: Household = { ...household, inventory: onHand }
    setBusy(true); setError(null)
    // What is on hand is saved FIRST, and a save that fails builds nothing: a
    // list built from rows the household does not hold would read as out of
    // date the moment it opened. Saved EVERY time, changed or not: the save is
    // also the check that the stock this page loaded is still the stock the
    // household holds (Codex r3).
    const { error: e } = await saveOnHand(supabase, userId, onHand, household.inventory)
    if (e) { setBusy(false); setError(e.message ?? 'could not save what you have'); return }
    moved()
    // The saved-at stamp does not move: this is not the stock being counted
    // afresh, it is the build writing down what it was told (saveOnHand).
    setHousehold(h)
    // The stored list stands only if it still carries every line he wants on
    // every list: one that is missing is put back by a new version, which the
    // database builds with every such line (Codex r1).
    const carriesKept = !!list && staples.every((s) => list.items.some((i) => i.key === customKey(s.id)))
    if (carriesKept && rebuild && plan && list && !changed(plan.rules_snapshot, h, p) && (plan.rules_snapshot?.inventory_counted ?? true) && listUnchanged(buildShoppingList(h, meals, p).items, list.items)) {
      setBusy(false); setStep('list'); return
    }
    // No staples are read here: the database is the only source of staple
    // lines, rebuilt under the version's own lock (FOR-240, Andrew's ruling A).
    const res = await createVersion(supabase, weekStart, h, meals, p, true)
    if (res.error || !res.plan || !res.list) { setBusy(false); setError(res.error?.message ?? 'could not build the list'); return }
    const built = res.plan
    moved(built)
    setPlan(built); setList(res.list); setRecent((r) => [...r, built]); setNewestPlanAt(built.created_at ?? new Date().toISOString()); setNewestPlanKnown(true)
    // The list is built: the page is on it NOW, in the same breath as the plan
    // it belongs to. Until the step moved too the page showed an editable menu
    // while the reads below were still on their way (Codex r8). Still busy until they land.
    // The rebuild-or-next choice goes back to its default here too, not after
    // the read below: it is part of the builder's key, and moving it late
    // would remount a menu the athlete had already started changing (Codex r13).
    setNextCycle(false); setStep('list')
    // `live` is today's live cycle BY DATE, never "whatever was just built":
    // a rebuild of the cycle selected ahead must not become this week, and
    // the way back stays on the page (FOR-233, finding 2; Codex r1).
    setLive(activeCycle([...recent, built].map((r) => ({ ...r, ...asCycle(r) })), new Date()))
    if (upcoming && (upcoming.week_start === weekStart || weekStart > upcoming.week_start)) setUpcoming(null)
    setVersions((await loadVersions(supabase, userId, weekStart)).map((v) => v.version))
    // The database writes his own lines fresh on every version. One he said he
    // has, on the list this build replaces, is still had.
    const newId = res.list.id, newKeys = new Set(res.list.items.map((i) => i.key))
    const stillHad = rebuild ? (list?.items ?? []).filter((i) => i.custom === 'staple' && i.stocked && newKeys.has(i.key)) : []
    if (stillHad.length) await writeHave(newId, stillHad.flatMap((i) => sayHave(i, true, new Map())))
    // Every build stores its nights, and a dinner still on the menu keeps the
    // one it had (FOR-441). If they do not save, the plan here takes them from
    // the version before, as a reload would. If those could not be read he is
    // told, and nothing moves until they are (FOR-549).
    const nights: Awaited<ReturnType<typeof settleDays>> = await settleDays(supabase, userId, built, meals).catch(() => ({ days: null, carried: built.version > 1 }))
    if (nights.days) putNights(built.id, { dinner_days: nights.days })
    else if (nights.carried) {
      putNights(built.id, nights.before ? { before: nights.before } : { nights_unread: true })
      if (!nights.before) setError('your list is saved, but the nights of your dinners are not up to date here. reload before you move one')
    }
    setBusy(false)
  }

  const putNights = (id: string, nights: Pick<PlanRow, 'dinner_days' | 'before' | 'nights_unread'>) => {
    const put = (p: PlanRow) => (p.id === id ? { ...p, ...nights } : p)
    setPlan((p) => p && put(p)); setLive((p) => p && put(p)); setUpcoming((p) => p && put(p)); setRecent((rs) => rs.map(put))
  }
  // A dinner to another night. The screen moves when the row has.
  const onMoveDinner = async (days: number[]): Promise<boolean> => {
    if (!plan || movingDinner) return false
    const id = plan.id
    setMovingDinner(true); setError(null)
    try {
      // Nights that were never read are no base for a move: refused like a stale one, and read again.
      const r = plan.nights_unread ? { days: null, error: null, stale: true } : await setDinnerDays(supabase, id, days, plan.dinner_days ?? null)
      if (r.stale) { setError(plan.nights_unread ? 'the nights here were not up to date, so nothing moved. reading them again' : 'this menu was changed somewhere else, so nothing moved. this is the newest one'); void refresh(); return false }
      if (r.error || !r.days) { setError(isMissingTable(r.error) ? 'moving dinners is not switched on yet' : 'that did not save — tap it again when you have signal'); return false }
      putNights(id, { dinner_days: r.days })
      return true
    } catch { setError('that did not save — tap it again when you have signal'); return false } finally { setMovingDinner(false) }
  }
  const onExport = () => {
    if (!plan) return
    const days = dinnerDays(plan, meals)
    const file = dinnersIcs(plan.week_start, plan.meal_ids.map((e, i) => {
      const m = meals.find((x) => x.slug === e.slug)
      return { day: days[i], name: dinnerName(e, meals), note: m ? `${m.active_cook_minutes} min active` : undefined, url: m ? window.location.origin + recipeHref(e.slug, e.servings) : undefined }
    }), new Date())
    const url = URL.createObjectURL(new Blob([file], { type: 'text/calendar;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url; a.download = `dinners-${plan.week_start}.ics`
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  const closeRecipe = () => { setRecipe(null); if (window.location.search) window.history.replaceState(null, '', '/fuel') }

  // Resume the cycle planned ahead (Codex, round 4). The live cycle stays
  // held; "back to this week" brings it back (FOR-233, finding 2).
  // Switching weeks holds the page like a save does: a staples save started
  // while the other week is on its way would add to the week he is leaving.
  const openUpcoming = async () => {
    if (!upcoming || !userId || busyRef.current) return
    setBusy(true)
    try {
      const l = await loadListFor(supabase, upcoming.id)
      moved(upcoming)
      setPlan(upcoming); setList(l); setUpcoming(null); setNextCycle(false)
      setVersions((await loadVersions(supabase, userId, upcoming.week_start)).map((v) => v.version))
      setStep(l ? 'list' : 'plan')
    } finally { setBusy(false) }
  }
  // The way back: from any selection made ahead of it, this week's cycle is
  // one tap away, and the cycle just left is offered ahead again.
  const openLive = async () => {
    if (!live || !userId || busyRef.current) return
    setBusy(true)
    try {
      const l = await loadListFor(supabase, live.id)
      moved(live)
      setPlan(live); setList(l); setNextCycle(false)
      setUpcoming(upcomingCycle(recent.map((r) => ({ ...r, ...asCycle(r) })), new Date()))
      setVersions((await loadVersions(supabase, userId, live.week_start)).map((v) => v.version))
      setStep(l ? 'list' : 'plan')
    } finally { setBusy(false) }
  }

  const send = useCallback(async (key: string, checked: boolean) => {
    if (!listId) return null
    const { items, error: e, superseded } = await setItemChecked(supabase, listId, key, checked)
    // The database refused the tick because this list's cycle has a newer
    // version (FOR-233, the write-side guard): the page re-reads and moves to
    // it — only while this list is still the one selected; a refusal from a
    // list the athlete has since left steers nothing (Codex r1). The tick is
    // not retried against a list that is already dead.
    if (superseded && listIdRef.current === listId) void refresh()
    return e ? null : items
  }, [supabase, listId, refresh])
  const refetch = useCallback(async () => (listId ? readItems(supabase, listId) : null), [supabase, listId])
  // An answer belongs to the list that asked. A tick still in flight when
  // the plan is rebuilt must not land its old list's items on the new one
  // (Codex, round 2).
  const onRowItems = useCallback((forListId: string, items: ListItem[]) => setList((l) => (l && l.id === forListId ? { ...l, items } : l)), [])
  // The athlete's own items (FOR-240). An add or a remove goes through a
  // guarded database function and the row answers, exactly as a tick does.
  // Refused on a superseded list, it says so and writes nothing. It does not
  // re-read the page: FOR-233 keeps the re-read to the callers it has, and the
  // next tick moves the page to the newer list, as it does today.
  const rebuiltElsewhere = 'this list was rebuilt somewhere else, so nothing changed on it — reload to open the newest list'
  // Have or need, on a row (FOR-446): one guarded write through the list's
  // queue, answered with the row as it now stands. True when it landed.
  const writeHave = async (id: string, lines: HaveLine[]): Promise<boolean> => {
    let r: Awaited<ReturnType<typeof setItemHave>>
    try { r = await sendQueued(id, () => setItemHave(supabase, id, lines)) } catch { r = { items: null, error: { message: 'no signal' }, superseded: false } }
    // A newer version of this list exists: move to it, exactly as a refused tick does.
    if (r.superseded) { if (listIdRef.current === id) void refresh(); return false }
    if (r.error || !r.items) {
      setError(isMissingTable(r.error) ? 'have and need are not switched on yet' : 'that did not save — tap it again when you have signal')
      return false
    }
    setError(null)
    onRowItems(id, r.items)
    return true
  }
  const onHave = async (item: ListItem, have: boolean) => (listId ? writeHave(listId, sayHave(item, have, full)) : false)
  const onSome = async (item: ListItem, amount: number) =>
    listId && household && plan ? writeHave(listId, saySome(item, amount, household, meals, { entries: plan.meal_ids })) : false
  const onAddCustom = async (item: string, section: string, everyList: boolean): Promise<string | null> => {
    if (!userId || !listId) return 'there is no list to add to yet'
    const id = listId
    setAdding(true)
    try {
      let stapleId: string | null = null
      if (everyList) {
        const s = await addStaple(supabase, userId, item, section)
        let saved: StapleRow | null = s.staple
        if (s.duplicate) {
          // Already a staple, perhaps saved in another tab since this page
          // loaded: found in the database, never in the page's copy (Codex r1).
          const fresh = await loadStaples(supabase, userId)
          if (fresh.error) return fresh.error.message ?? 'could not read the items on every list'
          setStaples(fresh.staples)
          saved = fresh.staples.find((x) => x.item.trim().toLowerCase() === item.trim().toLowerCase() && x.store_section === section) ?? null
          if (!saved) return `${item} is already on every list`
        } else {
          if (s.error || !saved) return s.error?.message ?? 'could not save it for every list'
          const added = saved
          setStaples((xs) => [...xs, added])
        }
        // The staple's own line, keyed on the staple: one line however often it is asked for.
        stapleId = saved.id
      }
      // Through the list's queue, behind any tick or re-read already in flight,
      // so their answers and this one land in the order they were sent (Codex r1).
      const r = await sendQueued(id, () => addCustomItem(supabase, id, item, section, stapleId))
      if (r.superseded) return everyList ? `saved for every list, but ${rebuiltElsewhere}` : rebuiltElsewhere
      if (r.error || !r.items) return r.error?.message ?? 'could not add it'
      onRowItems(id, r.items)
      return null
    } finally { setAdding(false) }
  }
  const onRemoveCustom = async (key: string) => {
    if (!listId) return
    const id = listId
    const r = await sendQueued(id, () => removeCustomItem(supabase, id, key))
    if (r.superseded) { setError(rebuiltElsewhere); return }
    if (r.error || !r.items) { setError(r.error?.message ?? 'could not take it off the list'); return }
    onRowItems(id, r.items)
  }
  // Stopping a staple is ONE tap, from its line on the list or from the list of
  // staples (Andrew, FOR-240): a mistyped staple with no visible way out is a
  // trap. It stops the staple on every list built from now on — stamped, never
  // deleted — and then takes its line off the list on screen, through the
  // list's queue. Lists already built for other cycles keep their copy.
  const onStopStaple = async (stapleId: string) => {
    if (!userId) return
    const { error: e } = await stopStaple(supabase, userId, stapleId)
    if (e) { setError(e.message ?? 'could not stop it'); return }
    setStaples((xs) => xs.filter((x) => x.id !== stapleId))
    if (!listId) return
    const id = listId
    const r = await sendQueued(id, () => removeCustomItem(supabase, id, customKey(stapleId)))
    if (r.superseded) { setError(`stopped on every new list, but ${rebuiltElsewhere}`); return }
    if (r.error || !r.items) { setError(r.error?.message ?? 'stopped on every new list, but could not take it off this list'); return }
    onRowItems(id, r.items)
  }
  const onStopStapleLine = (key: string) => { const stapleId = stapleIdFromKey(key); if (stapleId) void onStopStaple(stapleId) }
  // The staples panel is display only, never a source of lines, and is read
  // again whenever the list on screen changes, so it follows a build, another
  // cycle, or a staple added elsewhere. The stop, remove and add controls show
  // whenever the migration is in, and a custom line on the list proves it is:
  // one failed staples read at load never hides them (FOR-240, the pre-Codex
  // review; Andrew's one-tap-stop ruling).
  useEffect(() => {
    if (!userId || !listId) return
    let cancelled = false
    void loadStaples(supabase, userId).then((st) => {
      if (cancelled || st.error) return
      setStaples(st.staples); setCustomReady(st.available)
    })
    return () => { cancelled = true }
  }, [supabase, userId, listId])
  // The starter list (FOR-442): offered once, above the list, to someone with no
  // staples; after that it is a link under "add your own".
  const [starter, setStarter] = useState<'ask' | 'open' | 'closed'>('ask')
  const askStarter = starter === 'ask' && customReady && staples.length === 0 && !starterAnswered()
  const closeStarter = () => { answerStarter(); setStarter('closed') }
  const customOn = customReady || !!list?.items.some((l) => isCustom(l))
  // A list is STALE when the household has changed since it was solved — a
  // rule change invalidates the list (L7), on load as much as on save. A
  // stale list is not ticked from; it is rebuilt.
  const stale = !!(plan && household && changed(plan.rules_snapshot, household, { entries: plan.meal_ids }))
  // Every line at its full amount: what a "have" goes back to when it is needed after all.
  const full = useMemo(() => (household && plan ? fullLines(household, meals, { entries: plan.meal_ids }) : new Map<string, ListItem>()), [household, meals, plan])
  // The aisle order the list was built with — its own snapshot — so a list is
  // walked the way it was solved, the athlete's lines included (FOR-240).
  const sectionOrder = plan?.rules_snapshot?.store_section_order ?? household?.store_section_order ?? DEFAULT_HOUSEHOLD.store_section_order
  // A row on hand that comes off nothing is SEEN, on the nights and on the
  // list, not only in the household (FOR-239): the list otherwise looks right
  // while buying food that is already in the freezer.
  const onHandWarnings = household ? inventoryWarnings(household.inventory, meals) : []

  const builderKey = household ? `${household.shop_cadence_days}-${household.cook_cap_minutes}-${plan?.id ?? 'new'}-${nextCycle ? 'next' : 'this'}-${rotations.length}` : ''
  const recipeMeal = recipe ? meals.find((m) => m.slug === recipe.slug) : undefined
  const flowAt = FLOW.findIndex((f) => f.step === step)

  return (
    <div className="min-h-screen bg-background pb-36 [scroll-padding-bottom:96px]">
      <div className="max-w-md mx-auto px-4 pt-6 space-y-4">
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {/* FOR-439 M4: say which week and how far it reaches, not how-to copy. */}
            <p className="eyebrow-mono">fuel · week of {weekOfLabel(plan?.week_start ?? buildTarget(new Date()))}</p>
            <h1 className="text-2xl lowercase mt-1">dinners for the next {household && cycleWeeks(household) === 2 ? 'two weeks' : 'week'}</h1>
          </div>
          {!loading && !notReady && household && (
            <button type="button" className="pill-quiet shrink-0 w-10 h-10 flex items-center justify-center" aria-label="settings" aria-pressed={step === 'intake'} disabled={busy}
              onClick={() => setStep(step === 'intake' ? (list && !stale ? 'list' : 'plan') : 'intake')}>
              <Settings size={16} aria-hidden="true" />
            </button>
          )}
        </header>

        <PremiumGate feature="Fuel — meal planner + shopping list">
          {loading && <div className="tile h-24" aria-busy="true" />}
          {!loading && notReady && (
            <div className="status-msg danger text-[12px]">
              Fuel&apos;s tables are not applied to this database yet. Apply <span className="data-mono">supabase/migrations/20260914_fuel_phase_1.sql</span> and reload.
            </div>
          )}
          {!loading && !notReady && recipe && recipeMeal && household && (
            <RecipeView meal={recipeMeal} household={household} servings={recipe.servings} backTo={step === 'week' ? 'week' : 'dinners'} onClose={closeRecipe} />
          )}
          {!loading && !notReady && !(recipe && recipeMeal && household) && (
            <>
              {step === 'intake' ? (
                <div className="flex items-center justify-between gap-3">
                  <p className="eyebrow-mono">settings{household ? '' : ' · first, who is eating'}</p>
                  {household && <button type="button" className="pill-quiet px-3 min-h-[44px] min-w-[44px] text-[12px] lowercase" onClick={() => setStep(list && !stale ? 'list' : 'plan')}>back</button>}
                </div>
              ) : (
                <nav className="flex items-center gap-1.5" aria-label="fuel steps">
                  {/* FOR-439 H2: each chip says where it stands. Current is an ink fill,
                      done carries a check, locked recedes to concrete and says why. The
                      "1 of 3" counter is gone: the chips are the count. */}
                  {FLOW.map(({ step: s, label, short }, n) => {
                    // Nowhere while a build or a save is in flight: what it lands on is
                    // the page it left, and an edit made meanwhile would be thrown away (Codex r10).
                    const locked = busy || (s === 'plan' && !household) || ((s === 'list' || s === 'week') && !list)
                    const current = step === s
                    const done = !current && n < flowAt
                    // While a build or save runs every chip is held, whatever its prerequisites; say that, not a step the athlete already did.
                    const why = busy ? 'one moment, saving' : s !== 'plan' ? 'build the list first' : 'set up your household first'
                    return (
                      <button key={s} type="button" onClick={() => setStep(s)} aria-current={step === s ? 'step' : undefined}
                        disabled={busy || (s === 'plan' && !household) || ((s === 'list' || s === 'week') && !list)} aria-disabled={locked || undefined} title={locked && !current && !done ? why : undefined}
                        aria-label={`${label}${current ? ', current step' : done ? ', done' : locked ? `, locked: ${why}` : ''}`}
                        className={`pill px-3 py-1.5 text-[12px] lowercase inline-flex items-center gap-1 whitespace-nowrap ${current ? 'bg-foreground text-background font-semibold' : locked ? 'pill-quiet text-muted-foreground' : 'pill-quiet'}`}>
                        {done && <Check size={12} aria-hidden="true" />}
                        <span className="sm:hidden">{short}</span><span className="hidden sm:inline">{label}</span>
                      </button>
                    )
                  })}
                </nav>
              )}
              {error && <div className="status-msg danger text-[12px]" role="alert">{error}</div>}
              {step !== 'intake' && onHandWarnings.length > 0 && (
                <div className="status-msg danger text-[12px] space-y-2" role="alert">
                  {onHandWarnings.map((w) => <p key={w}>{w}</p>)}
                  <button type="button" className="pill-quiet px-3 py-1.5 text-[12px] lowercase" disabled={busy} onClick={() => setStep('intake')}>fix it in settings</button>
                </div>
              )}
              {refreshFailed && (
                <div className="status-msg danger text-[12px] flex items-center justify-between gap-3" role="alert">
                  <span>could not re-read the household and the plan — ticks are held until it succeeds</span>
                  <button type="button" className="pill-quiet px-3 py-1.5 text-[12px] lowercase shrink-0" onClick={() => void refresh()}>retry</button>
                </div>
              )}
              {live && plan && plan.id !== live.id && (
                <div className="tile p-3 flex items-center justify-between gap-3">
                  <p className="text-[12px] text-muted-foreground lowercase">showing the menu starting {plan.week_start} · this week&apos;s started {live.week_start}</p>
                  <button type="button" className="pill-quiet px-3 py-1.5 text-[12px] lowercase shrink-0" disabled={busy} onClick={() => void openLive()}>back to this week</button>
                </div>
              )}
              {upcoming && (
                <div className="tile p-3 flex items-center justify-between gap-3">
                  <p className="text-[12px] text-muted-foreground lowercase">next menu already planned · starts {upcoming.week_start}</p>
                  <button type="button" className="pill-quiet px-3 py-1.5 text-[12px] lowercase shrink-0" disabled={busy} onClick={() => void openUpcoming()}>open it</button>
                </div>
              )}
              {step === 'intake' && <IntakeForm initial={household ?? DEFAULT_HOUSEHOLD} meals={meals} saving={busy} onSave={onSaveHousehold} />}
              {step === 'plan' && household && (
                <PlanBuilder key={builderKey} household={household} meals={meals} building={busy} onBuild={(p) => void onBuild(p)}
                  initial={startEntries(buildTarget(new Date()), household)} rotations={rotations} members={members}
                  cycles={{ history: recent, targetStart: buildTarget(new Date()), cadenceDays: household.shop_cadence_days }} onSaveMeal={onSaveMeal} onRetireMeal={onRetireMeal} libraryStale={libraryStale} savingMeal={mealSaving} />
              )}
              {step === 'plan' && household && liveCycle && !(ahead || nextCycle) && (
                <button type="button" className="text-[12px] text-muted-foreground lowercase underline underline-offset-2 px-1 min-h-[44px]" onClick={() => setAhead(true)}>planning ahead?</button>
              )}
              {step === 'plan' && household && liveCycle && (ahead || nextCycle) && (
                <div className="tile p-3 flex items-center justify-between gap-3">
                  <p className="text-[12px] text-muted-foreground lowercase">
                    {nextCycle ? `planning ahead · this menu starts ${upcoming?.week_start ?? nextCycleStart(liveCycle)}` : `changing the menu you are on · it started ${liveCycle.week_start}`}
                  </p>
                  <button type="button" className="pill-quiet px-3 py-1.5 text-[12px] lowercase shrink-0" onClick={() => setNextCycle((n) => !n)}>
                    {nextCycle ? 'change the one you are on instead' : 'plan the one after it'}
                  </button>
                </div>
              )}
              {step === 'list' && list && plan && listId && stale && (
                <div className="tile p-4 space-y-3">
                  <div className="status-msg danger text-[12px]" role="status">
                    the household changed after this list was built — its quantities are out of date
                  </div>
                  <button type="button" className="pill-volt w-full py-3 text-sm" onClick={() => setStep('plan')}>rebuild the list</button>
                </div>
              )}
              {step === 'week' && plan && (
                <WeekView key={plan.id} plan={plan} meals={meals} weeks={cycleWeeks(asCycle(plan))} today={new Date()} saving={movingDinner || busy || refreshing}
                  onMove={onMoveDinner} onRecipe={(slug, servings) => setRecipe({ slug, servings })} onExport={onExport} />
              )}
              {step === 'list' && list && plan && listId && !stale && (
                // Keyed by the list: opening another cycle REMOUNTS the checklist, so
                // its outbox, refs and effects never straddle two lists (Codex, round 5).
                <>
                  {shopped(list.items) && (
                    <button type="button" className="pill-quiet w-full min-h-[48px] text-[13px] lowercase" disabled={busy} onClick={() => setStep('week')}>all bought · see your week</button>
                  )}
                  {askStarter && (
                    <section className="tile p-3 space-y-2" aria-label="staples and snacks">
                      <p className="text-sm px-1 lowercase">staples and snacks, set up once</p>
                      <p className="text-[12px] text-muted-foreground px-1">coffee, fruit, snacks: pick them now and every list has them.</p>
                      <div className="flex gap-2">
                        <button type="button" className="pill-quiet px-4 min-h-[44px] text-[12px] lowercase" onClick={closeStarter}>not now</button>
                        <button type="button" className="pill-quiet flex-1 min-h-[44px] text-[12px] lowercase font-semibold" onClick={() => setStarter('open')}>set it up</button>
                      </div>
                    </section>
                  )}
                  {starter === 'open' && customOn && <StarterList sectionOrder={sectionOrder} already={staples.map((x) => x.item)} onAdd={onAddCustom} onSaving={setBusy} waiting={busy || refreshing || refreshFailed} onClose={closeStarter} />}
                  <Checklist key={listId} listId={listId} version={list.version} versions={versions} items={list.items} sectionOrder={sectionOrder}
                    onRowItems={onRowItems} send={send} refetch={refetch} full={full} onHave={onHave} onSome={onSome}
                    onRegenerate={() => setStep('plan')} locked={busy} paused={refreshing || refreshFailed}
                    onRemoveCustom={customOn ? (key) => void onRemoveCustom(key) : undefined} onStopStaple={customOn ? onStopStapleLine : undefined} />
                  {customOn && (
                    <AddItem sectionOrder={sectionOrder} staples={staples} busy={adding} onAdd={onAddCustom} onStopStaple={(id) => void onStopStaple(id)}
                      onStarter={starter === 'open' || askStarter ? undefined : () => { setStarter('open'); window.scrollTo({ top: 0 }) }} />
                  )}
                </>
              )}
            </>
          )}
        </PremiumGate>
      </div>
      <BottomNav />
    </div>
  )
}
