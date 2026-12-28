'use client'

// ── Fuel checklist — the deliverable (L8) ───────────────────────────────────
// Store-section order, tappable, progress visible, one-handed. Every tick
// shows whether it SAVED: the row is authoritative (ticks.ts), so a tick is
// pending until the database function returns the row, and it says so on
// the row itself. Offline, the outbox keeps the intent and the row shows it
// as queued; when the network is back, it flushes and the row takes over.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, CloudOff, Loader2, RefreshCw } from 'lucide-react'
import type { ListItem } from '../../lib/fuel/types'
import { HAVE_IT_REASON, SECOND_TRIP_SECTION } from '../../lib/fuel/solve'
import { haveUnit } from '../../lib/fuel/onhand'
import { onHandOf } from '../../lib/fuel/havelist'
import { isCustom, sectionsInOrder } from '../../lib/fuel/custom'
import { buyableQty, exactQty, neededQty } from '../../lib/fuel/buyable'
import { costcoOrder, costcoPack, readCostco, writeCostco } from '../../lib/fuel/costco'
import { acknowledge, adopt, drop, enqueue, hold, nextExpiry, orphans, outboxKey, outboxPrefix, ORPHAN_AFTER_MS, outstanding, pendingFor, progress, reconcile, released, render, type StoredOutbox, type TickIntent } from '../../lib/fuel/ticks'

// Keys with a write in flight, PER LIST and shared across mounts: a checklist
// unmounted mid-write (the athlete switched steps) still has that write
// outstanding when the next instance mounts, and that instance's first
// reconciliation read must not prune the intent the write is about to
// overturn (Codex, round 4).
// A COUNT per key, not a set: two requests for one key can be outstanding
// across a remount, and the first to land must not clear the second's
// protection (Codex, round 12).
const inFlightByList = new Map<string, Map<string, number>>()
const inFlightFor = (listId: string) => { let s = inFlightByList.get(listId); if (!s) { s = new Map(); inFlightByList.set(listId, s) } return s }

// One write at a time PER LIST, across mounts. `flushing` is instance-local,
// so a remounted checklist could send a newer intent while the unmounted
// instance's older request was still outstanding — and if the older one
// committed last it would overwrite the newer (Codex, round 5). Every send
// is chained on the list's queue, so a newer intent waits for whatever is
// already in flight, whichever instance sent it. The page's own writes to the
// list — adding and removing the athlete's items (FOR-240) — go through the
// same queue, so no answer, from a tick, a re-read or an add, lands out of
// order and puts an older row over a newer one (Codex r1).
const sendQueues = new Map<string, Promise<unknown>>()
export function sendQueued<T>(listId: string, fn: () => Promise<T>): Promise<T> {
  const prev = sendQueues.get(listId) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(fn)
  sendQueues.set(listId, next.catch(() => undefined))
  return next
}

// One outbox PER LIST PER TAB (Codex, round 9). Two tabs on the same list
// used to write the same key, and the last writer erased the other's
// pending ticks. Each tab now writes its own key, stamped with when it was
// last alive; a tab that hides or closes stamps zero. A mount, or a tab
// coming back into view, adopts the outboxes of tabs that are gone —
// stamped zero, or silent past the orphan window — so a closed tab's ticks
// are flushed by the next tab on the list. The tab id is minted
// once per DOCUMENT: a remount within the same tab keeps its outbox (a
// sessionStorage id let a remount mistake its own fresh stamp for a
// duplicate's — Codex, round 10); a reload is a new document, and pagehide
// stamped the old outbox zero, so the new one adopts it at once; a
// duplicated tab is a new document too, with its own id. A hidden tab
// RELEASES its outbox — no heartbeat, no flush, and never a re-write of a
// key another tab has taken — and a tab that wakes to find its outbox
// taken drops those intents rather than sending them twice.
let tab: string | null = null
function tabId(): string { return tab ?? (tab = Math.random().toString(36).slice(2, 10)) }
function parseStored(raw: string | null): StoredOutbox | null {
  try { const s = raw ? (JSON.parse(raw) as StoredOutbox) : null; return s && Array.isArray(s.intents) ? s : null } catch { return null }
}
/** Every other tab's outbox for this list, as stored. */
function foreignOutboxes(listId: string): Array<{ key: string; stored: StoredOutbox }> {
  const others: Array<{ key: string; stored: StoredOutbox }> = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k || !k.startsWith(outboxPrefix(listId)) || k === outboxKey(listId, tabId())) continue
      const stored = parseStored(localStorage.getItem(k))
      if (stored) others.push({ key: k, stored })
    }
  } catch { /* storage unavailable */ }
  return others
}
/** Run `fn` holding a lock on this list's adoption shared ACROSS documents, where the browser has Web Locks; otherwise as is. */
function withAdoptionLock<T>(listId: string, fn: () => T): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  return locks ? (locks.request(`dad-strength-fuel-adopt:${listId}`, () => fn()) as Promise<T>) : Promise.resolve().then(fn)
}
/**
 * Take over the outboxes of tabs that are gone: their intents come back,
 * their keys go. Under a lock shared across documents — two visible tabs
 * could otherwise both read a released outbox before either removed it,
 * and both flush it (Codex, round 14) — and the taken intents are
 * persisted under this tab's key BEFORE the lock is let go, so the next
 * taker finds them claimed. A hidden tab takes nothing — it could not hold
 * it. Returns what was taken; `own` is read at take time.
 */
function adoptOrphans(listId: string, own: () => TickIntent[]): Promise<TickIntent[]> {
  return withAdoptionLock(listId, () => {
    try {
      if (document.visibilityState === 'hidden') return []
      const others = foreignOutboxes(listId)
      const gone = orphans(others.map((o) => o.stored), tabId(), Date.now())
      for (const o of others) if (gone.includes(o.stored)) localStorage.removeItem(o.key)
      const taken = gone.flatMap((s) => s.intents)
      if (taken.length) writeOutbox(listId, adopt(own(), taken))
      return taken
    } catch { return [] }
  })
}
/** This tab's own persisted outbox; what other tabs left is taken on mount, under the lock. */
function readOutbox(listId: string): TickIntent[] {
  try { return parseStored(localStorage.getItem(outboxKey(listId, tabId())))?.intents ?? [] } catch { return [] }
}
/**
 * Persist this tab's outbox under its own key; returns whether storage
 * works. Hidden, or leaving, the outbox is RELEASED — stamped zero for
 * another tab to take — and is re-written only while it is still ours:
 * never recreated after a take, or a replay on waking could overwrite the
 * taker's newer saves (Codex, round 10). Not released while one of this
 * tab's writes is in flight: the claim holds until it lands (round 11).
 */
function writeOutbox(listId: string, outbox: TickIntent[], leaving = false): boolean {
  try {
    const k = outboxKey(listId, tabId())
    if (!outbox.length) { localStorage.removeItem(k); return true }
    const rel = released(leaving || document.visibilityState === 'hidden', outstanding(inFlightFor(listId)))
    if (rel && localStorage.getItem(k) === null) return true
    localStorage.setItem(k, JSON.stringify({ tab: tabId(), alive: rel ? 0 : Date.now(), intents: outbox } satisfies StoredOutbox))
    return true
  } catch { return false /* storage unavailable: intents live in memory only */ }
}
/**
 * Retire an acknowledged intent from this tab's PERSISTED outbox — for an
 * instance that has unmounted, whose in-memory outbox is stale and whose
 * state is gone. Left there, the intent would be replayed on the next
 * mount over whatever another tab has since saved (Codex, round 13). The
 * stored outbox is the one edited, so a newer instance's intents survive.
 */
function retireStored(listId: string, acked: TickIntent) {
  try {
    const k = outboxKey(listId, tabId())
    const stored = parseStored(localStorage.getItem(k))
    if (!stored) return
    const rest = acknowledge([], stored.intents, acked).outbox
    if (rest.length) localStorage.setItem(k, JSON.stringify({ ...stored, intents: rest } satisfies StoredOutbox)); else localStorage.removeItem(k)
  } catch { /* storage unavailable */ }
}
/** Is this tab's outbox still on disk? Storage that cannot answer is taken as yes. */
function ownKeyPresent(listId: string): boolean {
  try { return localStorage.getItem(outboxKey(listId, tabId())) !== null } catch { return true }
}

/** A list row's amount as you buy it (FOR-439 H5): whole onions, cartons, cans. The recipe keeps exact amounts. */
export const fmtQty = (i: Pick<ListItem, 'qty' | 'unit'> & { item?: string }) => buyableQty(i)

/** The buyable amount as [what a phone shows, the second reading only wider screens show] (FOR-439 H4).
 *  Weights lead with pounds ("1.5 lb", then "24 oz"); everything else keeps buyableQty's order. */
export const fmtQtyParts = (i: Pick<ListItem, 'qty' | 'unit'> & { item?: string }): [string, string | null] => qtyParts(fmtQty(i))
const qtyParts = (s: string): [string, string | null] => {
  const k = s.indexOf(' · ')
  if (k < 0) return [s, null]
  const first = s.slice(0, k), second = s.slice(k + 3)
  return / lb$/.test(second) ? [second, first] : [first, second]
}

export default function Checklist({ listId, version, versions, items: rowItems, sectionOrder, onRowItems, send, refetch, full, onHave, onSome, onRegenerate, onRemoveCustom, onStopStaple, paused = false, locked = false }: {
  listId: string
  version: number
  versions: number[]
  /** The row's items — the truth. */
  items: ListItem[]
  /** The aisle order the list was built with. Sections are walked in it, the athlete's own lines included (FOR-240). */
  sectionOrder: string[]
  /** The row answered: replace the truth — for THIS list; the page ignores a stale list's answer. */
  onRowItems: (listId: string, items: ListItem[]) => void
  /** The one write path: returns the row's items, or null on failure. */
  send: (key: string, checked: boolean) => Promise<ListItem[] | null>
  /** A fresh read of the row. */
  refetch: () => Promise<ListItem[] | null>
  /** Every solver line at its full amount, by key: how much of a partly bought line is already on hand. */
  full: Map<string, ListItem>
  /** Have it, or need it (FOR-446). True once the row holds it. */
  onHave: (item: ListItem, have: boolean) => Promise<boolean>
  /** Only this much of it is in the kitchen, in the line's have-unit. */
  onSome: (item: ListItem, amount: number) => Promise<boolean>
  onRegenerate: () => void
  /** Take one of the athlete's own lines off this list. Absent until the custom-items migration is applied. */
  onRemoveCustom?: (key: string) => void
  /** Stop the staple a line was merged from, in one tap on the line: off this list and every new list (FOR-240, Andrew). Absent until the migration is applied. */
  onStopStaple?: (key: string) => void
  /** The page is re-reading the household and the plan (on waking, on reconnect): nothing is sent until it has, so no tick lands on a superseded list (Codex, round 17). */
  paused?: boolean
  /** The page is saving to this list: nothing here may leave it until that lands. */
  locked?: boolean
}) {
  const pausedRef = useRef(paused)
  pausedRef.current = paused
  const [outbox, setOutbox] = useState<TickIntent[]>(() => (typeof window === 'undefined' ? [] : readOutbox(listId)))
  const [failed, setFailed] = useState<Set<string>>(new Set())
  const [online, setOnline] = useState(true)
  const [lastSaved, setLastSaved] = useState<number | null>(null)
  const flushing = useRef(false)
  const outboxRef = useRef(outbox)
  outboxRef.current = outbox
  // Every acknowledgement bumps this. A reconciliation read that started
  // before an acknowledgement and resolved after it is STALE — it would put
  // the older snapshot back over the row's newer answer — so it is discarded
  // and the next mount or reconnect reads again (Codex, round 2).
  const writes = useRef(0)
  // Keys with a write in flight. A reconciliation read that lands while one
  // is outstanding must not prune that key's newer intent (Codex, round 3).
  const inFlight = useRef<Map<string, number>>(inFlightFor(listId))
  // This instance's lifetime. An acknowledgement that arrives after unmount
  // belongs to nobody: the write committed, the next instance's reconcile
  // read will see it, and publishing it here would put an older snapshot
  // over what the new instance has since done (Codex, round 4).
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const persisted = useRef(true)
  useEffect(() => { persisted.current = writeOutbox(listId, outbox) }, [listId, outbox])
  // While intents are pending and the tab is VISIBLE it stamps its outbox
  // alive, so no other tab adopts it; hidden, it stamps nothing (Codex,
  // round 10) — unless a write is still in flight, when the claim must hold
  // until it lands (round 11); on pagehide it releases, so the next tab can
  // take it at once.
  const holding = outbox.length > 0
  useEffect(() => {
    if (!holding) return
    const stamp = () => { if (document.visibilityState === 'visible' || outstanding(inFlight.current)) writeOutbox(listId, outboxRef.current) }
    const hide = () => writeOutbox(listId, outboxRef.current, true)
    const id = window.setInterval(stamp, ORPHAN_AFTER_MS / 3)
    window.addEventListener('pagehide', hide)
    return () => { window.clearInterval(id); window.removeEventListener('pagehide', hide) }
  }, [listId, holding])
  // Hidden: let the outbox go, so a visible tab can take the ticks. Shown
  // again (or restored from the back-forward cache): if another tab took
  // them meanwhile they are its to flush — dropped here, never sent twice;
  // otherwise the stamp is renewed. Then adopt what other tabs left, and
  // re-read the row. A visible tab also takes an outbox the moment another
  // tab releases it (the storage event), and re-reads the row only when it
  // took something (Codex, round 10).
  // A foreign claim still alive — a reload with a write in flight leaves
  // its old document's — lapses in time, and nothing else would look again
  // then: the next look is scheduled for when it does (Codex, round 12).
  const [wake, setWake] = useState(0)
  useEffect(() => {
    let timer: number | undefined
    const schedule = () => {
      window.clearTimeout(timer)
      const wait = nextExpiry(foreignOutboxes(listId).map((o) => o.stored), tabId(), Date.now())
      if (wait !== null) timer = window.setTimeout(() => { if (document.visibilityState === 'visible') void wakeUp(false) }, wait + 250)
    }
    const wakeUp = async (reread: boolean) => {
      if (outboxRef.current.length && persisted.current && !ownKeyPresent(listId)) { outboxRef.current = []; setOutbox([]) }
      const taken = await adoptOrphans(listId, () => outboxRef.current)
      if (!mounted.current) return
      const next = adopt(outboxRef.current, taken)
      const took = next !== outboxRef.current
      if (took) { outboxRef.current = next; setOutbox(next) } else writeOutbox(listId, next)
      if (reread || took) setWake((n) => n + 1)
      schedule()
    }
    schedule()
    void wakeUp(false)
    const onVisibility = () => { if (document.visibilityState === 'hidden') writeOutbox(listId, outboxRef.current); else void wakeUp(true) }
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) void wakeUp(true) }
    const onStorage = (e: StorageEvent) => {
      if (!e.key || !e.key.startsWith(outboxPrefix(listId)) || e.key === outboxKey(listId, tabId()) || document.visibilityState !== 'visible') return
      const stored = parseStored(e.newValue)
      // A release is taken now; a claim that appears or renews is looked at
      // again when it lapses (Codex, round 13).
      if (stored?.alive === 0) void wakeUp(false); else schedule()
    }
    document.addEventListener('visibilitychange', onVisibility); window.addEventListener('pageshow', onShow); window.addEventListener('storage', onStorage)
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', onVisibility); window.removeEventListener('pageshow', onShow); window.removeEventListener('storage', onStorage) }
  }, [listId])
  useEffect(() => {
    setOnline(navigator.onLine)
    const up = () => setOnline(true), down = () => setOnline(false)
    window.addEventListener('online', up); window.addEventListener('offline', down)
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down) }
  }, [])

  // Flush the outbox in order. Each acknowledgement REPLACES the render with
  // the row's items; a failure leaves the intent queued and marks it. A
  // HIDDEN tab does not flush: its outbox is released for a visible tab to
  // take, and sending meanwhile could replay what that tab has since
  // changed (Codex, round 10).
  const flush = useCallback(async () => {
    if (flushing.current) return
    flushing.current = true
    try {
      while (outboxRef.current.length > 0 && navigator.onLine && mounted.current && document.visibilityState !== 'hidden' && !pausedRef.current) {
        const intent = outboxRef.current[0]
        hold(inFlight.current, intent.key)
        let items: ListItem[] | null = null
        try { items = await sendQueued(listId, () => send(intent.key, intent.checked)) } finally { drop(inFlight.current, intent.key) }
        // The row answered an instance that has since unmounted: the intent is
        // retired from the persisted outbox all the same — the row snapshot is
        // not published, but the intent must not be replayed (Codex, round 13).
        if (items && !mounted.current) retireStored(listId, intent)
        if (!mounted.current) break
        // A refusal leaves the intent queued; hidden by now, the claim held for
        // the write is let go so another tab can retry it (Codex, round 11).
        if (!items) { setFailed((f) => new Set(f).add(intent.key)); writeOutbox(listId, outboxRef.current); break }
        const next = acknowledge(items, outboxRef.current, intent)
        outboxRef.current = next.outbox
        setOutbox(next.outbox)
        setFailed((f) => { const n = new Set(f); n.delete(intent.key); return n })
        writes.current += 1
        onRowItems(listId, next.items)
        setLastSaved(Date.now())
      }
    } finally { flushing.current = false }
  }, [send, onRowItems, listId])

  // On mount and on reconnect: re-read the row (the truth), drop intents it
  // already satisfies, then flush what is left. The read goes through the
  // list's send queue, so it cannot overlap a write from ANY instance —
  // including one an unmounted checklist left outstanding (Codex, round 6).
  // The epoch guard below is belt to that brace.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const seen = writes.current
      const fresh = await sendQueued(listId, refetch)
      if (cancelled) return
      if (fresh && writes.current === seen) {
        const r = reconcile(fresh, outboxRef.current, new Set(inFlight.current.keys()))
        outboxRef.current = r.outbox; setOutbox(r.outbox); onRowItems(listId, r.items)
      }
      void flush()
    })()
    return () => { cancelled = true }
  }, [online, listId, refetch, onRowItems, flush, wake, paused])

  const tap = (item: ListItem, shown: boolean) => {
    // A row that says "not saved · tap again" is retried AS ASKED: the tap
    // re-sends the failed intent's value rather than flipping the shown one
    // (Codex, round 4). Any other tap toggles what is shown.
    const failedIntent = failed.has(item.key) ? pendingFor(outboxRef.current, item.key) : undefined
    const intent: TickIntent = { key: item.key, checked: failedIntent ? failedIntent.checked : !shown, at: Date.now() }
    const next = enqueue(outboxRef.current, intent)
    outboxRef.current = next; setOutbox(next)
    setFailed((f) => { const n = new Set(f); n.delete(item.key); return n })
    void flush()
  }

  // Have or need. The page writes it and the row answers, like an add; until it
  // does, the row shows where he put it and takes no second tap. A write that
  // fails puts the row back as it was, and the page says so.
  const [switching, setSwitching] = useState<Map<string, boolean>>(new Map())
  // Costco sizes and Costco's walk (FOR-442): how the list is shown, never what it holds.
  const [costco, setCostco] = useState(readCostco)
  const flipCostco = () => { writeCostco(!costco); setCostco(!costco) }

  const [openSome, setOpenSome] = useState<string | null>(null)
  const [someText, setSomeText] = useState('')
  const during = async (key: string, side: boolean, write: () => Promise<boolean>) => {
    setSwitching((m) => new Map(m).set(key, side))
    try { return await write() } finally { setSwitching((m) => { const n = new Map(m); n.delete(key); return n }) }
  }
  const flip = async (i: ListItem, have: boolean) => {
    // Opened now, shown once saved: "only some?" is about the row just tapped.
    setOpenSome(have ? i.key : null); setSomeText('')
    if (!(await during(i.key, have, () => onHave(i, have)))) setOpenSome((k) => (k === i.key ? null : k))
  }
  const only = async (i: ListItem) => {
    if (await during(i.key, i.stocked, () => onSome(i, Number(someText)))) { setOpenSome((k) => (k === i.key ? null : k)); setSomeText('') }
  }

  const rendered = useMemo(() => render(rowItems, outbox, failed), [rowItems, outbox, failed])
  // A row he has keeps its place (FOR-446): dimmed, out of the buy count, one
  // tap from being needed again.
  const main = rendered.filter((i) => !i.second_trip)
  const trip2 = rendered.filter((i) => i.second_trip)
  // Grouped by aisle in the household's walk, not by adjacency: the athlete's
  // lines are stored after the solver's and must still land in their own
  // aisle, once (FOR-240).
  const sections: Array<{ title: string; items: typeof rendered; note?: string }> = sectionsInOrder(main, costco ? costcoOrder(sectionOrder) : sectionOrder).map((s) => ({ title: s.section, items: s.items }))
  if (trip2.length) sections.push({ title: SECOND_TRIP_SECTION, items: trip2, note: 'the second shop — fresh fish and produce for week two, bought closer to the night' })
  const p = progress(rowItems)
  const had = rowItems.length - p.total
  const pending = outbox.length
  const estimates = rendered.some((i) => i.inferred)

  return (
    <div className="space-y-4">
      <div className="tile p-4">
        <p className="eyebrow-mono">the list · v{version}{versions.length > 1 ? ` · ${versions.length} versions kept` : ''}</p>
        <div className="flex items-end justify-between gap-3">
          <div>
            <p className="stat-num text-[44px] mt-1">{p.done}<span className="text-muted-foreground">/{p.total}</span></p>
            <p className="text-[11px] text-muted-foreground lowercase">{p.total - p.done} to buy{had > 0 ? ` · ${had} you have` : ''}</p>
          </div>
          <button type="button" onClick={onRegenerate} disabled={locked} className="pill-quiet shrink-0 whitespace-nowrap px-3 min-h-[44px] text-[12px] lowercase flex items-center gap-1.5">
            <RefreshCw size={12} aria-hidden="true" /> change the menu
          </button>
        </div>
        <div className={`status-msg ${online ? 'good' : 'danger'} mt-3 text-[12px]`} role="status" aria-live="polite">
          {!online && `offline · ${pending} tick${pending === 1 ? '' : 's'} queued — they save when you are back on signal`}
          {online && pending > 0 && `saving ${pending}…`}
          {online && pending === 0 && failed.size === 0 && (lastSaved ? `every tick saved · ${new Date(lastSaved).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'every tick saved')}
          {online && failed.size > 0 && pending === 0 && 'a tick did not save — tap it again'}
        </div>
        {/* The legend used to say "The proteins are exact." That was true of the
            13 seeded meals, whose protein figures are Andrew's own portions,
            and FOR-257 added 24 whose every quantity — protein included — is an
            estimate from standard home-cook practice. Marking those lines
            `est.` fixed the marker and left the explanation contradicting it
            (Codex r2). The legend says what the marker means and claims
            nothing about the lines that lack it. */}
        <button type="button" role="switch" aria-checked={costco} onClick={flipCostco}
          className="tap-row row-recessed w-full min-h-[48px] mt-3 px-3 py-2 flex items-center gap-3 text-left">
          <span className="flex-1 min-w-0">
            <span className="block text-sm lowercase">shopping at costco</span>
            <span className="block text-[11px] text-muted-foreground">{costco ? 'sizes and aisles vary by warehouse. no size shown means buy the amount.' : 'bulk sizes, in the order you walk it'}</span>
          </span>
          <span className={`pill shrink-0 px-3 py-1 text-[12px] ${costco ? 'bg-foreground text-background font-semibold' : 'pill-quiet text-muted-foreground'}`} aria-hidden="true">{costco ? 'on' : 'off'}</span>
        </button>
        {estimates && <p className="text-[11px] text-muted-foreground mt-2">est. = not measured yet; your first cook measures it.</p>}
      </div>

      {sections.map((s) => (
        <section key={s.title} className="tile p-3">
          <p className="eyebrow-mono px-1 mb-1">{s.title.toLowerCase()} · {s.items.some((i) => !i.stocked) ? `${s.items.filter((i) => !i.stocked && i.shown).length}/${s.items.filter((i) => !i.stocked).length}` : 'nothing to buy'}</p>
          {s.note && <p className="text-[11px] text-muted-foreground px-1 mb-2">{s.note}</p>}
          <ul className="space-y-1">
            {s.items.map((i) => {
              // While a switch is saving, the row already stands where he put it.
              const moving = switching.get(i.key)
              const have = moving ?? i.stocked
              const ticked = i.shown && !have
              const part = have ? null : onHandOf(i, full)
              const pack = costco && !have ? costcoPack(i) : null
              const [amount, wide] = !have && !isCustom(i) && i.qty > 0 ? (pack ? qtyParts(neededQty(i)) : fmtQtyParts(i)) : ['', '']
              const under = have
                ? (i.stocked && i.stocked_reason && i.stocked_reason !== HAVE_IT_REASON ? i.stocked_reason : 'you have it')
                : ''
              const canSome = openSome === i.key && !isCustom(i) && full.has(i.key) && moving === undefined
              return (
                <li key={i.key} className="space-y-1">
                  <div className="flex items-stretch gap-1">
                    {/* The whole row is the checkbox (FOR-439 H3); the name takes the
                        room and the amount sits under it, so neither wraps the other. */}
                    <button type="button" role="checkbox" onClick={() => tap(i, i.shown)} aria-checked={ticked} disabled={have}
                      className={`tap-row row-recessed flex-1 min-w-0 min-h-[52px] flex items-center gap-3 px-3 py-2 text-left ${ticked || have ? 'text-muted-foreground' : ''}`}>
                      <span className={`check-box ${ticked ? 'on' : ''} ${have ? 'invisible' : ''}`} aria-hidden="true">{ticked && <Check size={14} strokeWidth={3} />}</span>
                      <span className="flex-1 min-w-0">
                        <span className={`block text-sm ${ticked ? 'line-through' : ''}`}>{i.item}</span>
                        <span className="flex flex-wrap items-center gap-x-2 text-[11px] lowercase text-muted-foreground">
                          {under && <span>{under}</span>}
                          {isCustom(i) && <span className="eyebrow-mono-sm">{i.custom === 'staple' ? 'every list' : 'this list'}</span>}
                          {pack && <span className="data-mono"><b>{pack}</b></span>}
                          {amount && (
                            <span className="data-mono">
                              <span className="whitespace-nowrap">{pack ? `need ${amount}` : <b>{amount}</b>}{part !== null && ' more ·'}</span>{wide && part === null && <span className="hidden min-[480px]:inline"> · {wide}</span>}{i.inferred && <span className="ml-1">est.</span>}
                              {part !== null && <> <span className="whitespace-nowrap">{i.some ? `${i.some} ${haveUnit(i)}` : qtyParts(exactQty({ qty: part, unit: i.unit }))[0]} on hand</span></>}
                            </span>
                          )}
                          <span className="text-foreground inline-flex items-center gap-1" aria-label={`save state: ${moving !== undefined ? 'pending' : i.save}`}>
                            {moving !== undefined && <><Loader2 size={12} aria-hidden="true" /> saving</>}
                            {moving === undefined && i.save === 'saved' && ticked && <><Check size={12} aria-hidden="true" /> saved</>}
                            {moving === undefined && !have && i.save === 'pending' && (online ? <><Loader2 size={12} aria-hidden="true" /> saving</> : <><CloudOff size={12} aria-hidden="true" /> queued</>)}
                            {moving === undefined && !have && i.save === 'failed' && <span className="text-status-danger-ink">not saved · tap again</span>}
                          </span>
                        </span>
                      </span>
                    </button>
                    {i.custom === 'staple' && onStopStaple && (
                      <button type="button" onClick={() => onStopStaple(i.key)} aria-label={`stop ${i.item} — off this list and every new list`}
                        className="pill-quiet shrink-0 px-3 min-w-[44px] text-[11px] lowercase">stop</button>
                    )}
                    {isCustom(i) && i.custom !== 'staple' && onRemoveCustom && (
                      <button type="button" onClick={() => onRemoveCustom(i.key)} aria-label={`take ${i.item} off this list`}
                        className="pill-quiet shrink-0 px-3 min-w-[44px] text-[11px] lowercase">remove</button>
                    )}
                    {/* Have or need (FOR-446): both sides always on show, each its own target. */}
                    <div role="group" aria-label={`${i.item}: have or need`} className="row-recessed shrink-0 flex overflow-hidden">
                      {([['have', true], ['need', false]] as const).map(([word, side]) => (
                        <button key={word} type="button" aria-pressed={have === side} disabled={paused || !online || moving !== undefined}
                          onClick={() => { if (have !== side) void flip(i, side) }}
                          className={`tap-row min-w-[46px] min-h-[44px] px-1 text-[12px] lowercase ${have === side ? 'bg-foreground/10 text-foreground font-semibold' : 'text-muted-foreground'}`}>{word}</button>
                      ))}
                    </div>
                  </div>
                  {canSome && (
                    <form className="flex items-center gap-2 pl-3" onSubmit={(e) => { e.preventDefault(); void only(i) }}>
                      <label className="text-[12px] text-muted-foreground lowercase" htmlFor={`some-${i.key}`}>only some?</label>
                      <input id={`some-${i.key}`} type="number" inputMode="decimal" min={0} step="any" placeholder="0" value={someText} onChange={(e) => setSomeText(e.target.value)}
                        aria-label={`how much ${i.item} you have, in ${haveUnit(i)}`} className="row-recessed w-20 h-11 px-3 text-base bg-transparent stat-num" />
                      <span className="data-mono">{haveUnit(i)}</span>
                      <button type="submit" disabled={!(Number(someText) > 0) || paused || !online} className="pill-quiet h-11 px-4 text-[12px] lowercase font-semibold">save</button>
                    </form>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
