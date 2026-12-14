'use client'

// ── Fuel step 2 — what do you already have? (FOR-281) ───────────────────────
// The draft shopping list — everything the menu needs, staples included, in
// store order — and one tap on a line says "have it". A second tap puts it
// back. Meat and seafood carry a "have some" box up front, in pounds where the
// line is in ounces, because that is how a freezer is counted; every other line has the
// same box one tap away. There is no search and nothing is typed by name.
//
// This screen holds ROWS ON HAND and nothing else (onhand.ts). What each line
// looks like — covered, part covered, bought — is read back from the solver
// run on those rows, so the screen can never show a list the build would not
// produce. Nothing here can be changed while a build is in flight: the build
// took the rows as they stood, and a tap it could not honour would be a lie
// (Codex r3). "Build my list" hands the rows to the page, which saves them as the
// household's inventory and builds through the one path there has ever been.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Household, InventoryItem, ListItem, MealRow, Plan } from '../../lib/fuel/types'
import { MEAT_SECTION, SECOND_TRIP_SECTION } from '../../lib/fuel/solve'
import { isCustom, sectionsInOrder, type StapleRow } from '../../lib/fuel/custom'
import { draftList, draftSignature, haveUnit, lastTime, lineStates, listWith, markHave, pantryBasics, putBack, rememberRows, setSome, someQty, startRows, stapleLines, type LastBuild, type PriorBuild } from '../../lib/fuel/onhand'
import { exactQty as fmtQty } from '../../lib/fuel/buyable'

const NO_STAPLES: StapleRow[] = []
const qtyText = (qty: number, unit: string) => fmtQty({ qty, unit })

export default function HaveStep({ household, meals, plan, staples = NO_STAPLES, prior = null, last = null, building, resume, onHold, onBack, onBuild }: {
  household: Household; meals: MealRow[]
  /** The nights step 1 settled on. */
  plan: Plan
  /** The items on every list, shown where they will land. Empty when the page cannot write custom lines. */
  staples?: StapleRow[]
  building: boolean
  /** The build this one would rebuild — the lines its list was STORED with and the rows it was built with — or null when the build is a new one. What a rebuild lets stand is judged against it (onhand.ts, Codex r2). */
  prior?: PriorBuild | null
  /** The newest build's stored list, or null when there has been none: what it covered opens covered again, and a pantry basic it was buying stays a need (FOR-440). */
  last?: LastBuild | null
  /** What this same step 2 held when it was last on screen: it opens on that rather than on the saved stock, so leaving it loses nothing (Codex r1). */
  resume?: { rows: InventoryItem[]; skipped: string[]; draft: string }
  /** What is ticked, told to the page as it changes — so it survives however step 2 is left: the back button, the steps above, the gear (Codex r2). `draft` says which draft list it was ticked on. */
  onHold?: (rows: InventoryItem[], skipped: string[], draft: string) => void
  onBack: () => void
  /** Build the list with these rows on hand. `skipKeys` are the staple lines ticked "have it", to come off this one list; `keepKeys` the ones left unticked, which the list must carry. */
  onBuild: (rows: InventoryItem[], skipKeys: string[], keepKeys: string[]) => void
}) {
  // Saved stock always opens counted, on every build — a new week after an
  // old plan included — and the lines it covers open ticked (FOR-281; Andrew,
  // 2026-10-12: "I think we want the on hand items pre ticked in the case of
  // any overlapping items between weeks"). Any line can still be untapped.
  // Before this it counted only when saved after the newest plan (FOR-177).
  const counts = true
  const draft = useMemo(() => draftList(household, meals, plan), [household, meals, plan])
  const basics = useMemo(() => pantryBasics(meals), [meals])
  const remembered = useMemo(() => rememberRows(startRows(household.inventory, draft.items, counts, prior), draft.items, basics, last, household.inventory), [household, draft, counts, prior, basics, last])
  const opened = remembered.rows
  // What was held comes back only onto the draft it was ticked on: the same
  // lines at the same amounts (Codex r4).
  const signature = useMemo(() => draftSignature(draft.items), [draft])
  const resumed = resume && resume.draft === signature ? resume : undefined
  const [rows, setRows] = useState<InventoryItem[]>(() => resumed?.rows ?? opened)
  const [skipped, setSkipped] = useState<Set<string>>(() => new Set(resumed?.skipped ?? []))
  const [open, setOpen] = useState<Set<string>>(new Set())
  // What is being typed in a "have some" box, as typed: "1." is not yet a
  // number and must not be rewritten under the thumb.
  // Held per INGREDIENT, not per line: "have some" is the stock of that
  // ingredient, so salmon on both trips is one number in two boxes, and a box
  // must never go on showing a quantity the other one has replaced (Codex r9).
  const [typed, setTyped] = useState<Record<string, string>>({})
  const boxOf = (l: ListItem) => `${l.item.trim().toLowerCase()}|${haveUnit(l)}`
  const hold = useRef(onHold)
  useEffect(() => { hold.current = onHold })
  useEffect(() => { hold.current?.(rows, [...skipped], signature) }, [rows, skipped, signature])
  const states = useMemo(() => lineStates(draft.items, listWith(household, meals, plan, rows)), [draft, household, meals, plan, rows])
  const custom = useMemo(() => stapleLines(staples), [staples])

  const main = [...draft.items.filter((l) => !l.second_trip), ...custom]
  const sections: Array<{ title: string; items: ListItem[]; note?: string }> = sectionsInOrder(main, household.store_section_order).map((s) => ({ title: s.section, items: s.items }))
  const trip2 = draft.items.filter((l) => l.second_trip)
  if (trip2.length) sections.push({ title: SECOND_TRIP_SECTION, items: trip2, note: 'the second shop — fresh fish and produce for week two, bought closer to the night' })

  const haveLine = (l: ListItem) => (isCustom(l) ? skipped.has(l.key) : !!states.get(l.key)?.have)
  const all = [...draft.items, ...custom]
  const have = all.filter(haveLine).length
  // Saved stock that did not open counted, for a line on this list: offered
  // back, one tap a line. That is now only a rebuild whose plan never cooked
  // the ingredient (onhand.ts). The note says so only when there is some.
  const offer = (l: ListItem): number | null => (someQty(opened, l) === null ? lastTime(household.inventory, l) : null)
  const offered = draft.items.some((l) => offer(l) !== null)

  const tap = (l: ListItem) => {
    if (isCustom(l)) { setSkipped((s) => { const n = new Set(s); if (n.has(l.key)) n.delete(l.key); else n.add(l.key); return n }); return }
    setTyped((t) => { const n = { ...t }; delete n[boxOf(l)]; return n })
    const others = draft.items.flatMap((o) => { const state = states.get(o.key); return state ? [{ line: o, state }] : [] })
    setRows((r) => (states.get(l.key)?.have ? putBack(r, l, others) : markHave(r, l, states.get(l.key)?.buying)))
  }
  const type = (l: ListItem, text: string) => {
    setTyped((t) => ({ ...t, [boxOf(l)]: text }))
    setRows((r) => setSome(r, l, Number(text)))
  }

  return (
    <div className="space-y-3">
      <section className="tile p-5 space-y-2">
        <p className="eyebrow-mono">before you shop</p>
        <h2 className="text-[26px] lowercase">what do you already have?</h2>
        <p className="text-sm text-muted-foreground">only what this menu cooks, in store order. spices, oil and what you had last time start ticked — tap anything you need to put it back on the list.</p>
        {offered && <p className="status-msg text-[12px]" role="status">some of what you had last time is not counted yet — it may have been eaten since. tap &quot;still have&quot; on what is still there.</p>}
      </section>

      {sections.map((s) => (
        <section key={s.title} className="tile p-3" aria-label={s.title.toLowerCase()}>
          <p className="eyebrow-mono px-1 mb-1">{s.title.toLowerCase()}</p>
          {s.note && <p className="text-[11px] text-muted-foreground px-1 mb-2">{s.note}</p>}
          <ul className="space-y-1">
            {s.items.map((l) => {
              const own = isCustom(l)
              const st = states.get(l.key)
              const got = haveLine(l)
              const some = own ? null : someQty(rows, l)
              const part = !own && !got && !!st && st.buying < l.qty
              const last = own ? null : offer(l)
              const box = !own && (l.section === MEAT_SECTION || open.has(l.key) || part)
              return (
                <li key={l.key} className="space-y-1">
                  <div className="flex items-stretch gap-1">
                    <button type="button" onClick={() => tap(l)} aria-pressed={got} disabled={building} aria-label={`${l.item} — ${got ? 'you have it, tap to put it back on the list' : 'tap if you have it'}`}
                      className={`row-recessed w-full min-w-0 flex items-center gap-3 px-3 py-3 text-left ${got ? 'text-muted-foreground' : ''}`}>
                      <span className={`day-pill shrink-0 ${got ? 'on' : ''}`} aria-hidden="true" />
                      <span className={`flex-1 min-w-0 text-sm ${got ? 'line-through' : ''}`}>
                        {l.item}
                        {own
                          ? <span className="eyebrow-mono-sm ml-2">every list</span>
                          : <span className="data-mono ml-2"><b>{fmtQty(l)}</b>{l.inferred && <span className="ml-1 text-muted-foreground">est.</span>}</span>}
                      </span>
                      <span className="shrink-0 text-[10px] lowercase text-muted-foreground">
                        {got ? (remembered.why.get(l.key) === 'last time' ? 'had it last time' : remembered.why.get(l.key) === 'pantry basic' ? 'usually have' : 'have it') : part && st ? `buying ${qtyText(st.buying, l.unit)}` : ''}
                      </span>
                    </button>
                    {!own && !box && (
                      <button type="button" className="pill-quiet shrink-0 px-3 text-[11px] lowercase" aria-label={`you have some ${l.item}`} disabled={building}
                        onClick={() => setOpen((o) => new Set(o).add(l.key))}>some</button>
                    )}
                  </div>
                  {box && (
                    <div className="flex items-center gap-2 pl-10 pr-1">
                      <label className="text-[11px] text-muted-foreground lowercase" htmlFor={`some-${l.key}`}>have some</label>
                      <input id={`some-${l.key}`} type="number" inputMode="decimal" min={0} step={0.5} placeholder="0" disabled={building}
                        value={typed[boxOf(l)] ?? (some === null ? '' : String(some))} onChange={(e) => type(l, e.target.value)}
                        className="row-recessed w-20 px-2 py-1.5 text-sm bg-transparent outline-none stat-num" aria-label={`how much ${l.item} you have, in ${haveUnit(l)}`} />
                      <span className="data-mono">{haveUnit(l)}</span>
                      {last !== null && some === null && !got && (
                        <button type="button" className="pill-quiet px-3 py-1.5 text-[11px] lowercase" disabled={building} onClick={() => type(l, String(last))}>
                          still have {qtyText(last, haveUnit(l))}
                        </button>
                      )}
                    </div>
                  )}
                  {!box && last !== null && !got && (
                    <div className="pl-10">
                      <button type="button" className="pill-quiet px-3 py-1.5 text-[11px] lowercase" disabled={building} onClick={() => type(l, String(last))}>
                        still have {qtyText(last, haveUnit(l))}
                      </button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}

      <div className="tile p-4 space-y-3">
        <p className="data-mono"><b>{all.length - have}</b> to buy · <b>{have}</b> you have</p>
        <button type="button" className="pill-volt w-full py-3 text-sm" disabled={building} onClick={() => onBuild(rows, custom.filter((l) => skipped.has(l.key)).map((l) => l.key), custom.filter((l) => !skipped.has(l.key)).map((l) => l.key))}>
          {building ? 'building the list…' : 'build my list'}
        </button>
        <button type="button" className="pill-quiet w-full py-2 text-[12px] lowercase" disabled={building} onClick={onBack}>back to the menu</button>
      </div>
    </div>
  )
}
