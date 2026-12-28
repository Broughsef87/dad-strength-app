'use client'

import { createClient } from '../../utils/supabase/client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  PlayCircle,
  Sun,
  Settings,
  ChevronRight,
  Dumbbell,
  Zap,
} from 'lucide-react'
import { motion } from 'framer-motion'
import { staggerContainer, fadeUp } from '../../components/ui/motion'
import BottomNav from '../../components/BottomNav'
import Logo from '../../components/Logo'
import { useSubscription } from '../../contexts/SubscriptionContext'
import UpgradeModal from '../../components/UpgradeModal'
import FirstWeekChecklist from '../../components/FirstWeekChecklist'
import TodayCard from '../../components/TodayCard'
import WeekPulse from '../../components/WeekPulse'
import MonthCard from '../../components/MonthCard'
import ForgeLoader from '../../components/ForgeLoader'
import EveningReview from '../../components/EveningReview'
import OnAwakening from '../../components/OnAwakening'
import { trainingAhead } from '../../lib/evening'
import { getProgram } from '../../lib/programs'
import { RUN_EPOCH } from '../../lib/programs/run'
import { scheduledDayNumbers, scheduledDoneDays, sessionsThisWeek } from '../../lib/programs/schedule'
import { fetchDoneDays, nextOpenDay, skippedDays } from '../../lib/programs/advance'
import {
  rollingDays, protocolCompleteDays, trainingAdherence,
  type RollingDays, type MorningState,
} from '../../lib/adherence'
import { localDay, localDayWithCutoff } from '../../utils/day'

interface ActiveProgramData {
  slug: string
  name: string
  startedAt: string
  currentWeek: number
  trainingAge: string
  primaryGoal: string
  equipment: Record<string, boolean>
  daysCount: number
  dayNames: string[]
  frequency?: number
}

interface WorkoutData {
  id: string
  name?: string
  description?: string
}

// ── The daily number ─────────────────────────────────────────────────────────
// Morning protocols completed in the last 20 days (FOR-228). History comes

// ── The daily number reads the record, and the record is the row ────────────
// daily_checkins.spirit_state IS the morning protocol. There is no cache, no
// mirror and nothing to reconcile: one query, one pass, one answer (FOR-231
// v2). Each protocol day is counted from the row keyed on that day, so a
// pre-dawn finish counts for the morning it belonged to; a couple of extra
// rows on the query keep it inside the window.
async function fetchProtocolDays(
  supabase: ReturnType<typeof createClient>, userId: string,
): Promise<RollingDays | null> {
  const { data: checkins, error } = await supabase
    .from('daily_checkins')
    .select('spirit_state, date')
    .eq('user_id', userId)
    .gte('date', localDay(new Date(Date.now() - 22 * 86_400_000)))
  // A FAILED READ IS NOT ZERO DAYS (FOR-231 v3, Codex r3). supabase-js returns
  // the failure instead of throwing it, so this used to count no rows and the
  // number on screen dropped to nothing right after a protocol was finished.
  // null means "not known": the caller keeps the number it already has.
  if (error) return null
  const states: (MorningState | null | undefined)[] = (checkins ?? []).map(
    (r: { spirit_state: MorningState | null; date: string }) =>
      ({ morning: r.spirit_state?.morning, row: r.date }),
  )
  return rollingDays(protocolCompleteDays(states), localDayWithCutoff(4), 20)
}

export default function Dashboard() {
  const [supabase] = useState(() => createClient())
  const router = useRouter()
  const { isPro, loading: subLoading } = useSubscription()
  const [loading, setLoading] = useState(true)
  const [workout, setWorkout] = useState<WorkoutData | null>(null)
  const [showUpgrade, setShowUpgrade] = useState(false)
  const [programError, setProgramError] = useState(false)
  const [activeProgram, setActiveProgram] = useState<ActiveProgramData | null>(null)
  // Zeus progression from user_programs (done_days is int[], current_week is int).
  // Source of truth — replaces the old per-device dad-strength-week-progress-*
  // localStorage for Zeus.
  const [zeusDoneDays, setZeusDoneDays] = useState<number[]>([])
  const [skippedThisWeek, setSkippedThisWeek] = useState<number[]>([])
  // The DAILY number: morning protocols completed in the last 20 days. A
  // rolling window, not a streak — it cannot reset (FOR-228). The WEEKLY
  // training number is derived below from the same done days the week strip
  // lights; the two are never blended.
  const [protocolDays, setProtocolDays] = useState<RollingDays>({ done: 0, window: 20 })
  const [upgradeSuccess, setUpgradeSuccess] = useState(false)
  const [checklistDone, setChecklistDone] = useState(false)
  const [firstName, setFirstName] = useState('')

  // Bumped whenever a protocol pillar is completed, and passed to the checklist
  // so its "did they run the protocol yet" effect re-runs. That effect reads
  // localStorage, and a sibling component writing localStorage fires nothing a
  // component in the same tab can observe — the storage event is cross-tab
  // only. Without this the item stays unchecked for the whole session.
  // ONE signal. It fires after a write has landed in the row, never when one
  // has been started, so everything that re-reads here is reading the record
  // (FOR-231 v2). The second protocol-only signal existed to tell the count
  // when a local cache was fresh; there is no cache to be fresh.
  const [protocolTick, setProtocolTick] = useState(0)
  /** Bumped when a habit, session, recovery or evening save lands, so the month card reads it again. */
  const [dayNonce, setDayNonce] = useState(0)
  /** Bumped when a habit is added from the month tracker, so the Today list shows it. */
  const [listNonce, setListNonce] = useState(0)
  const dayChanged = useCallback(() => setDayNonce(n => n + 1), [])

  // ?protocol=1 no longer gates whether the protocol renders — it always does.
  // What it still has to do is FOCUS it. Arrivals from the /mind and /spirit
  // shims, the PWA "Morning Protocol" shortcut, and the checklist CTA all
  // promise to open the protocol; landing on the dashboard with it somewhere
  // below the fold does not keep that promise. So the flag scrolls to it.
  const protocolRef = useRef<HTMLDivElement | null>(null)
  const [forceProtocol, setForceProtocol] = useState(false)
  const [openProtocolNonce, setOpenProtocolNonce] = useState(0)
  useEffect(() => {
    try {
      if (new URLSearchParams(window.location.search).get('protocol') === '1') {
        setForceProtocol(true)
      }
    } catch {}
  }, [])
  // `loading` is in the deps deliberately. On a DIRECT arrival — the PWA
  // shortcut, or the /mind and /spirit redirects — this page is still on its
  // loading branch, so the protocol div does not exist yet. Keyed on
  // forceProtocol alone the effect fires once against a null ref and never
  // again, and those entry points quietly land at the top of the dashboard.
  useEffect(() => {
    if (loading || !forceProtocol || !protocolRef.current) return
    protocolRef.current.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'start',
    })
  }, [forceProtocol, openProtocolNonce, loading])

  // Time-of-day greeting — the header's whole job is to sound like a person.
  const greeting = () => {
    const h = new Date().getHours()
    return h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'
  }

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search)
      if (params.get('upgrade') === 'success') {
        setUpgradeSuccess(true)
        window.history.replaceState({}, '', '/dashboard')
      }
    }
  }, [])

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem('dad-strength-active-program')
      if (raw) {
        const program = JSON.parse(raw)
        setActiveProgram(program)
      }
    }
  }, [])

  const loadProgram = useCallback(async (userId: string) => {
    // Load active program from user_programs (Greek god system)
    const { data: dbProgram, error } = await supabase
      .from('user_programs')
      .select('*')
      .eq('user_id', userId)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (error) throw new Error(error.message)
    if (dbProgram) {
      const dbSlug: string = dbProgram.program_slug ?? dbProgram.slug ?? ''
      const programName = dbSlug
        .replace(/-\d+$/, '')
        .replace(/-/g, ' ')
        .replace(/\b\w/g, (c: string) => c.toUpperCase())
      const registryProgram = getProgram(dbSlug)
      const programData = {
        slug: dbSlug,
        name: registryProgram?.name ?? programName,
        startedAt: dbProgram.started_at,
        currentWeek: dbProgram.current_week,
        daysCount: registryProgram?.daysPerWeek ?? parseInt(dbSlug.split('-').pop() ?? '4'),
        dayNames: [],
        trainingAge: dbProgram.preferences?.trainingAge ?? '',
        primaryGoal: dbProgram.preferences?.primaryGoal ?? '',
        equipment: dbProgram.equipment ?? {},
      }
      const done = registryProgram
        ? await fetchDoneDays(supabase, userId, dbSlug, dbProgram.current_week ?? 1, dbProgram.started_at ?? RUN_EPOCH)
        : []
      setZeusDoneDays(done)
      setSkippedThisWeek(skippedDays(dbProgram.preferences, dbProgram.current_week ?? 1))
      setActiveProgram(programData)
      if (typeof window !== 'undefined') {
        localStorage.setItem('dad-strength-active-program', JSON.stringify(programData))
      }
    }
  }, [supabase])

  const trainingSaved = async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new Error('Sign in again.')
    try {
      await loadProgram(user.id)
      setProgramError(false)
    } catch (e) {
      setProgramError(true)
      throw e
    }
  }

  useEffect(() => {
    const loadDashboard = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { router.push('/'); return }

      const { data: profile } = await supabase
        .from('user_profiles')
        .select('*')
        .eq('id', user.id)
        .maybeSingle()

      // Greeting name: profile first, then the auth metadata, then the local
      // part of the email — whichever exists, first word only.
      const raw = (profile?.full_name || profile?.name
        || (user.user_metadata?.full_name as string | undefined)
        || (user.user_metadata?.name as string | undefined)
        || user.email?.split('@')[0] || '') as string
      if (raw) setFirstName(raw.trim().split(/[\s._-]+/)[0].toLowerCase())

      // Check if first-week checklist is already fully complete so we can swap the card immediately
      const cl = profile?.first_week_checklist as { first_workout?: boolean; set_mission?: boolean; morning_protocol?: boolean } | null
      if (cl?.first_workout && cl?.set_mission && cl?.morning_protocol) {
        setChecklistDone(true)
      }

      const onboardingLocal = typeof window !== 'undefined' ? localStorage.getItem('onboardingComplete') === 'true' : false
      const onboardingDB = profile?.onboarding_complete || false

      // Nothing has written onboarding_complete since the legacy /onboarding
      // flow was retired (4a954cd), so for every account created after it this
      // gate sent the dashboard straight back to /build — forever, even with a
      // program running. Having a program IS being onboarded.
      if (!onboardingLocal && !onboardingDB) {
        const { data: running } = await supabase
          .from('user_programs').select('id')
          .eq('user_id', user.id).eq('status', 'active').limit(1)
        if (!running?.length) { router.push('/build'); return }
        await supabase.from('user_profiles').upsert({ id: user.id, onboarding_complete: true }, { onConflict: 'id' })
      }

      if (onboardingLocal && !onboardingDB) {
        const localConfig = typeof window !== 'undefined' ? JSON.parse(localStorage.getItem('activeProgramConfig') || '{}') : {}
        await supabase.from('user_profiles').upsert({
          id: user.id,
          onboarding_complete: true,
          active_program_config: localConfig,
        }, { onConflict: 'id' })
      } else if (!profile) {
        await supabase.from('user_profiles').upsert({ id: user.id }, { onConflict: 'id' })
      }

      try {
        await loadProgram(user.id)
      } catch {
        setProgramError(true)
      }

      const activeWorkoutId = typeof window !== 'undefined' ? localStorage.getItem('activeWorkoutId') : null
      let workoutData = null
      if (activeWorkoutId) {
        const { data } = await supabase.from('workouts').select('*').eq('id', activeWorkoutId).maybeSingle()
        workoutData = data
      }
      if (!workoutData) {
        const { data } = await supabase.from('workouts').select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(1).maybeSingle()
        workoutData = data
        if (workoutData && typeof window !== 'undefined') localStorage.setItem('activeWorkoutId', workoutData.id)
      }
      setWorkout(workoutData)

      const firstDays = await fetchProtocolDays(supabase, user.id)
      if (firstDays) setProtocolDays(firstDays)
      setLoading(false)
    }
    loadDashboard()
  }, [router, loadProgram])

  // A save has landed, so the number is re-read. Once: the row already holds
  // the change before the signal fires, so there is nothing to wait for and no
  // loop to bound.
  useEffect(() => {
    if (protocolTick === 0) return
    let cancelled = false
    void (async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user || cancelled) return
      const days = await fetchProtocolDays(supabase, user.id)
      if (!cancelled && days) setProtocolDays(days)
    })()
    return () => { cancelled = true }
  }, [protocolTick, supabase])

  const handleSignOut = async () => {
    await supabase.auth.signOut()
    router.push('/')
  }

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-background text-foreground">
        <ForgeLoader />
      </div>
    )
  }

  // The WEEKLY number: scheduled sessions done vs prescribed, this week. The
  // same done days the strip lights, so the two agree by construction.
  const registryProgram = activeProgram ? getProgram(activeProgram.slug ?? '') : null
  const training = registryProgram && activeProgram
    ? trainingAdherence([{
        done: scheduledDoneDays(zeusDoneDays, registryProgram, activeProgram.currentWeek).length,
        prescribed: sessionsThisWeek(registryProgram, activeProgram.currentWeek),
      }])
    : null

  const nextSession = activeProgram && registryProgram ? {
    program: registryProgram, week: activeProgram.currentWeek, startedAt: activeProgram.startedAt ?? null,
    day: nextOpenDay(registryProgram, activeProgram.currentWeek, zeusDoneDays, skippedThisWeek),
  } : null

  const startSession = () => {
    if (nextSession) {
      router.push(`/train/${nextSession.program.slug}/${nextSession.day}`)
    } else {
      // No active program (or a retired legacy slug) → path select.
      router.push('/build')
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground pb-nav md:pb-8 relative">
      {/* Upgrade success banner */}
      {upgradeSuccess && (
        <motion.div
          initial={{ y: -40, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -40, opacity: 0 }}
          className="fixed top-0 left-0 right-0 z-50 bg-brand text-brand-ink text-center text-[10px] font-display lowercase py-3 px-4"
        >
          Welcome to Dad Strong+ — All Features Unlocked
        </motion.div>
      )}

      {/* DESKTOP HEADER */}
      <header className="hidden md:flex items-center justify-between border-b border-border bg-surface-2 px-8 py-4 sticky top-0 z-40">
        <div className="flex items-center gap-3">
          <Logo className="w-8 h-8" />
          <span className="font-display text-lg lowercase text-foreground">
            Dad Strength
          </span>
        </div>
        <nav className="flex gap-8 text-[10px] text-muted-foreground lowercase">
          <button className="text-brand font-semibold">HQ</button>
          <button onClick={() => router.push('/train')} className="hover:text-foreground transition-colors">Train</button>
          <button onClick={() => router.push('/history')} className="hover:text-foreground transition-colors">History</button>
          <button onClick={() => router.push('/profile')} className="hover:text-foreground transition-colors">Profile</button>
          <button onClick={handleSignOut} className="text-destructive/60 hover:text-destructive transition-colors">Sign Out</button>
        </nav>
      </header>

      {/* MOBILE HEADER — quiet date line, then the greeting doing the talking */}
      <header className="md:hidden flex items-start justify-between px-5 pt-8 pb-3">
        <div>
          <p className="eyebrow-mono">
            {new Date().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).toLowerCase()}
          </p>
          <h1 className="font-display text-[2rem] lowercase text-foreground mt-1 leading-none">
            {greeting()}{firstName && `, ${firstName}`}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          {!isPro && !subLoading && (
            <button
              onClick={() => setShowUpgrade(true)}
              className="pill-volt flex items-center gap-1.5 text-[10px] lowercase px-3 py-1.5"
            >
              <Zap size={10} /> upgrade
            </button>
          )}
          <button
            onClick={() => router.push('/profile')}
            className="p-2 rounded-full text-muted-foreground hover:text-foreground transition-colors"
            aria-label="settings"
          >
            <Settings size={15} />
          </button>
        </div>
      </header>

      <main className="max-w-lg mx-auto px-5 pt-2 space-y-4">

        {/* Removed separate date/greeting — now in header */}

        <motion.div
          className="space-y-6"
          initial="hidden"
          animate="visible"
          variants={staggerContainer}
        >
          {/* The Morning Protocol is ALWAYS rendered. The first-week checklist
              sits above it while it has something to say, and hides itself
              otherwise (all done, dismissed, or expired past seven days).

              It used to be the other way round — the protocol was revealed only
              once the checklist finished — and that one conditional produced
              five separate defects in review: onboarding deadlocked because
              "run your morning protocol" is itself a checklist item; a query
              flag meant to escape it never fired on a same-page navigation;
              revealing the protocol unmounted the checklist and with it the
              only thing that marks the item; and anyone who DISMISSED an
              unfinished checklist lost the protocol entirely, since /spirit
              used to be the other way in. Gating a daily surface on onboarding
              state was the mistake. It is not gated any more. */}
          <motion.div variants={fadeUp} custom={-0.5}>
            <div className="space-y-6">
              <FirstWeekChecklist
                key={JSON.stringify([activeProgram?.slug, activeProgram?.currentWeek, zeusDoneDays])}
                onComplete={() => setChecklistDone(true)}
                onOpenProtocol={() => { setForceProtocol(true); setOpenProtocolNonce(n => n + 1) }}
                protocolTick={protocolTick}
              />
              {/* 4am to noon only. The day's first step, before the list. */}
              <OnAwakening
                trainingLine={trainingAhead(activeProgram?.name ?? null, training?.done ?? 0, training?.prescribed ?? 0)}
              />
              {/* FOR-455: one Today list. The protocol is one row in Morning
                  that opens the routine inline; habits from the practice stack
                  are their own rows by slot; objectives sit under Anytime and
                  DailyObjectivesCard stays their only writer. */}
              {programError && (
                <p role="alert" className="text-sm text-status-danger-ink">
                  Could not read your program. <button type="button" className="min-h-11 px-3 underline" onClick={() => window.location.reload()}>Refresh</button>
                </p>
              )}
              <TodayCard
                ref={protocolRef}
                trainingLine={activeProgram && registryProgram ? trainingAhead(activeProgram.name ?? null, training?.done ?? 0, training?.prescribed ?? 0) : null}
                trainingWeek={activeProgram && registryProgram ? { week: ((Math.max(1, activeProgram.currentWeek) - 1) % registryProgram.macroWeeks) + 1, of: registryProgram.macroWeeks } : null}
                onStartSession={startSession}
                session={!programError && nextSession && !zeusDoneDays.includes(nextSession.day) && !skippedThisWeek.includes(nextSession.day) ? nextSession : null}
                onTrainingSaved={trainingSaved}
                forceProtocol={forceProtocol}
                openProtocolNonce={openProtocolNonce}
                onSaved={() => setProtocolTick(t => t + 1)}
                onDayChanged={dayChanged}
                listNonce={listNonce}
              />
              {/* 5pm to 4am only; renders nothing outside that window. */}
              <EveningReview onSaved={dayChanged} />
              {/* The month, filled in by the list above it. */}
              <MonthCard refresh={dayNonce + protocolTick} onHabitAdded={() => setListNonce(n => n + 1)} />
            </div>
          </motion.div>

          {/* The bento's hero tile: program, the week numeral, the week strip,
              and the one volt action. Everything else on the page is quieter. */}
          <motion.div variants={fadeUp} custom={0}>
            <div className="tile-lg p-5">

              <div className="flex items-start justify-between mb-4">
                <div>
                  <span className="eyebrow-mono">active program</span>
                  <h2 className="font-display text-2xl text-foreground leading-tight mt-1 lowercase">
                    {activeProgram?.name?.toLowerCase() || 'choose a program'}
                  </h2>
                  {activeProgram && (
                    <p className="text-[11px] text-muted-foreground mt-0.5 lowercase">
                      {getProgram(activeProgram.slug ?? '')?.tagline?.toLowerCase() ?? 'strength'}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  {protocolDays.done > 0 && (
                    <div
                      className="flex items-center gap-1 text-muted-foreground"
                      title={`morning protocol · ${protocolDays.done} of the last ${protocolDays.window} days`}
                    >
                      <Sun size={12} aria-hidden="true" />
                      <span className="stat-num text-[13px]">{protocolDays.done}/{protocolDays.window}</span>
                      <span className="sr-only">morning protocol, {protocolDays.done} of the last {protocolDays.window} days</span>
                    </div>
                  )}
                  {activeProgram && (
                    <div className="text-right">
                      <p className="stat-num text-[44px]">
                        {String(activeProgram.currentWeek).padStart(2, '0')}
                      </p>
                      <p className="eyebrow-mono">week</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Week strip — one pill per day, volt for done */}
              {activeProgram && registryProgram && training && (
                <div className="mb-4">
                  <div className="day-pills">
                    {scheduledDayNumbers(registryProgram, activeProgram.currentWeek).map(d => (
                      <span key={d} className={`day-pill ${zeusDoneDays.includes(d) ? 'on' : ''}`} />
                    ))}
                  </div>
                  <div className="flex justify-between mt-1.5 data-mono">
                    <span>sessions this week</span>
                    <span className="v">{training.done}/{training.prescribed}</span>
                  </div>
                </div>
              )}

              {!activeProgram && (
                <p className="text-sm text-muted-foreground leading-relaxed mb-4 lowercase">
                  nothing running yet. pick a path and start.
                </p>
              )}

              <div className="flex flex-col gap-2.5">
                <button
                  onClick={startSession}
                  className="pill-volt w-full flex items-center justify-center gap-2.5 py-3.5 text-sm lowercase transition-all"
                >
                  <PlayCircle size={16} strokeWidth={2} />
                  {activeProgram ? 'start session' : 'pick a path'}
                </button>
                {activeProgram && (
                  <div className="flex items-center justify-between mt-1">
                    <button
                      onClick={() => router.push(`/train/${activeProgram.slug}`)}
                      className="inline-flex items-center gap-1 eyebrow-mono hover:text-foreground transition-colors py-1"
                    >
                      the week <ChevronRight size={11} strokeWidth={2} />
                    </button>
                    <button
                      onClick={() => router.push('/build')}
                      className="inline-flex items-center gap-1 eyebrow-mono hover:text-foreground transition-colors py-1"
                    >
                      change program <ChevronRight size={11} strokeWidth={2} />
                    </button>
                  </div>
                )}
              </div>

              {/* The load lives with the program it came from (Andrew 2026-12-27). */}
              <WeekPulse compact inset />
            </div>
          </motion.div>

          {/* II. DAILY OBJECTIVES */}

          {/* III. DAD SCORE */}
        </motion.div>
      </main>

      <BottomNav />

      <UpgradeModal
        isOpen={showUpgrade}
        onClose={() => setShowUpgrade(false)}
      />
    </div>
  )
}
