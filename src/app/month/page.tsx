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
import MonthGrid, { MarkCell } from '../../components/MonthGrid'
import { createClient } from '../../utils/supabase/client'
import { patchCheckin, setMorning } from '../../lib/checkins'
import { localMidnightIso } from '../../lib/today'
import { isAudible, type Completion } from '../../lib/programs/completion'
import type { Slot } from '../../lib/practice/types'
import {
  addMonths, GOALS_CAP, GOAL_MAX, monthBounds, monthDays, monthOf, monthRows, readGoals, sameMonth, yesterdayBlocks, yesterdayHabits,
  type DayRow, type Goal, type Month, type MonthInput, type StackSpan,
} from '../../lib/month'

type Loaded = Omit<MonthInput, 'now'>

const yesterdayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1)

export default function MonthPage() {
  const router = useRouter()
  const [now, setNow] = useState(() => new Date())
  const [month, setMonth] = useState<Month>(() => monthOf(new Date()))
  const [data, setData] = useState<Loaded | null>(null)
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
      const { from, to } = monthBounds(mo)
      const keys = monthDays(mo)
      const [st, ck, tr, dc, pg] = await Promise.all([
        supabase.from('practice_stack').select('practice_id, slot, added_at, removed_at, practice_practices(title)').eq('user_id', user.id).order('position'),
        supabase.from('practice_checkins').select('ref_id, created_at').eq('user_id', user.id).eq('kind', 'habit_done').gte('created_at', from).lt('created_at', to),
        supabase.from('ares_session_logs').select('id, notes, log_type, created_at').eq('user_id', user.id).eq('log_type', 'session_complete').gte('created_at', from).lt('created_at', to),
        supabase.from('daily_checkins').select('date, spirit_state, mind_state').eq('user_id', user.id).gte('date', keys[0]).lte('date', keys[keys.length - 1]),
        supabase.from('user_programs').select('id').eq('user_id', user.id).eq('status', 'active').limit(1),
      ])
      if (mine !== seq.current) return
      // A failed read is not a month of blanks.
      if (st.error || ck.error || tr.error || dc.error || pg.error) { setFailed(true); return }
      const days = (dc.data ?? []) as DayRow[]
      setData({
        month: mo,
        stack: ((st.data ?? []) as unknown as { practice_id: string; slot: Slot; added_at: string; removed_at: string | null; practice_practices: { title: string } | null }[])
          .map((r): StackSpan => ({ practiceId: r.practice_id, title: r.practice_practices?.title ?? 'habit', slot: r.slot, addedAt: r.added_at, removedAt: r.removed_at })),
        ticks: (ck.data ?? []) as Loaded['ticks'],
        sessions: ((tr.data ?? []) as Completion[]).map(r => ({ created_at: r.created_at, audible: isAudible(r) })),
        days,
        hasProgram: (pg.data ?? []).length > 0,
      })
      setGoals(readGoals(days, mo))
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
  const rows = data ? monthRows({ ...data, now }) : []
  const total = rows.reduce((a, r) => a + r.done, 0)
  const y = yesterdayOf(now)
  // On the 1st, yesterday is on last month's page.
  const showY = data !== null && sameMonth(month, monthOf(y))
  const yMorning = data && showY ? yesterdayBlocks(data.days, now) : null
  const yRows = data && showY && yMorning ? [
    ...yMorning.blocks.map((b, i) => ({ key: `block:${i}`, title: b.title, done: b.done, save: () => saveBlock(i, !b.done) })),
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
  const addGoal = async () => {
    const text = (draft ?? '').trim().slice(0, GOAL_MAX)
    if (!text || busy) return
    if (await saveGoal(crypto.randomUUID(), { text, at: new Date().toISOString() })) setDraft(null)
  }

  // Each returns what to say when it did not land, or null when it did.
  const saveBlock = async (index: number, done: boolean): Promise<string | null> =>
    yMorning && await setMorning(yMorning.day, yMorning.plan, { [index]: done }) ? null : 'That block did not save. Tap it again.'
  const saveHabit = async (practiceId: string, done: boolean): Promise<string | null> => {
    try {
      const r = await fetch('/api/practice/action', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'checkin', practiceId, done, since: localMidnightIso(y) }),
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

            <section className="tile p-4 sm:p-6" aria-label={`${name} grid`}>
              <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2 mb-4">
                <p><span className="stat-num text-[44px]">{total}</span> <span className="text-[12px] text-muted-foreground">done this month</span></p>
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  {([['done', 'done'], ['part', 'partly'], ['audible', 'audible']] as const)
                    .filter(([m]) => m === 'done' || rows.some(r => r.marks.includes(m)))
                    .map(([m, w]) => <span key={m} className="inline-flex items-center gap-1.5"><span className="w-3"><MarkCell mark={m} /></span>{w}</span>)}
                </p>
              </div>
              <MonthGrid rows={rows} dayCount={monthDays(month).length} today={current ? now.getDate() : null} />
              <p className="mt-5 text-[12px] text-muted-foreground">Fills in from the Today list. Nothing to tick here.</p>
            </section>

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
