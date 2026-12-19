'use client'

import { useEffect, useState } from 'react'
import { createClient } from '../utils/supabase/client'
import { motion, AnimatePresence } from 'framer-motion'
import { CheckCircle2, X, Dumbbell, Target, Sun } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { audibleDetails, isToday } from '../lib/programs/completion'
import { localDay, localDayBefore } from '../utils/day'

interface ChecklistItem {
  key: string
  label: string
  description: string
  cta: string
  href?: string
  icon: React.ElementType
}

const ITEMS: ChecklistItem[] = [
  {
    key: 'first_workout',
    label: 'Complete your first workout',
    description: 'Deploy your program and log your first session.',
    cta: 'Start Training',
    href: undefined, // handled by button
    icon: Dumbbell,
  },
  {
    key: 'set_mission',
    label: 'Set your #1 mission',
    description: 'What are you building toward? Takes 60 seconds.',
    cta: 'Set Mission',
    href: '/profile/mission',
    icon: Target,
  },
  {
    key: 'morning_protocol',
    label: 'Do your morning blocks',
    description: 'Prayer, meditation, gratitude. Tick one to start. Just once.',
    cta: 'Open Morning',
    href: '/dashboard?protocol=1',
    icon: Sun,
  },
]

interface ChecklistState {
  first_workout: boolean
  set_mission: boolean
  morning_protocol: boolean
  dismissed: boolean
  dismissed_at: string | null
}

const DEFAULT_STATE: ChecklistState = {
  first_workout: false,
  set_mission: false,
  morning_protocol: false,
  dismissed: false,
  dismissed_at: null,
}

export default function FirstWeekChecklist(
  { onComplete, onOpenProtocol, protocolTick = 0 }:
  { onComplete?: () => void; onOpenProtocol?: () => void; protocolTick?: number } = {},
) {
  const router = useRouter()
  const supabase = createClient()
  const [state, setState] = useState<ChecklistState>(DEFAULT_STATE)
  const [reversibleWorkout, setReversibleWorkout] = useState(false)
  const [visible, setVisible] = useState(false)
  const [userId, setUserId] = useState<string | null>(null)

  useEffect(() => {
    const load = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      setUserId(user.id)

      const { data: profile } = await supabase
        .from('user_profiles')
        .select('first_week_checklist, created_at')
        .eq('id', user.id)
        .maybeSingle()

      const checklist = profile?.first_week_checklist as ChecklistState | null

      if (!checklist) {
        setVisible(true)
        return
      }

      // Dismissed after 7 days — permanently hide
      if (checklist.dismissed && checklist.dismissed_at) {
        const dismissedAt = new Date(checklist.dismissed_at)
        const daysSince = (Date.now() - dismissedAt.getTime()) / 86400000
        if (daysSince >= 7) { setVisible(false); return }
      }

      if (checklist.dismissed) { setVisible(false); return }

      // All done — persist dismissed + callback so dashboard can swap card
      const allDone = checklist.first_workout && checklist.set_mission && checklist.morning_protocol
      if (allDone) {
        if (!checklist.dismissed) {
          await supabase.from('user_profiles').update({
            first_week_checklist: { ...checklist, dismissed: true, dismissed_at: new Date().toISOString() }
          }).eq('id', user.id)
        }
        setVisible(false)
        onComplete?.()
        return
      }

      setState(checklist)
      setVisible(true)
    }
    load()
  }, [])

  // Auto-check first_workout if they've logged a session
  useEffect(() => {
    if (!userId || state.first_workout) return
    const check = async () => {
      const { data } = await supabase
        .from('workout_logs')
        .select('notes, created_at')
        .eq('user_id', userId)
        .eq('completed', true)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle()
      // A first audible can disappear today. Show the tick, but don't
      // permanently dismiss the checklist until the undo window closes.
      if (data && audibleDetails(data.notes) && isToday(data.created_at)) setReversibleWorkout(true)
      else if (data) updateItem('first_workout', true)
    }
    check()
  }, [userId])

  // Auto-check morning_protocol if they've completed at least one pillar today
  useEffect(() => {
    if (!userId || state.morning_protocol) return
    let cancelled = false
    void (async () => {
      try {
        // The record, not a cache (FOR-231 v2). The milestone is "run your
        // morning protocol, just once", so ANY entry with a pillar done
        // counts, in either of the two calendar rows a protocol day can sit
        // in. It used to count only the entry stamped with the cutoff day as
        // of NOW: a protocol loaded at 3:50 and ticked at 4:10 is saved,
        // correctly, under the day it belongs to, which by then is no longer
        // "today" - and the item stayed unticked beside a finished protocol
        // (FOR-231 v3, Codex r2).
        const { data: rows } = await supabase
          .from('daily_checkins')
          .select('spirit_state')
          .eq('user_id', userId)
          .in('date', [localDay(), localDayBefore()])
        if (cancelled) return
        for (const r of rows ?? []) {
          const m = (r.spirit_state as { morning?: { completed?: boolean[] } } | null)?.morning
          if (Array.isArray(m?.completed) && m.completed.some(Boolean)) {
            updateItem('morning_protocol', true)
            break
          }
        }
      } catch { /* the row could not be read; the item stays unticked */ }
    })()
    return () => { cancelled = true }
    // protocolTick is bumped by the dashboard once a save has LANDED in the
    // row. It is the only reason this effect re-runs mid-session: a sibling
    // writing the row fires no event a component in the same tab can hear.
  }, [userId, state.morning_protocol, protocolTick])

  const updateItem = async (key: keyof ChecklistState, value: boolean) => {
    setState(prev => ({ ...prev, [key]: value }))   // optimistic, for the tick
    if (!userId) return

    // Read-modify-write against the ROW, never against `state`. This writes the
    // WHOLE column, so building it from a stale closure silently discards
    // whatever else was already true. Two ways that happened:
    //
    //   1. The auto-check effects above fire on `userId`, which is set at the
    //      top of load() -- BEFORE the profile fetch resolves. So `state` in
    //      scope was still DEFAULT_STATE, and finding a completed workout wrote
    //      { first_workout: true, set_mission: false } over a mission that had
    //      just been saved. Every dashboard load.
    //   2. /profile/mission writes set_mission into this same column on its
    //      own, so even a freshly-loaded local state can be behind the row.
    //
    // Reported as: set your #1 mission, come back, the box is unchecked again.
    // Not a display bug -- the flag really was reset in the database, which is
    // why doing it again never stuck.
    const { data } = await supabase
      .from('user_profiles')
      .select('first_week_checklist')
      .eq('id', userId)
      .maybeSingle()
    const persisted = (data?.first_week_checklist as ChecklistState | null) ?? DEFAULT_STATE
    const newState = { ...persisted, [key]: value }
    setState(newState)
    await supabase.from('user_profiles').update({ first_week_checklist: newState }).eq('id', userId)

    // Hide and persist dismissed if all items complete
    const allDone = newState.first_workout && newState.set_mission && newState.morning_protocol
    if (allDone) {
      const finalState = { ...newState, dismissed: true, dismissed_at: new Date().toISOString() }
      await supabase.from('user_profiles').update({ first_week_checklist: finalState }).eq('id', userId)
      setTimeout(() => {
        setVisible(false)
        onComplete?.()
      }, 1200)
    }
  }

  const dismiss = async () => {
    const newState = { ...state, dismissed: true, dismissed_at: new Date().toISOString() }
    setState(newState)
    setVisible(false)
    if (!userId) return
    await supabase.from('user_profiles').update({ first_week_checklist: newState }).eq('id', userId)
  }

  const handleCTA = (item: ChecklistItem) => {
    if (item.key === 'first_workout') {
      const activeWorkoutId = localStorage.getItem('activeWorkoutId')
      const activeProgram = localStorage.getItem('dad-strength-active-program')
      if (activeProgram) {
        const prog = JSON.parse(activeProgram)
        router.push(prog.slug ? `/train/${prog.slug}/1` : '/build')
      }
      else if (activeWorkoutId) router.push(`/workout/${activeWorkoutId}`)
      return
    }
    // The protocol lives on this very page, behind the checklist. Navigating to
    // /dashboard?protocol=1 does NOT work from here: App Router keeps the same
    // component mounted across a query-only change, so the dashboard never
    // re-reads the flag and the checklist just re-renders. Ask the parent to
    // reveal it instead. The query flag still earns its keep for arrivals from
    // elsewhere — the /mind and /spirit shims and the PWA shortcut — where the
    // page really does mount.
    if (item.key === 'morning_protocol' && onOpenProtocol) {
      onOpenProtocol()
      return
    }
    if (item.href) {
      if (item.href.startsWith('http')) window.open(item.href, '_blank')
      else router.push(item.href)
    }
    // set_mission: mission page marks it done on save — don't mark here
    // morning_protocol: verified against the row when a pillar is completed
  }

  const firstWorkout = state.first_workout || reversibleWorkout
  const doneCount = [firstWorkout, state.set_mission, state.morning_protocol].filter(Boolean).length

  if (!visible) return null

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -8 }}
        className="rounded-xl border border-brand/30 bg-brand/5 overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-4 pb-3 border-b border-brand/10">
          <div>
            <p className="text-[10px] lowercase text-brand font-medium font-display">Getting Started</p>
            <h3 className="font-display text-xl lowercase mt-0.5">Your First Week</h3>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[10px] text-muted-foreground font-medium">{doneCount}/3</span>
            <button onClick={dismiss} className="text-muted-foreground hover:text-foreground transition-colors">
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Progress bar */}
        <div className="h-0.5 bg-brand/10">
          <motion.div
            className="h-full bg-brand"
            initial={{ width: 0 }}
            animate={{ width: `${(doneCount / 3) * 100}%` }}
            transition={{ duration: 0.5 }}
          />
        </div>

        {/* Items */}
        <div className="divide-y divide-border/40">
          {ITEMS.map((item) => {
            const Icon = item.icon
            const done = item.key === 'first_workout' ? firstWorkout : state[item.key as keyof ChecklistState] as boolean
            return (
              <div key={item.key} className={`flex items-center gap-4 px-5 py-3.5 ${done ? 'opacity-50' : ''}`}>
                <div className={`p-1.5 rounded-lg shrink-0 ${done ? 'bg-brand/10' : 'bg-muted'}`}>
                  {done
                    ? <CheckCircle2 size={14} className="text-brand" />
                    : <Icon size={14} className="text-muted-foreground" />
                  }
                </div>
                <div className="flex-1 min-w-0">
                  <p className={`text-xs font-bold ${done ? 'line-through text-muted-foreground' : 'text-foreground'}`}>{item.label}</p>
                  {!done && <p className="text-[10px] text-muted-foreground mt-0.5">{item.description}</p>}
                </div>
                {!done && (
                  <button
                    onClick={() => handleCTA(item)}
                    className="text-[10px] font-black lowercase text-brand hover:text-brand-text transition-colors shrink-0"
                  >
                    {item.cta} →
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </motion.div>
    </AnimatePresence>
  )
}
