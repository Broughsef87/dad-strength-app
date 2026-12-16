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
import { Check, ChevronDown, ChevronRight, ChevronUp } from 'lucide-react'
import { createClient } from '../utils/supabase/client'
import MorningProtocol from './MorningProtocol'
import DailyObjectivesCard from './DailyObjectivesCard'
import { SLOTS, type Slot } from '../lib/practice/types'
import { todayGroups, localMidnightIso, type TodayHabit } from '../lib/today'

interface Props {
  /** The session line ("Dad Strong: session 2 of 3 this week"), or null with no program. */
  trainingLine: string | null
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

const TodayCard = forwardRef<HTMLDivElement, Props>(function TodayCard(
  { trainingLine, onStartSession, forceProtocol, openProtocolNonce, onSaved }, protocolRef,
) {
  const [habits, setHabits] = useState<TodayHabit[]>([])
  const [doneIds, setDoneIds] = useState<Set<string>>(new Set())
  const [habitsFailed, setHabitsFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [tickError, setTickError] = useState<string | null>(null)
  const [protocolOpen, setProtocolOpen] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)

  useEffect(() => { if (forceProtocol) setProtocolOpen(true) }, [forceProtocol, openProtocolNonce])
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
      const [st, ck] = await Promise.all([
        supabase.from('practice_stack').select('practice_id, slot, practice_practices(title, what, how_long)').is('removed_at', null).order('position'),
        supabase.from('practice_checkins').select('ref_id').eq('kind', 'habit_done').gte('created_at', day),
      ])
      if (st.error || ck.error) { setHabitsFailed(true); return }
      setHabits(((st.data ?? []) as unknown as { practice_id: string; slot: Slot; practice_practices: { title: string; what: string | null; how_long: string | null } | null }[])
        .map(r => ({ practiceId: r.practice_id, slot: r.slot, title: r.practice_practices?.title ?? 'habit', what: r.practice_practices?.what ?? null, howLong: r.practice_practices?.how_long ?? null })))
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

  const habitRow = (h: TodayHabit) => {
    const on = doneIds.has(h.practiceId)
    return (
      <li key={h.practiceId}>
        <button type="button" onClick={() => tick(h)} disabled={busy !== null} aria-pressed={on}
          className="w-full min-h-12 flex items-center gap-3 text-left disabled:saturate-[.15]">
          <Tick on={on} />
          <span className="flex-1 min-w-0">
            <span className={`block text-sm leading-snug ${on ? 'line-through text-muted-foreground' : 'text-foreground'}`}>{h.title}</span>
            {(h.what || h.howLong) && <span className="block text-[12px] text-muted-foreground">{[h.what, h.howLong].filter(Boolean).join(' · ')}</span>}
          </span>
          <span className="eyebrow-mono-sm eyebrow-mono shrink-0">habit</span>
        </button>
      </li>
    )
  }

  return (
    <section className="tile p-5" aria-label="today" data-check="today-card">
      <p className="eyebrow-mono">today</p>
      <div className="mt-2 divide-y divide-border">
        {SLOTS.map(slot => {
          const g = groups[slot]
          if (!g.show) return null
          return (
            <div key={slot} className="py-2" data-slot={slot}>
              <p className="eyebrow-mono-sm eyebrow-mono pt-1">{SLOT_LABEL[slot]}</p>
              <ul>
                {slot === 'morning' && (
                  <li>
                    <div ref={protocolRef} className="scroll-mt-24">
                    <button type="button" onClick={() => setProtocolOpen(o => !o)} aria-expanded={protocolOpen}
                      className="w-full min-h-12 flex items-center gap-3 text-left" data-check="protocol-row">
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
                    <button type="button" onClick={onStartSession}
                      className="w-full min-h-12 flex items-center gap-3 text-left" data-check="session-row">
                      <span aria-hidden className="h-6 w-6 shrink-0 rounded-full border-[1.5px] border-muted-foreground" />
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm leading-snug text-foreground">Training session</span>
                        <span className="block text-[12px] text-muted-foreground">{trainingLine}</span>
                      </span>
                      <ChevronRight size={16} className="text-muted-foreground shrink-0" />
                    </button>
                  </li>
                )}
                {g.habits.map(habitRow)}
              </ul>
            </div>
          )
        })}
        <div className="py-2" data-slot="anytime">
          <p className="eyebrow-mono-sm eyebrow-mono pt-1">{SLOT_LABEL.anytime} · to-dos</p>
          <DailyObjectivesCard bare />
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
