'use client'

// THE TODAY LIST (FOR-455). One checklist on home for everything the day asks:
// the three fixed morning blocks (FOR-463), each habit
// from the practice stack in its own slot, and the day's objectives under Anytime.
// The Midday session card opens the workout. Only habits count in that slot.
//
// Every row reads its one source and nothing is copied:
//   - the morning blocks are MorningProtocol's own rows, and their count comes
//     from it (onProgress), the only reader of the record
//   - a habit tick writes that day's practice_checkins row through
//     /api/practice/action (action 'checkin'), and its done state is read back
//     from practice_checkins
//   - objectives are DailyObjectivesCard, still their only writer
// Morning habits are their own rows in Morning, after the blocks, never folded
// inside them (Whetstone's third criterion).

import { forwardRef, useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Sunrise, Sun, Laptop, Sunset, Moon, ListTodo } from 'lucide-react'
import { createClient } from '../utils/supabase/client'
import AudibleAction from './AudibleAction'
import { isAudible, type Completion, type Session } from '../lib/programs/completion'
import MorningProtocol from './MorningProtocol'
import { FIXED_MORNING } from '../lib/morning'
import DailyObjectivesCard from './DailyObjectivesCard'
import AddHabit from './AddHabit'
import RecoveryProtocol from './RecoveryProtocol'
import TonightDinner, { useTonight } from './fuel/TonightDinner'
import { patchCheckin } from '../lib/checkins'
import { restDays, type RestRow } from '../lib/rest'
import { localDay as dayKey } from '../utils/day'
import { useSubscription } from '../contexts/SubscriptionContext'
import { SLOTS, SLOT_LABEL as SLOT_NAMES, type Slot } from '../lib/practice/types'
import { todayGroups, localMidnightIso, localDay, ringArcs, nowSlot, weekStrip, weekStartIso, trialDay, findTrainingHabit, type TodayHabit, type RingArc } from '../lib/today'
import { PRACTICE_DEFAULTS } from '../lib/practice/config'

interface Props {
  /** The session line ("Dad Strong: session 2 of 3 this week"), or null with no program. */
  trainingLine: string | null
  /** Where the program's cycle is: week x of y, or null with no program. */
  trainingWeek?: { week: number; of: number } | null
  onStartSession: () => void
  session: Session | null
  onTrainingSaved: () => Promise<void>
  /** Open the protocol row (the first-week checklist's "Open Protocol"). */
  forceProtocol: boolean
  /** Bumped on every "Open Protocol" press, so a second press reopens a row he closed. */
  openProtocolNonce: number
  /** A write of the protocol landed in the row (MorningProtocol's one signal). */
  onSaved: () => void
  /** Something the month tracker shows was saved. */
  onDayChanged: () => void
  /** Bumped when a habit was added outside this card, so the list reads again. */
  listNonce?: number
}

const SLOT_LABEL: Record<Slot | 'anytime', string> = {
  ...SLOT_NAMES, anytime: 'anytime',
}

/** The tick: a 24px ring, filled ink-on-brand when done, with a dash on a rest day. The row around it is the 48px target. */
function Tick({ on, rest = false }: { on: boolean; rest?: boolean }) {
  return on
    ? <span aria-hidden className="h-6 w-6 shrink-0 rounded-full bg-brand text-brand-ink flex items-center justify-center"><Check size={14} strokeWidth={3} /></span>
    : <span aria-hidden className="h-6 w-6 shrink-0 rounded-full border-[1.5px] border-muted-foreground flex items-center justify-center">{rest && <span className="h-[2px] w-2.5 rounded-full bg-muted-foreground" />}</span>
}

const GLYPH: Record<Slot | 'anytime', typeof Sunrise> = {
  morning: Sunrise, training: Sun, work: Laptop, evening: Sunset, night: Moon, anytime: ListTodo,
}

/** The day ring: one arc per group, volt where done. Drawn from ringArcs, nothing else. */
function DayRing({ arcs, pct }: { arcs: RingArc[]; pct: number }) {
  const c = 60, r = 48
  const pt = (deg: number) => {
    const a = (deg - 90) * Math.PI / 180
    return `${(c + r * Math.cos(a)).toFixed(2)} ${(c + r * Math.sin(a)).toFixed(2)}`
  }
  const path = (a0: number, a1: number) => `M${pt(a0)} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${pt(a1)}`
  return (
    <svg width="120" height="120" viewBox="0 0 120 120" className="shrink-0" role="img" aria-label={`${pct}% of today done`} data-check="day-ring">
      {arcs.length === 0 && <circle cx={c} cy={c} r={r} fill="none" strokeWidth={12} className="stroke-muted" />}
      {arcs.map(a => a.end - a.start >= 360 ? (
        // One group alone: an SVG arc cannot close on itself, so draw a circle
        // turned to start at 12 o'clock (Codex r1 P2).
        <g key={a.key} transform={`rotate(-90 ${c} ${c})`}>
          <circle cx={c} cy={c} r={r} fill="none" strokeWidth={12} className="stroke-muted" />
          {a.fill > 0 && (
            <circle cx={c} cy={c} r={r} fill="none" strokeWidth={12} strokeLinecap="round" pathLength={1}
              strokeDasharray={`${a.fill} 1`}
              className="stroke-brand transition-[stroke-dasharray] duration-200 ease-out motion-reduce:transition-none" />
          )}
        </g>
      ) : (
        <g key={a.key}>
          <path d={path(a.start, a.end)} fill="none" strokeWidth={12} strokeLinecap="round" className="stroke-muted" />
          {a.fill > 0 && (
            <path d={path(a.start, a.end)} fill="none" strokeWidth={12} strokeLinecap="round" pathLength={1}
              strokeDasharray={`${a.fill} 1`}
              className="stroke-brand transition-[stroke-dasharray] duration-200 ease-out motion-reduce:transition-none" />
          )}
        </g>
      ))}
      <text x={c} y={c - 4} textAnchor="middle" className="fill-muted-foreground font-mono text-[10px] tracking-[0.14em]">DAY</text>
      <text x={c} y={c + 15} textAnchor="middle" className="fill-foreground font-mono text-[18px] font-semibold">{pct}%</text>
    </svg>
  )
}

/** Seven dots, oldest first: volt where that day's check-in landed, a dash on a rest day, today outlined until done. */
function WeekDots({ days, rest = [] }: { days: boolean[]; rest?: boolean[] }) {
  const rests = rest.filter(Boolean).length
  return (
    <span className="flex gap-1 shrink-0" aria-label={`${days.filter(Boolean).length} of the last 7 days${rests ? `, ${rests} rest` : ''}`} data-check="week-dots">
      {days.map((on, i) => rest[i] ? (
        <span key={i} aria-hidden data-rest className="h-[7px] w-[7px] flex items-center"><span className="h-[2px] w-full rounded-full bg-muted-foreground" /></span>
      ) : (
        <span key={i} aria-hidden className={`h-[7px] w-[7px] rounded-full ${on ? 'bg-brand border border-brand-text' : i === 6 ? 'border-2 border-muted-foreground' : 'border border-muted-foreground'}`} />
      ))}
    </span>
  )
}

const TodayCard = forwardRef<HTMLDivElement, Props>(function TodayCard(
  { trainingLine, trainingWeek = null, onStartSession, session, onTrainingSaved, forceProtocol, openProtocolNonce, onSaved, onDayChanged, listNonce = 0 }, protocolRef,
) {
  const { isPro } = useSubscription()
  const [habits, setHabits] = useState<TodayHabit[]>([])
  const [doneIds, setDoneIds] = useState<Set<string>>(new Set())
  const [habitsFailed, setHabitsFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [tickError, setTickError] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [todos, setTodos] = useState<{ done: number; total: number } | null>(null)
  /** Past check-ins per habit for the week strip (today's dot comes from doneIds). */
  const [week, setWeek] = useState<Map<string, string[]>>(new Map())
  const [completions, setCompletions] = useState<Completion[] | null>(null)
  /** The last 7 days' rows, for the rest marks, and the days of that week with a session. */
  const [restRows, setRestRows] = useState<RestRow[]>([])
  const [sessionDays, setSessionDays] = useState<string[]>([])
  const trainedToday = !!completions?.length
  const audible = completions?.find(isAudible)
  /** Groups he opened after they folded as done. */
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set())
  /** Habit rows whose full practice is open. */
  const [openHabits, setOpenHabits] = useState<Set<string>>(new Set())
  /** Recovery, under the training box. Opens itself when he checks it. */
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  /** The session card, opened again after training was checked. */
  const [sessionOpen, setSessionOpen] = useState(false)
  // The clock the NOW tag, trial days and week strip read. Ticks each minute
  // and on return to the tab, so a list left open moves with the day (Codex r1 P2).
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000)
    const onShow = () => { if (document.visibilityState === 'visible') setNow(new Date()) }
    document.addEventListener('visibilitychange', onShow)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow) }
  }, [])

  useEffect(() => { if (forceProtocol) setUnfolded(u => new Set(u).add('morning')) }, [forceProtocol, openProtocolNonce])
  // The day these ticks belong to. A tab left open past midnight must not
  // show (or untick) yesterday's ticks as today's (Codex r1 P2).
  const [loadedFor, setLoadedFor] = useState<string | null>(null)

  const load = useCallback(async () => {
    setHabitsFailed(false)
    try {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      const day = localMidnightIso(new Date())
      const [st, ck, wk, tr, rd] = await Promise.all([
        supabase.from('practice_stack').select('practice_id, slot, added_at, practice_practices(title, what, how_long, status)').is('removed_at', null).order('position'),
        supabase.from('practice_checkins').select('ref_id').eq('kind', 'habit_done').gte('created_at', day),
        supabase.from('practice_checkins').select('ref_id, created_at').eq('kind', 'habit_done').gte('created_at', weekStartIso(new Date())).lt('created_at', day),
        supabase.from('ares_session_logs').select('id, notes, log_type, created_at').eq('user_id', user.id).eq('log_type', 'session_complete').gte('created_at', weekStartIso(new Date())).order('created_at', { ascending: false }),
        supabase.from('daily_checkins').select('date, mind_state').eq('user_id', user.id).gte('date', dayKey(new Date(weekStartIso(new Date())))),
      ])
      setCompletions(tr.error ? null : ((tr.data ?? []) as Completion[]).filter(r => Date.parse(r.created_at) >= Date.parse(day)))
      if (tr.error || rd.error) setHabitsFailed(true)
      if (!tr.error) setSessionDays(((tr.data ?? []) as Completion[]).map(r => dayKey(new Date(r.created_at))))
      if (!rd.error) setRestRows((rd.data ?? []) as RestRow[])
      if (st.error || ck.error) { setHabitsFailed(true); return }
      setHabits(((st.data ?? []) as unknown as { practice_id: string; slot: Slot; added_at: string | null; practice_practices: { title: string; what: string | null; how_long: string | null; status: string | null } | null }[])
        // A kept habit is past its trial, whatever day it is (Codex r1 P2).
        .map(r => ({ practiceId: r.practice_id, slot: r.slot, title: r.practice_practices?.title ?? 'habit', what: r.practice_practices?.what ?? null, howLong: r.practice_practices?.how_long ?? null, addedAt: r.practice_practices?.status === 'kept' ? null : r.added_at })))
      // The strip is decoration: a failed read shows empty dots, never an error.
      const byHabit = new Map<string, string[]>()
      for (const r of ((wk.error ? [] : wk.data) ?? []) as { ref_id: string | null; created_at: string }[]) {
        if (r.ref_id) byHabit.set(r.ref_id, [...(byHabit.get(r.ref_id) ?? []), r.created_at])
      }
      setWeek(byHabit)
      setDoneIds(new Set(((ck.data ?? []) as { ref_id: string | null }[]).map(r => r.ref_id).filter((x): x is string => !!x)))
      setLoadedFor(day)
    } catch { setHabitsFailed(true) }
  }, [])
  useEffect(() => { void load() }, [load, listNonce])
  // Coming back to the tab on a new day re-reads the list.
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible' && loadedFor && loadedFor !== localMidnightIso(new Date())) void load() }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [load, loadedFor])
  // Refresh yesterday's ticks and session status at midnight on an open tab.
  useEffect(() => { if (loadedFor && loadedFor !== localMidnightIso(now)) void load() }, [now, loadedFor, load])

  // A new day has its own session: the page's next one was yesterday's, and an
  // audible aimed at it is refused as already done (FOR-496). Runs after this
  // card's own read has landed. The day counts as handled only once the program
  // read succeeds; until then it is tried again each minute, not each render.
  const sessionDay = useRef<string | null>(null)
  const triedAt = useRef<Date | null>(null)
  useEffect(() => {
    if (!loadedFor || sessionDay.current === loadedFor) return
    if (sessionDay.current === null) { sessionDay.current = loadedFor; return }
    if (triedAt.current === now) return
    triedAt.current = now
    void onTrainingSaved().then(() => { sessionDay.current = loadedFor }).catch(() => {})
  }, [loadedFor, onTrainingSaved, now])

  const refreshTraining = () => {
    setCompletions(null)
    setSessionOpen(false)
    onDayChanged()
    void onTrainingSaved().then(load).catch(() => setHabitsFailed(true))
  }

  const tick = async (h: TodayHabit) => {
    if (busy) return
    // The list is from yesterday: re-read it rather than tick a day that has passed.
    if (loadedFor !== localMidnightIso(new Date())) { setTickError('A new day started. Your list is fresh now.'); await load(); return }
    const done = !doneIds.has(h.practiceId)
    setBusy(h.practiceId)
    setTickError(null)
    // The screen moves only when the row does: no optimistic tick to take back.
    try {
      const r = await fetch('/api/practice/action', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'checkin', practiceId: h.practiceId, done, ...localDay(new Date()) }),
      })
      if (!r.ok) {
        const d = await r.json().catch(() => ({}))
        setTickError(String(d.message ?? d.error ?? 'That tick did not save. Tap it again.'))
        if (r.status === 404) await load()
        return
      }
      setDoneIds(prev => { const n = new Set(prev); if (done) n.add(h.practiceId); else n.delete(h.practiceId); return n })
      onDayChanged()
      if (h.practiceId === findTrainingHabit(habits)?.practiceId) {
        setRecoveryOpen(done)
        setSessionOpen(false)
        // The last tick of the group folds it, and recovery would go with it.
        if (done) setUnfolded(u => new Set(u).add(h.slot))
      }
    } catch {
      setTickError('No connection. That tick did not save.')
    } finally { setBusy(null) }
  }

  // Marks today as a rest day, or takes the mark back.
  const toggleRest = async (h: TodayHabit, rest: boolean) => {
    if (busy) return
    if (loadedFor !== localMidnightIso(new Date())) { setTickError('A new day started. Your list is fresh now.'); await load(); return }
    const date = dayKey(new Date())
    setBusy(h.practiceId)
    setTickError(null)
    const landed = await patchCheckin('mind_state', date, [{ path: ['restDay'], value: rest }]) === 'landed'
    setBusy(null)
    if (!landed) { setTickError('That did not save. Tap it again.'); return }
    setRestRows(rs => [...rs.filter(r => r.date !== date), { date, mind_state: { ...rs.find(r => r.date === date)?.mind_state, restDay: rest } }])
    // With the rest of the group done this folds it, and the way back would go with it.
    if (rest) setUnfolded(u => new Set(u).add(h.slot))
    onDayChanged()
  }

  const tonight = useTonight(isPro, localMidnightIso(now))
  const groups = todayGroups(habits, { training: trainingLine !== null, evening: tonight !== null })
  const current = nowSlot(now.getHours())
  const TRIAL = PRACTICE_DEFAULTS.trialDays

  const trainingHabit = findTrainingHabit(habits)
  const today = dayKey(now)
  // Checking the box or finishing a session wins over the rest mark.
  const resting = restDays(restRows, [
    ...sessionDays,
    ...(trainingHabit ? (week.get(trainingHabit.practiceId) ?? []).map(c => dayKey(new Date(c))) : []),
    ...(trainingHabit && doneIds.has(trainingHabit.practiceId) ? [today] : []),
  ])
  const restToday = !!trainingHabit && resting.has(today)

  // What each group holds and how much of it is done: the ring, the numeral
  // and the folds all read this one tally.
  const tally: Record<string, { total: number; done: number }> = {}
  for (const slot of SLOTS) {
    const g = groups[slot]
    if (!g.show) continue
    let total = g.habits.length, done = g.habits.filter(h => doneIds.has(h.practiceId)).length
    // Training is not asked of a rest day.
    if (restToday && slot === trainingHabit?.slot) total--
    // The blocks count while their record is read, so the group cannot fold
    // as done before it has been read.
    if (slot === 'morning') { total += progress?.total ?? FIXED_MORNING.steps.length; done += progress?.done ?? 0 }
    tally[slot] = { total, done }
  }
  tally.anytime = { total: todos?.total ?? 0, done: todos?.done ?? 0 }
  const keys = [...SLOTS.filter(s => tally[s]), 'anytime'] as (Slot | 'anytime')[]
  const arcs = ringArcs(keys.map(k => ({ key: k, ...tally[k] })))
  const allTotal = keys.reduce((a, k) => a + tally[k].total, 0)
  const allDone = keys.reduce((a, k) => a + tally[k].done, 0)
  const pct = allTotal ? Math.round((allDone / allTotal) * 100) : 0
  const left = allTotal - allDone
  const isFolded = (k: string) => tally[k].total > 0 && tally[k].done === tally[k].total && !unfolded.has(k)
  const toggleFold = (k: string) => setUnfolded(u => { const n = new Set(u); if (n.has(k)) n.delete(k); else n.add(k); return n })

  // One home for recovery: under the training box when he has one, else under
  // the session card once the workout is done.
  // Training done, by the box, a finish or an audible, folds the session card to one line, and a folded Midday puts
  // it away. Not done, it always shows: other habits done must not hide his workout.
  const sessionDone = trainedToday || (!!trainingHabit && doneIds.has(trainingHabit.practiceId))
  const recovery = () => (
    <div className={trainingHabit ? 'border-t border-border' : ''} data-check="recovery">
      <button type="button" aria-expanded={recoveryOpen} onClick={() => setRecoveryOpen(o => !o)}
        className="w-full min-h-11 px-3 flex items-center justify-between text-left text-sm text-foreground">
        recovery{recoveryOpen ? <ChevronUp size={16} aria-hidden className="text-muted-foreground" /> : <ChevronDown size={16} aria-hidden className="text-muted-foreground" />}
      </button>
      {recoveryOpen && <div className="px-3 pb-3"><RecoveryProtocol bare onSaved={onDayChanged} /></div>}
    </div>
  )

  const habitRow = (h: TodayHabit) => {
    const on = doneIds.has(h.practiceId)
    const days = weekStrip(week.get(h.practiceId) ?? [], now)
    days[6] = on
    const isBox = h.practiceId === trainingHabit?.practiceId
    const rest = isBox && restToday
    const restWeek = isBox ? days.map((_, i) => resting.has(dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6 + i)))) : undefined
    const trial = h.addedAt ? trialDay(h.addedAt, now, TRIAL) : null
    // A typed habit's practice is its title: say it once.
    const what = h.what === h.title ? null : h.what
    // Title plus one short line; the full practice opens under the row (Andrew 12-15).
    const short = rest ? 'rest day' : trial !== null ? `trying · day ${trial} of ${TRIAL}` : (h.howLong || what || '')
    const full = [what, h.howLong].filter(Boolean).join(' · ')
    const open = openHabits.has(h.practiceId)
    return (
      <li key={h.practiceId} className="my-1 rounded-2xl bg-surface-2">
        <div className="flex items-center">
          <button type="button" onClick={() => tick(h)} disabled={busy !== null} aria-pressed={on}
            className="flex-1 min-w-0 min-h-12 pl-3 pr-2 py-2 flex items-center gap-3 text-left disabled:saturate-[.15]">
            <Tick on={on} rest={rest} />
            <span className="flex-1 min-w-0">
              <span className={`block text-sm leading-snug line-clamp-2 ${on ? 'line-through text-muted-foreground' : rest ? 'text-muted-foreground' : 'text-foreground'}`}>{h.title}</span>
              {short && <span className={`block text-[12px] text-muted-foreground truncate ${trial !== null && !rest ? 'font-mono' : ''}`}>{short}</span>}
              {/* Under the text, so a 320px screen keeps the title readable (Codex). */}
              <span className="block mt-1.5"><WeekDots days={days} rest={restWeek} /></span>
            </span>
          </button>
          {isBox && !on && !trainedToday && (
            <button type="button" disabled={busy !== null} onClick={() => void toggleRest(h, !rest)} data-check="rest-day"
              className={`min-h-11 px-3 shrink-0 rounded-full border text-[12px] disabled:saturate-[.15] ${rest ? 'bg-muted border-muted-foreground text-foreground font-medium' : 'border-border bg-card text-foreground'}`}>
              {rest ? 'undo rest' : 'rest day'}
            </button>
          )}
          {full ? (
            <button type="button" aria-expanded={open} aria-label={open ? 'Hide details' : 'Show details'} data-check="habit-more"
              onClick={() => setOpenHabits(o => { const n = new Set(o); if (n.has(h.practiceId)) n.delete(h.practiceId); else n.add(h.practiceId); return n })}
              className="h-12 w-11 shrink-0 flex items-center justify-center text-muted-foreground">
              {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>
          ) : <span className="w-3 shrink-0" />}
        </div>
        {open && full && <p className="pl-12 pr-4 pb-3 text-[12px] leading-relaxed text-muted-foreground">{full}</p>}
        {on && isBox && recovery()}
      </li>
    )
  }


  /** A node on the spine: volt when the group is done, outlined when it is now. */
  const node = (k: Slot | 'anytime') => {
    const Icon = GLYPH[k]
    const done = tally[k].total > 0 && tally[k].done === tally[k].total
    const isNow = k === current
    return (
      <span aria-hidden className={`absolute -left-11 top-0 h-9 w-9 rounded-full flex items-center justify-center border-2 ${
        done ? 'bg-brand border-brand text-brand-ink' : isNow ? 'bg-surface-2 border-brand text-foreground' : 'bg-surface-2 border-muted text-muted-foreground'}`}>
        <Icon size={16} strokeWidth={2.2} />
      </span>
    )
  }

  const header = (k: Slot | 'anytime', label: string) => {
    const folded = isFolded(k)
    const done = tally[k].total > 0 && tally[k].done === tally[k].total
    return (
      <button type="button" onClick={() => done && toggleFold(k)} aria-expanded={done ? !folded : undefined} disabled={!done}
        className="w-full min-h-9 flex items-center justify-between text-left disabled:cursor-default" data-check="group-head">
        <span className="eyebrow-mono-sm eyebrow-mono flex items-center gap-2">
          {label}{done && ' ✓'}
          {k === current && <span className="rounded px-1.5 py-0.5 bg-brand text-brand-ink text-[9px] font-semibold tracking-[0.14em]">NOW</span>}
        </span>
        {tally[k].total > 0 && <span className="font-mono text-[12px] text-foreground">{tally[k].done}/{tally[k].total}</span>}
      </button>
    )
  }

  return (
    // Follows the app's theme: chalk tile by day, graphite by night (Andrew 12-15).
    <section className="tile-lg rounded-3xl p-5" aria-label="today" data-check="today-card">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="eyebrow-mono">today · {now.toLocaleDateString('en-US', { weekday: 'short' }).toLowerCase()}</p>
          <p className="stat-num text-[64px] mt-2" data-check="today-count">
            {allDone}<span className="text-muted-foreground text-[0.55em]">/{allTotal}</span>
          </p>
          <p className="text-[13px] text-muted-foreground mt-2">
            {allTotal === 0 ? (todos === null ? 'reading your day' : 'nothing on today yet') : left === 0 ? (todos === null ? 'done · reading your to-dos' : 'all done today') : <>done · <span className="text-foreground font-medium">{left} to go</span></>}
          </p>
        </div>
        <DayRing arcs={arcs} pct={pct} />
      </div>
      <div className="relative mt-5 pl-11">
        <span aria-hidden className="absolute left-[17px] top-3 bottom-4 w-0.5 bg-muted" />
        {SLOTS.map(slot => {
          const g = groups[slot]
          if (!g.show) return null
          return (
            <div key={slot} ref={slot === 'morning' ? protocolRef : undefined} className="relative pb-3 scroll-mt-24" data-slot={slot}>
              {node(slot)}
              {header(slot, SLOT_LABEL[slot])}
              {slot === 'training' && trainingLine !== null && !(sessionDone && isFolded(slot)) && (
                <div className="my-1 rounded-2xl bg-surface-2" data-check="session-card">
                  {sessionDone && (
                    <button type="button" aria-expanded={sessionOpen} onClick={() => setSessionOpen(o => !o)} data-check="session-fold"
                      className="w-full min-h-12 px-3 flex items-center justify-between text-left text-sm text-foreground">
                      <span>Training session <span className="text-[12px] text-muted-foreground">{audible ? 'audible · done ✓' : 'done ✓'}</span></span>
                      {sessionOpen ? <ChevronUp size={16} aria-hidden className="text-muted-foreground" /> : <ChevronDown size={16} aria-hidden className="text-muted-foreground" />}
                    </button>
                  )}
                  {(!sessionDone || sessionOpen) && <div className={`px-3 pb-3 flex flex-wrap items-center gap-3 ${sessionDone ? '' : 'pt-3'}`}>
                  <span className="flex-1 basis-40 min-w-0">
                    {!sessionDone && <span className="block text-[15px] font-medium leading-snug text-foreground">Training session</span>}
                    <span className="block text-[12px] text-muted-foreground">{trainingLine}</span>
                    {trainingWeek && (
                      <span className="block mt-2">
                        <span className="eyebrow-mono-sm eyebrow-mono">week {trainingWeek.week} of {trainingWeek.of}</span>
                        <span aria-hidden className="block mt-1 h-1 rounded-full bg-muted overflow-hidden">
                          <span className="block h-full bg-brand" style={{ width: `${Math.round((trainingWeek.week / trainingWeek.of) * 100)}%` }} />
                        </span>
                      </span>
                    )}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" disabled={completions === null && !habitsFailed} onClick={onStartSession} data-check="session-row"
                      className="pill-volt min-h-12 px-5 text-sm font-semibold shrink-0">open workout</button>
                    {audible ? <AudibleAction undo={audible} onSaved={refreshTraining} />
                      : session && completions && !trainedToday && <AudibleAction session={session} onSaved={refreshTraining} />}
                  </div>
                  </div>}
                </div>
              )}
              {slot === 'training' && trainingLine !== null && !trainingHabit && trainedToday && (
                <div className="my-1 rounded-2xl bg-surface-2">{recovery()}</div>
              )}
              {slot === 'evening' && tonight && <TonightDinner dinner={tonight} />}
              <ul hidden={isFolded(slot)}>
                {/* The three fixed blocks, each its own row; the habits follow. */}
                {slot === 'morning' && <MorningProtocol onSaved={onSaved} onProgress={setProgress} />}
                {g.habits.map(habitRow)}
              </ul>
            </div>
          )
        })}
        <div className="relative" data-slot="anytime">
          {node('anytime')}
          {header('anytime', `${SLOT_LABEL.anytime} · to-dos`)}
          <div hidden={isFolded('anytime')}>
            <DailyObjectivesCard bare onProgress={setTodos} />
          </div>
          {/* Outside the fold: he can add a habit after the to-dos are done. Pro, as habits are (FOR-422). */}
          {isPro && <AddHabit stack={habits} onAdded={async () => { await load(); onDayChanged() }} />}
        </div>
      </div>
      {habitsFailed && (
        <div className="status-msg danger text-[12px] mt-2 flex items-center justify-between gap-3">
          <span>Could not load your day.</span>
          <button type="button" className="btn-ghost text-xs shrink-0" onClick={() => void load()}>Retry</button>
        </div>
      )}
      {tickError && <p className="text-xs mt-2 text-status-danger-ink" role="status">{tickError}</p>}
    </section>
  )
})

export default TodayCard
