'use client'

// ── Recovery ─────────────────────────────────────────────────────────────────
// Weekly target: 4 sessions in ANY combination. A tap marks it done today, and
// another tap takes it back. Shown as a card on Train and, with `bare`, as the
// drop-down under the training box on Today (Andrew 2026-12-27). Both write
// the same day's row (src/lib/recovery.ts), and the month tracker reads it.

import { useCallback, useEffect, useState } from 'react'
import { Snowflake, StretchHorizontal, Cylinder, Flame, Wind, Droplets, PersonStanding, Check } from 'lucide-react'
import { createClient } from '../utils/supabase/client'
import { localDay } from '../utils/day'
import { useUser } from '../contexts/UserContext'
import { patchCheckin, usePaintGate } from '../lib/checkins'
import { readRecovery, recoveryCounts, recoveryWeek, WEEKLY_TARGET, type RecoveryDay, type RecoveryKey } from '../lib/recovery'

const SESSIONS: Record<RecoveryKey, { name: string; detail: string; Icon: typeof Snowflake }> = {
  cold: { name: 'cold plunge', detail: '2 to 5 min. A contrast shower counts.', Icon: Snowflake },
  stretch: { name: 'full-body stretch', detail: '15 to 20 min. Hips, hams, T-spine.', Icon: StretchHorizontal },
  foam: { name: 'foam roll', detail: '10 to 15 min. Quads, glutes, back.', Icon: Cylinder },
  sauna: { name: 'sauna', detail: '15 to 20 min after the session.', Icon: Flame },
  breath: { name: 'breathwork', detail: '10 min box breathing.', Icon: Wind },
  epsom: { name: 'epsom bath', detail: '20 min soak, the night before a hard day.', Icon: Droplets },
  hips: { name: 'hip mobility', detail: 'Couch stretch and 90/90, 12 to 15 min.', Icon: PersonStanding },
}
const KEYS = Object.keys(SESSIONS) as RecoveryKey[]

export default function RecoveryProtocol({ bare = false, onSaved }: { bare?: boolean; onSaved?: () => void }) {
  const { user } = useUser()
  const [day, setDay] = useState(() => localDay())
  const [days, setDays] = useState<RecoveryDay[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState<RecoveryKey | null>(null)
  const [error, setError] = useState<string | null>(null)
  const gate = usePaintGate()

  const load = useCallback(async () => {
    if (!user) return
    const claim = gate.claim()
    const now = new Date()
    const week = recoveryWeek(now)
    setFailed(false)
    try {
      const { data, error: e } = await createClient().from('daily_checkins').select('date, mind_state')
        .eq('user_id', user.id).gte('date', week[0]).lte('date', week[6])
      if (!gate.mayPaint(claim)) return
      if (e) { setFailed(true); return }
      setDay(localDay(now))
      setDays((data ?? []) as RecoveryDay[])
    } catch { if (gate.mayPaint(claim)) setFailed(true) }
  }, [user, gate])
  useEffect(() => { void load() }, [load])
  // Left open overnight: read the new day.
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible' && localDay() !== day) void load() }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [load, day])

  const today = readRecovery(days?.find(d => d.date === day)?.mind_state)
  const { by, total } = recoveryCounts(days ?? [], recoveryWeek(new Date(`${day}T12:00:00`)))

  const toggle = async (key: RecoveryKey) => {
    if (busy || !days) return
    if (localDay() !== day) { setError('A new day started. Your list is fresh now.'); await load(); return }
    const done = !today.includes(key)
    setBusy(key)
    setError(null)
    // The screen moves only when the row does.
    const landed = await patchCheckin('mind_state', day, [{ path: ['recovery', key], value: done }]) === 'landed'
    setBusy(null)
    if (!landed) { setError('That did not save. Tap it again.'); return }
    gate.claim()
    setDays(ds => {
      const old = ds?.find(d => d.date === day)
      const recovery = { ...(old?.mind_state?.recovery as Record<string, unknown> | undefined), [key]: done }
      return [...(ds ?? []).filter(d => d.date !== day), { date: day, mind_state: { ...old?.mind_state, recovery } }]
    })
    onSaved?.()
  }

  const problem = failed ? (
    <div className="status-msg danger text-[12px] mt-2 flex items-center justify-between gap-3">
      <span>Could not load recovery.</span>
      <button type="button" className="btn-ghost text-xs shrink-0 min-h-11" onClick={() => void load()}>Retry</button>
    </div>
  ) : error ? <p className="text-xs mt-2 text-status-danger-ink" role="status">{error}</p> : null

  if (bare) {
    return (
      <div data-check="recovery-drop">
        <p className="text-[12px] text-muted-foreground">
          What did you do to recover? <span className="font-mono text-foreground">{total}/{WEEKLY_TARGET}</span> this week
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {KEYS.map(k => {
            const { name, Icon } = SESSIONS[k]
            const on = today.includes(k)
            return (
              <button key={k} type="button" aria-pressed={on} disabled={!days || busy !== null} onClick={() => void toggle(k)}
                className={`min-h-11 px-3 inline-flex items-center gap-2 rounded-full border text-[13px] disabled:saturate-[.15] ${on ? 'bg-brand border-brand text-brand-ink font-medium' : 'border-border bg-card text-foreground'}`}>
                {on ? <Check size={14} strokeWidth={3} aria-hidden /> : <Icon size={14} aria-hidden />}{name}
              </button>
            )
          })}
        </div>
        {problem}
      </div>
    )
  }

  return (
    <section className="tile p-5" aria-label="recovery">
      <div className="flex items-center justify-between gap-3">
        <h3 className="eyebrow-mono">recovery · this week</h3>
        <span className="font-mono text-[12px] text-foreground">{total}/{WEEKLY_TARGET}</span>
      </div>
      <p className="mt-2 text-[13px] text-muted-foreground">
        {total >= WEEKLY_TARGET ? 'The week is covered. More still counts.' : `${WEEKLY_TARGET} sessions a week, any mix. Tap what you did today.`}
      </p>
      <div className="led-bar mt-3" aria-hidden>
        {Array.from({ length: WEEKLY_TARGET }, (_, i) => <span key={i} className={`led-cell ${i < total ? 'lit' : ''}`} />)}
      </div>
      <ul className="mt-3">
        {KEYS.map(k => {
          const { name, detail, Icon } = SESSIONS[k]
          const on = today.includes(k)
          return (
            <li key={k} className="my-1 rounded-2xl bg-surface-2">
              <button type="button" aria-pressed={on} disabled={!days || busy !== null} onClick={() => void toggle(k)}
                className="w-full min-h-12 px-3 py-2 flex items-center gap-3 text-left disabled:saturate-[.15]">
                {on
                  ? <span aria-hidden className="h-6 w-6 shrink-0 rounded-full bg-brand text-brand-ink flex items-center justify-center"><Check size={14} strokeWidth={3} /></span>
                  : <span aria-hidden className="h-6 w-6 shrink-0 rounded-full border-[1.5px] border-muted-foreground" />}
                <span className="flex-1 min-w-0">
                  <span className="block text-sm text-foreground">{name}</span>
                  <span className="block text-[12px] text-muted-foreground">{detail}</span>
                </span>
                {by[k] ? <span className="shrink-0 font-mono text-[12px] text-foreground">{by[k]}<span className="sr-only"> this week</span><span aria-hidden>×</span></span>
                  : <Icon size={15} aria-hidden className="shrink-0 text-muted-foreground" />}
              </button>
            </li>
          )
        })}
      </ul>
      {problem}
    </section>
  )
}
