'use client'

// THE TODAY LIST (FOR-455). One checklist on home for everything the day asks:
// the morning protocol as one row, the training session, each habit from the
// practice stack in its own slot, and the day's objectives under Anytime.
//
// Every row reads its one source and nothing is copied:
//   - the protocol row's progress comes from MorningProtocol itself (onProgress),
//     the only reader of the record; the routine opens inline under the row
//   - a habit tick writes that day's practice_checkins row through
//     /api/practice/action (action 'checkin'), and its done state is read back
//     from practice_checkins
//   - objectives are DailyObjectivesCard, still their only writer
// Morning habits are their own rows in Morning, never folded inside the
// protocol (Whetstone's third criterion).

import { forwardRef, useCallback, useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Sunrise, Dumbbell, Laptop, Sunset, Moon, ListTodo } from 'lucide-react'
import { createClient } from '../utils/supabase/client'
import MorningProtocol from './MorningProtocol'
import DailyObjectivesCard from './DailyObjectivesCard'
import { SLOTS, type Slot } from '../lib/practice/types'
import { todayGroups, localMidnightIso, ringArcs, nowSlot, weekStrip, weekStartIso, trialDay, type TodayHabit, type RingArc } from '../lib/today'
import { PRACTICE_DEFAULTS } from '../lib/practice/config'

interface Props {
  /** The session line ("Dad Strong: session 2 of 3 this week"), or null with no program. */
  trainingLine: string | null
  /** Where the program's cycle is: week x of y, or null with no program. */
  trainingWeek?: { week: number; of: number } | null
  onStartSession: () => void
  /** Open the protocol row (the first-week checklist's "Open Protocol"). */
  forceProtocol: boolean
  /** Bumped on every "Open Protocol" press, so a second press reopens a row he closed. */
  openProtocolNonce: number
  /** A write of the protocol landed in the row (MorningProtocol's one signal). */
  onSaved: () => void
}

const SLOT_LABEL: Record<Slot | 'anytime', string> = {
  morning: 'morning', training: 'training', work: 'work', evening: 'evening', night: 'night', anytime: 'anytime',
}

/** The tick: a 24px ring, filled ink-on-brand when done. The row around it is the 48px target. */
function Tick({ on }: { on: boolean }) {
  return on
    ? <span aria-hidden className="h-6 w-6 shrink-0 rounded-full bg-brand text-brand-ink flex items-center justify-center"><Check size={14} strokeWidth={3} /></span>
    : <span aria-hidden className="h-6 w-6 shrink-0 rounded-full border-[1.5px] border-muted-foreground" />
}

const GLYPH: Record<Slot | 'anytime', typeof Sunrise> = {
  morning: Sunrise, training: Dumbbell, work: Laptop, evening: Sunset, night: Moon, anytime: ListTodo,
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

/** Seven dots, oldest first: volt where that day's check-in landed, today outlined until done. */
function WeekDots({ days }: { days: boolean[] }) {
  return (
    <span className="flex gap-1 shrink-0" aria-label={`${days.filter(Boolean).length} of the last 7 days`} data-check="week-dots">
      {days.map((on, i) => (
        <span key={i} aria-hidden className={`h-[7px] w-[7px] rounded-full ${on ? 'bg-brand border border-brand-text' : i === 6 ? 'border-2 border-muted-foreground' : 'border border-muted-foreground'}`} />
      ))}
    </span>
  )
}

const TodayCard = forwardRef<HTMLDivElement, Props>(function TodayCard(
  { trainingLine, trainingWeek = null, onStartSession, forceProtocol, openProtocolNonce, onSaved }, protocolRef,
) {
  const [habits, setHabits] = useState<TodayHabit[]>([])
  const [doneIds, setDoneIds] = useState<Set<string>>(new Set())
  const [habitsFailed, setHabitsFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [tickError, setTickError] = useState<string | null>(null)
  const [protocolOpen, setProtocolOpen] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [todos, setTodos] = useState<{ done: number; total: number } | null>(null)
  /** Past check-ins per habit for the week strip (today's dot comes from doneIds). */
  const [week, setWeek] = useState<Map<string, string[]>>(new Map())
  const [trainedToday, setTrainedToday] = useState(false)
  /** Groups he opened after they folded as done. */
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set())
  /** Habit rows whose full practice is open. */
  const [openHabits, setOpenHabits] = useState<Set<string>>(new Set())
  // The clock the NOW tag, trial days and week strip read. Ticks each minute
  // and on return to the tab, so a list left open moves with the day (Codex r1 P2).
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000)
    const onShow = () => { if (document.visibilityState === 'visible') setNow(new Date()) }
    document.addEventListener('visibilitychange', onShow)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow) }
  }, [])

  useEffect(() => { if (forceProtocol) { setProtocolOpen(true); setUnfolded(u => new Set(u).add('morning')) } }, [forceProtocol, openProtocolNonce])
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
      const [st, ck, wk, tr] = await Promise.all([
        supabase.from('practice_stack').select('practice_id, slot, added_at, practice_practices(title, what, how_long, status)').is('removed_at', null).order('position'),
        supabase.from('practice_checkins').select('ref_id').eq('kind', 'habit_done').gte('created_at', day),
        supabase.from('practice_checkins').select('ref_id, created_at').eq('kind', 'habit_done').gte('created_at', weekStartIso(new Date())).lt('created_at', day),
        supabase.from('ares_session_logs').select('id').eq('user_id', user.id).eq('log_type', 'session_complete').gte('created_at', day).limit(1),
      ])
      if (st.error || ck.error) { setHabitsFailed(true); return }
      setHabits(((st.data ?? []) as unknown as { practice_id: string; slot: Slot; added_at: string | null; practice_practices: { title: string; what: string | null; how_long: string | null; status: string | null } | null }[])
        // A kept habit is past its trial, whatever day it is (Codex r1 P2).
        .map(r => ({ practiceId: r.practice_id, slot: r.slot, title: r.practice_practices?.title ?? 'habit', what: r.practice_practices?.what ?? null, howLong: r.practice_practices?.how_long ?? null, addedAt: r.practice_practices?.status === 'kept' ? null : r.added_at })))
      // The strip and the training mark are decoration: a failed read shows empty dots, never an error.
      const byHabit = new Map<string, string[]>()
      for (const r of ((wk.error ? [] : wk.data) ?? []) as { ref_id: string | null; created_at: string }[]) {
        if (r.ref_id) byHabit.set(r.ref_id, [...(byHabit.get(r.ref_id) ?? []), r.created_at])
      }
      setWeek(byHabit)
      setTrainedToday(!tr.error && (tr.data ?? []).length > 0)
      setDoneIds(new Set(((ck.data ?? []) as { ref_id: string | null }[]).map(r => r.ref_id).filter((x): x is string => !!x)))
      setLoadedFor(day)
    } catch { setHabitsFailed(true) }
  }, [])
  useEffect(() => { void load() }, [load])
  // Coming back to the tab on a new day re-reads the list.
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible' && loadedFor && loadedFor !== localMidnightIso(new Date())) void load() }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [load, loadedFor])
  // The clock crossed midnight on an open tab: re-read, so yesterday's ticks
  // and session never count toward today (Codex r2).
  useEffect(() => { if (loadedFor && loadedFor !== localMidnightIso(now)) void load() }, [now, loadedFor, load])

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
        body: JSON.stringify({ action: 'checkin', practiceId: h.practiceId, done, since: localMidnightIso(new Date()) }),
      })
      if (!r.ok) {
        const d = await r.json().catch(() => ({}))
        setTickError(String(d.message ?? d.error ?? 'That tick did not save. Tap it again.'))
        if (r.status === 404) await load()
        return
      }
      setDoneIds(prev => { const n = new Set(prev); if (done) n.add(h.practiceId); else n.delete(h.practiceId); return n })
    } catch {
      setTickError('No connection. That tick did not save.')
    } finally { setBusy(null) }
  }

  const groups = todayGroups(habits, { training: trainingLine !== null })
  const protocolDone = !!progress && progress.total > 0 && progress.done === progress.total
  const current = nowSlot(now.getHours())
  const TRIAL = PRACTICE_DEFAULTS.trialDays

  // What each group holds and how much of it is done: the ring, the numeral
  // and the folds all read this one tally.
  const tally: Record<string, { total: number; done: number }> = {}
  for (const slot of SLOTS) {
    const g = groups[slot]
    if (!g.show) continue
    let total = g.habits.length, done = g.habits.filter(h => doneIds.has(h.practiceId)).length
    if (slot === 'morning') { total += 1; if (protocolDone) done += 1 }
    if (slot === 'training' && trainingLine !== null) { total += 1; if (trainedToday) done += 1 }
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

  const habitRow = (h: TodayHabit) => {
    const on = doneIds.has(h.practiceId)
    const days = weekStrip(week.get(h.practiceId) ?? [], now)
    days[6] = on
    const trial = h.addedAt ? trialDay(h.addedAt, now, TRIAL) : null
    // Title plus one short line; the full practice opens under the row (Andrew 12-15).
    const short = trial !== null ? `trying · day ${trial} of ${TRIAL}` : (h.howLong || h.what || '')
    const full = [h.what, h.howLong].filter(Boolean).join(' · ')
    const open = openHabits.has(h.practiceId)
    return (
      <li key={h.practiceId} className="my-1 rounded-2xl bg-surface-2">
        <div className="flex items-center">
          <button type="button" onClick={() => tick(h)} disabled={busy !== null} aria-pressed={on}
            className="flex-1 min-w-0 min-h-12 pl-3 pr-2 py-2 flex items-center gap-3 text-left disabled:saturate-[.15]">
            <Tick on={on} />
            <span className="flex-1 min-w-0">
              <span className={`block text-sm leading-snug line-clamp-2 ${on ? 'line-through text-muted-foreground' : 'text-foreground'}`}>{h.title}</span>
              {short && <span className={`block text-[12px] text-muted-foreground truncate ${trial !== null ? 'font-mono' : ''}`}>{short}</span>}
              {/* Under the text, so a 320px screen keeps the title readable (Codex). */}
              <span className="block mt-1.5"><WeekDots days={days} /></span>
            </span>
          </button>
          {full ? (
            <button type="button" aria-expanded={open} aria-label={open ? 'Hide details' : 'Show details'} data-check="habit-more"
              onClick={() => setOpenHabits(o => { const n = new Set(o); if (n.has(h.practiceId)) n.delete(h.practiceId); else n.add(h.practiceId); return n })}
              className="h-12 w-11 shrink-0 flex items-center justify-center text-muted-foreground">
              {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>
          ) : <span className="w-3 shrink-0" />}
        </div>
        {open && full && <p className="pl-12 pr-4 pb-3 text-[12px] leading-relaxed text-muted-foreground">{full}</p>}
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
            <div key={slot} className="relative pb-3" data-slot={slot}>
              {node(slot)}
              {header(slot, SLOT_LABEL[slot])}
              <ul hidden={isFolded(slot)}>
                {slot === 'morning' && (
                  <li>
                    <div ref={protocolRef} className="scroll-mt-24">
                    <button type="button" onClick={() => setProtocolOpen(o => !o)} aria-expanded={protocolOpen}
                      className="w-full min-h-12 my-1 px-3 rounded-2xl bg-surface-2 flex items-center gap-3 text-left" data-check="protocol-row">
                      <Tick on={protocolDone} />
                      <span className="flex-1 min-w-0">
                        <span className={`block text-sm leading-snug ${protocolDone ? 'line-through text-muted-foreground' : 'text-foreground'}`}>Morning protocol</span>
                        <span className="block text-[12px] text-muted-foreground">
                          {progress === null ? 'opens your morning routine'
                            : progress.total === 0 ? 'build today\'s routine'
                            : `${progress.done} of ${progress.total} steps`}
                        </span>
                      </span>
                      {protocolOpen ? <ChevronUp size={16} className="text-muted-foreground shrink-0" /> : <ChevronDown size={16} className="text-muted-foreground shrink-0" />}
                    </button>
                    {/* Always mounted, so the row reads its progress from the
                        routine's own read of the record. Hidden until opened. */}
                    <div hidden={!protocolOpen} className="row-recessed p-4 mb-2">
                      <MorningProtocol onSaved={onSaved} onProgress={setProgress} />
                    </div>
                    </div>
                  </li>
                )}
                {slot === 'training' && trainingLine !== null && (
                  <li>
                    <div className="my-1 p-3 rounded-2xl bg-surface-2 flex items-center gap-3" data-check="session-card">
                      <span className="flex-1 min-w-0">
                        <span className={`block text-[15px] font-medium leading-snug ${trainedToday ? 'line-through text-muted-foreground' : 'text-foreground'}`}>Training session</span>
                        <span className="block text-[12px] text-muted-foreground">{trainedToday ? 'done today' : trainingLine}</span>
                        {trainingWeek && (
                          <span className="block mt-2">
                            <span className="eyebrow-mono-sm eyebrow-mono">week {trainingWeek.week} of {trainingWeek.of}</span>
                            <span aria-hidden className="block mt-1 h-1 rounded-full bg-muted overflow-hidden">
                              <span className="block h-full bg-brand" style={{ width: `${Math.round((trainingWeek.week / trainingWeek.of) * 100)}%` }} />
                            </span>
                          </span>
                        )}
                      </span>
                      <button type="button" onClick={onStartSession} data-check="session-row"
                        className="pill-volt min-h-12 px-5 text-sm font-semibold shrink-0">{trainedToday ? 'open' : 'start'}</button>
                    </div>
                  </li>
                )}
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
        </div>
      </div>
      {habitsFailed && (
        <div className="status-msg danger text-[12px] mt-2 flex items-center justify-between gap-3">
          <span>Could not load your habits. Nothing has been changed.</span>
          <button type="button" className="btn-ghost text-xs shrink-0" onClick={() => void load()}>Retry</button>
        </div>
      )}
      {tickError && <p className="text-xs mt-2 text-status-danger-ink" role="status">{tickError}</p>}
    </section>
  )
})

export default TodayCard
