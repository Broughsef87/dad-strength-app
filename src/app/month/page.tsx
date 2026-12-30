'use client'

// THE MONTH (FOR-529). Andrew, 2026-12-27, with a photo of a bullet journal:
// habits down the side, days across the top, an X where it was done.
//
// It is a look back, not a second place to tick. Every mark is read from the
// record Today writes: practice_checkins, daily_checkins and the finished
// sessions in ares_session_logs. The one change it makes to that record is a
// habit or morning block forgotten yesterday, through the writers Today uses.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Check, ChevronLeft, ChevronRight, Plus, X } from 'lucide-react'
import BottomNav from '../../components/BottomNav'
import { MonthCardView, running } from '../../components/MonthCard'
import { useSubscription } from '../../contexts/SubscriptionContext'
import { createClient } from '../../utils/supabase/client'
import { patchCheckin, setMorning } from '../../lib/checkins'
import { localDay, localMidnightIso } from '../../lib/today'
import { readMonth, saveMonthOrder, type MonthData } from '../../lib/monthData'
import {
  addMonths, GOALS_CAP, GOAL_MAX, inOrder, mergeOrder, monthDays, monthOf, monthRows, readGoals, sameMonth, yesterdayBlocks, yesterdayHabits, yesterdayRest,
  type Goal, type Month,
} from '../../lib/month'

const yesterdayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1)

export default function MonthPage() {
  const router = useRouter()
  const { isPro } = useSubscription()
  const [now, setNow] = useState(() => new Date())
  const [month, setMonth] = useState<Month>(() => monthOf(new Date()))
  const [data, setData] = useState<MonthData | null>(null)
  const [failed, setFailed] = useState(false)
  const [goals, setGoals] = useState<Goal[]>([])
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ at: 'goals' | 'yesterday'; text: string } | null>(null)
  // Only the newest read may paint: flicking through months must not land an older one.
  const seq = useRef(0)
  // The month on screen. A save that lands after he has moved on must not
  // paint its own month under the new heading (Codex, PR #150).
  const shown = useRef(month)

  const load = useCallback(async (mo: Month) => {
    if (!sameMonth(mo, shown.current)) return
    const mine = ++seq.current
    setFailed(false)
    try {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { router.push('/'); return }
      const read = await readMonth(supabase, user.id, mo)
      if (mine !== seq.current) return
      // A failed read is not a month of blanks.
      if (!read) { setFailed(true); return }
      setData(read)
      setGoals(readGoals(read.days, mo))
      setNow(new Date())
    } catch { if (mine === seq.current) setFailed(true) }
  }, [router])

  useEffect(() => { void load(month) }, [load, month])
  // Back from Today with new ticks, or on a new day: read it again.
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible') void load(month) }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [load, month])

  const go = (n: number) => { setError(null); setDraft(null); setData(null); shown.current = addMonths(shown.current, n); setMonth(shown.current) }

  const current = sameMonth(month, monthOf(now))
  const name = new Date(month.y, month.m - 1, 1).toLocaleDateString('en-US', { month: 'long' }).toLowerCase()
  const rows = data ? inOrder(monthRows({ ...data, now }), data.order) : []
  const y = yesterdayOf(now)
  // On the 1st, yesterday is on last month's page.
  const showY = data !== null && sameMonth(month, monthOf(y))
  const yMorning = data && showY ? yesterdayBlocks(data.days, now) : null
  const yRest = data && showY ? yesterdayRest(data, now) : null
  const yRows = data && showY && yMorning ? [
    ...yMorning.blocks.map((b, i) => ({ key: `block:${i}`, title: b.title, done: b.done, save: () => saveBlock(i, !b.done) })),
    ...(yRest ? [{ key: 'rest', title: 'rest day, no training', done: yRest.rest, save: () => saveRest(yRest.day, !yRest.rest) }] : []),
    ...yesterdayHabits(data.stack, data.ticks, now).map(h => ({ key: h.practiceId, title: h.title, done: h.done, save: () => saveHabit(h.practiceId, !h.done) })),
  ] : []

  const saveGoal = async (id: string, value: { text: string; at: string } | null) => {
    setBusy(id)
    setError(null)
    const landed = await patchCheckin('mind_state', monthDays(month)[0], [{ path: ['monthGoals', id], value }]) === 'landed'
    setBusy(null)
    if (!sameMonth(month, shown.current)) return landed
    if (!landed) { setError({ at: 'goals', text: 'That goal did not save. Try again.' }); return false }
    setGoals(g => (value ? [...g, { id, text: value.text }] : g.filter(x => x.id !== id)))
    // Read again, so a read that started before this write cannot paint over it.
    void load(month)
    return true
  }
  const saveOrder = async (keys: string[]) => {
    if (!data) return false
    const order = mergeOrder(data.order, keys)
    if (!await saveMonthOrder(createClient(), order)) return false
    // The order is the same on every month's page, so it is right whichever is open.
    setData(d => d && { ...d, order })
    // He may have moved on while it saved: the page showing now is the one to read again.
    void load(shown.current)
    return true
  }
  const addGoal = async () => {
    const text = (draft ?? '').trim().slice(0, GOAL_MAX)
    if (!text || busy) return
    if (await saveGoal(crypto.randomUUID(), { text, at: new Date().toISOString() })) setDraft(null)
  }

  // Each returns what to say when it did not land, or null when it did.
  const saveBlock = async (index: number, done: boolean): Promise<string | null> =>
    yMorning && await setMorning(yMorning.day, yMorning.plan, { [index]: done }) ? null : 'That block did not save. Tap it again.'
  const saveRest = async (day: string, rest: boolean): Promise<string | null> =>
    await patchCheckin('mind_state', day, [{ path: ['restDay'], value: rest }]) === 'landed' ? null : 'That did not save. Tap it again.'
  const saveHabit = async (practiceId: string, done: boolean): Promise<string | null> => {
    try {
      const r = await fetch('/api/practice/action', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'checkin', practiceId, done, ...localDay(y) }),
      })
      if (r.ok) return null
      const d = await r.json().catch(() => ({}))
      return String(d.message ?? d.error ?? 'That tick did not save. Tap it again.')
    } catch { return 'No connection. That tick did not save.' }
  }
  const tickYesterday = async (key: string, save: () => Promise<string | null>) => {
    if (busy) return
    // The page was opened before midnight: its "yesterday" is not yesterday any more.
    if (localMidnightIso(new Date()) !== localMidnightIso(now)) {
      setError({ at: 'yesterday', text: 'A new day started. Check the list again.' })
      await load(month)
      return
    }
    setBusy(key)
    setError(null)
    const problem = await save()
    if (problem && sameMonth(month, shown.current)) setError({ at: 'yesterday', text: problem })
    else if (!problem) await load(month)
    setBusy(null)
  }

  const arrow = 'h-12 w-12 flex items-center justify-center text-foreground disabled:text-muted-foreground disabled:saturate-[.15]'
  return (
    <div className="min-h-screen bg-background pb-nav">
      <div className="max-w-md sm:max-w-3xl mx-auto px-4 pt-6 space-y-4">
        <header className="flex items-end justify-between gap-3">
          <div>
            <Link href="/dashboard" className="eyebrow-mono inline-flex items-center min-h-12 pr-4">‹ today</Link>
            <h1 className="text-2xl lowercase">{name} <span className="text-muted-foreground">{month.y}</span></h1>
          </div>
          <div className="flex">
            <button type="button" className={arrow} onClick={() => go(-1)} aria-label="previous month"><ChevronLeft size={20} /></button>
            <button type="button" className={arrow} onClick={() => go(1)} disabled={current} aria-label="next month"><ChevronRight size={20} /></button>
          </div>
        </header>

        {failed && (
          <div className="status-msg danger text-[12px] flex items-center justify-between gap-3">
            <span>Could not load this month.</span>
            <button type="button" className="btn-ghost text-xs shrink-0 min-h-12" onClick={() => void load(month)}>Retry</button>
          </div>
        )}
        {!data && !failed && <div className="tile h-64" aria-busy="true" />}

        {data && (
          <>
            {(current || goals.length > 0) && (
              <section className="tile p-5" aria-label="goals this month">
                <p className="eyebrow-mono">goals this month</p>
                <ul className="mt-2">
                  {goals.map(g => (
                    <li key={g.id} className="flex items-center gap-3 min-h-11">
                      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full border-[1.5px] border-foreground" />
                      <span className="flex-1 min-w-0 text-sm break-words">{g.text}</span>
                      {current && (
                        <button type="button" onClick={() => void saveGoal(g.id, null)} disabled={busy !== null} aria-label={`remove ${g.text}`}
                          className="h-11 w-11 shrink-0 flex items-center justify-center text-muted-foreground"><X size={14} /></button>
                      )}
                    </li>
                  ))}
                </ul>
                {current && goals.length < GOALS_CAP && (draft === null ? (
                  <button type="button" onClick={() => { setError(null); setDraft('') }} className="min-h-12 inline-flex items-center gap-2 text-sm text-muted-foreground"><Plus size={14} /> add a goal</button>
                ) : (
                  <form className="mt-1 flex gap-2" onSubmit={e => { e.preventDefault(); void addGoal() }}>
                    <label htmlFor="month-goal" className="sr-only">goal for {name}</label>
                    <input id="month-goal" autoFocus value={draft} onChange={e => setDraft(e.target.value)} maxLength={GOAL_MAX}
                      className="row-recessed flex-1 min-w-0 min-h-12 px-3 text-base focus:outline-none" />
                    <button type="submit" disabled={busy !== null || !draft.trim()} className="pill-quiet min-h-12 px-4 text-sm disabled:text-muted-foreground">save</button>
                  </form>
                ))}
                {error?.at === 'goals' && <p className="text-xs mt-2 text-status-danger-ink" role="status">{error.text}</p>}
              </section>
            )}

            <MonthCardView key={`${month.y}-${month.m}`} rows={rows} month={month} now={now} onOrder={saveOrder}
              add={current && isPro ? { stack: running(data), onAdded: () => load(month) } : undefined} />

            {yRows.length > 0 && (
              <section className="tile p-5" aria-label="yesterday">
                <p className="eyebrow-mono">forgot one yesterday · {y.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).toLowerCase()}</p>
                <ul className="mt-2">
                  {yRows.map(h => (
                    <li key={h.key}>
                      <button type="button" onClick={() => void tickYesterday(h.key, h.save)} disabled={busy !== null} aria-pressed={h.done}
                        className="w-full min-h-12 flex items-center gap-3 text-left disabled:saturate-[.15]">
                        {h.done
                          ? <span aria-hidden className="h-6 w-6 shrink-0 rounded-full bg-brand text-brand-ink flex items-center justify-center"><Check size={14} strokeWidth={3} /></span>
                          : <span aria-hidden className="h-6 w-6 shrink-0 rounded-full border-[1.5px] border-muted-foreground" />}
                        <span className={`flex-1 min-w-0 text-sm ${h.done ? 'text-muted-foreground' : ''}`}>{h.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {error?.at === 'yesterday' && <p className="text-xs mt-2 text-status-danger-ink" role="status">{error.text}</p>}
              </section>
            )}
          </>
        )}
      </div>
      <BottomNav />
    </div>
  )
}
