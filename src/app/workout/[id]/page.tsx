'use client'

import { useState, useEffect } from 'react'
import { createClient } from '../../../utils/supabase/client'
import { useRouter, useParams } from 'next/navigation'
import { ChevronLeft } from 'lucide-react'
import ActiveSetRow from '../../../components/workout/ActiveSetRow'
import RestTimer from '../../../components/workout/RestTimer'
import WorkoutTimer from '../../../components/WorkoutTimer'
import ActiveSessionHeader from '../../../components/workout/ActiveSessionHeader'
import ExerciseCard from '../../../components/workout/ExerciseCard'
import WorkoutSummaryOverlay from '../../../components/workout/WorkoutSummaryOverlay'
import { createQuickStart, prepareExercises, setKey, summarizeSets, type Exercise, type Logs } from '../../../lib/quickStart'

type Workout = {
  id: string
  name: string
  exercises: Exercise[]
  player: Awaited<ReturnType<typeof createQuickStart>>
}

export default function ActiveWorkout() {
  const router = useRouter()
  const params = useParams()
  const supabase = createClient()
  
  const [workout, setWorkout] = useState<Workout | null>(null)
  const [loading, setLoading] = useState(true)
  const [logs, setLogs] = useState<Logs>({})
  const [timer, setTimer] = useState(0)
  const [timerRunning, setTimerRunning] = useState(false)
  const [showSummary, setShowSummary] = useState(false)
  const [showFinishConfirm, setShowFinishConfirm] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [hasSetError, setHasSetError] = useState(false)
  const [statusFailed, setStatusFailed] = useState(false)
  const [restTime, setRestTime] = useState(0)
  const [isGraceMode, setIsGraceMode] = useState(false)
  const [userId, setUserId] = useState('')
  const [historicalMaxes, setHistoricalMaxes] = useState<Record<string, number>>({})
  const { volume, newPRs } = summarizeSets(workout?.exercises ?? [], logs, historicalMaxes)

  // PERSISTENCE: Save state to localStorage
  useEffect(() => {
    if (!workout || showSummary) return
    const state = {
      logs,
      timer,
      timerRunning: timerRunning && !isGraceMode,
      isGraceMode,
      lastUpdated: Date.now()
    }
    try {
      localStorage.setItem(`workout-state-${workout.id}`, JSON.stringify(state))
    } catch {
      // Unavailable browser storage must not interrupt in-memory edits or retries.
    }
  }, [logs, timer, timerRunning, isGraceMode, workout, showSummary])

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined
    if (restTime > 0 && !isGraceMode) {
      interval = setInterval(() => {
        setRestTime((prev) => prev - 1)
      }, 1000)
    }
    return () => clearInterval(interval)
  }, [restTime, isGraceMode])

  useEffect(() => {
    let cancelled = false
    const fetchWorkout = async () => {
      const { data, error } = await supabase.from('workouts').select('*').eq('id', params?.id).single()
      if (error || !data) return
      const { data: { user } } = await supabase.auth.getUser()
      if (!user || cancelled) return
      const { data: allLogs } = await supabase.from('workout_logs')
        .select('workout_id, exercise_name, weight_lbs')
        .eq('user_id', user.id)
        .eq('completed', true)
      if (cancelled) return

      const maxes: Record<string, number> = {}
      for (const log of allLogs ?? []) {
        if (log.workout_id !== data.id && log.exercise_name && (log.weight_lbs || 0) > (maxes[log.exercise_name] || 0)) {
          maxes[log.exercise_name] = log.weight_lbs
        }
      }

      // Restore before setting workout, which enables the localStorage writer.
      let restored: Logs = {}
      let savedTimer = 0
      let savedGrace = false
      try {
        const saved = JSON.parse(localStorage.getItem(`workout-state-${data.id}`) || '{}')
        restored = saved.logs || {}
        savedTimer = saved.timer || 0
        savedGrace = !!saved.isGraceMode
      } catch {
        // Ignore unreadable local drafts.
      }
      const exercises = prepareExercises(data.exercises)
      const player = await createQuickStart(supabase, user.id, data.id, exercises, restored, setHasSetError)
      if (cancelled) return
      setHistoricalMaxes(maxes)
      setUserId(user.id)
      setTimer(savedTimer)
      setIsGraceMode(savedGrace)
      setTimerRunning(!savedGrace && Object.keys(restored).length > 0)
      setLogs(player.getLogs())
      setWorkout({ ...data, exercises, player })
    }
    fetchWorkout().catch(() => {
      if (!cancelled) setWorkout(null)
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [supabase, params?.id])

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined
    if (timerRunning && !isGraceMode) {
      interval = setInterval(() => {
        setTimer((prev) => prev + 1)
      }, 1000)
    }
    return () => clearInterval(interval)
  }, [timerRunning, isGraceMode])

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  const finishWorkout = async () => {
    if (!workout || finishing) return
    setFinishing(true)
    setStatusFailed(false)
    const result = await workout.player.finish()
    setLogs(workout.player.getLogs())
    setFinishing(false)
    if (result === 'status') setStatusFailed(true)
    if (result !== 'saved') return
    setShowFinishConfirm(false)
    setTimerRunning(false)
    setShowSummary(true)
  }

  const isExerciseComplete = (exercise: Exercise) =>
    Array.from({ length: exercise.sets }).every((_, i) => logs[setKey(exercise, i)]?.completed)

  const getProgress = () => {
    if (!workout) return 0
    let totalSets = 0
    let completedSets = 0
    for (const exercise of workout.exercises) {
      totalSets += exercise.sets
      for (let i = 0; i < exercise.sets; i++) {
        if (logs[setKey(exercise, i)]?.completed) {
          completedSets++
        }
      }
    }
    return totalSets > 0 ? (completedSets / totalSets) * 100 : 0
  }

  if (loading) return (
    <div className="flex h-screen items-center justify-center bg-background text-foreground font-sans">
      <div className="flex flex-col items-center gap-3">
        <div className="w-5 h-5 border border-brand border-t-transparent rounded-full animate-spin" />
        <p className="eyebrow-mono">loading</p>
      </div>
    </div>
  )

  if (!workout) return (
    <div className="p-6 text-center">
      <p role="alert">We couldn&apos;t load your workout. Check your connection and sign-in.</p>
      <button className="pill-quiet" onClick={() => window.location.reload()}>try again</button>
    </div>
  )

  const errorMessage = hasSetError
    ? "We couldn't save one or more sets. Your entries are here. Finish will try again."
    : statusFailed ? "We couldn't finish your workout. Your sets are saved. Please try again." : null

  return (
    <div className="min-h-screen bg-background text-foreground pb-28 font-sans">
      <header inert={showFinishConfirm || showSummary} className="sticky top-0 z-20 bg-surface-2 border-b border-border p-4 flex flex-wrap items-center justify-between">
        <button onClick={() => router.back()} className="p-2 -ml-2 text-muted-foreground hover:text-foreground">
          <ChevronLeft />
        </button>
        <div className="text-center">
          <h1 className="eyebrow-mono">live session</h1>
          <WorkoutTimer seconds={timer} formatTime={formatTime} />
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setShowFinishConfirm(true)} className="bg-brand text-brand-ink text-xs font-bold px-5 py-2.5 rounded-full transition-all">
            finish
          </button>
        </div>
        {errorMessage && <p role="alert" className="w-full pt-2 text-sm text-status-danger-ink">{errorMessage}</p>}
      </header>

      <div inert={showFinishConfirm || showSummary} className="p-4 space-y-6 max-w-md mx-auto">
        <ActiveSessionHeader 
          workoutName={workout?.name || 'Workout'} 
          duration={formatTime(timer)} 
          volume={volume}
          progress={getProgress()}
          isPaused={isGraceMode}
          onTogglePause={() => {
            setIsGraceMode(!isGraceMode)
            if (!isGraceMode) {
              setTimerRunning(false)
            } else {
              setTimerRunning(true)
            }
          }}
        />

        <RestTimer timeLeft={restTime} onSkip={() => setRestTime(0)} />

        {workout?.exercises.map((exercise) => (
          <ExerciseCard 
            key={exercise.id} 
            name={exercise.name} 
            target={exercise.target_reps}
            isCompleted={isExerciseComplete(exercise)}
          >
            {Array.from({ length: exercise.sets }).map((_, i) => {
              const key = setKey(exercise, i)
              const log = logs[key] || { weight: '', reps: '', completed: false }
              return (
                <ActiveSetRow
                  key={i}
                  index={i}
                  isDone={!!log.completed}
                  weight={log.weight}
                  reps={log.reps}
                  isPR={log.completed && newPRs.some(pr => pr.exercise === exercise.name && parseFloat(log.weight) >= pr.weight)}
                  onWeightChange={(val) => !isGraceMode && setLogs(workout.player.change(exercise, i, 'weight', val))}
                  onRepsChange={(val) => !isGraceMode && setLogs(workout.player.change(exercise, i, 'reps', val))}
                  onToggle={() => {
                    if (isGraceMode) return
                    const updated = workout.player.change(exercise, i)
                    setLogs(updated)
                    if (updated[key].completed) {
                      setRestTime(90)
                      setTimerRunning(true)
                    }
                  }}
                />
              )
            })}
          </ExerciseCard>
        ))}
      </div>

      {/* SUMMARY OVERLAY */}
      {showSummary && (
        <WorkoutSummaryOverlay
          workoutName={workout?.name || 'Workout'}
          totalVolume={volume}
          duration={formatTime(timer)}
          workoutId={workout?.id || ''}
          userId={userId}
          newPRs={newPRs}
          onReturn={() => router.push('/dashboard')}
        />
      )}

      {/* FINISH CONFIRM OVERLAY */}
      {showFinishConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-6" style={{ backdropFilter: 'none' }}>
          <div className="tile p-8 w-full max-w-sm text-center space-y-6">
            <h2 className="font-display text-3xl text-foreground">finish workout?</h2>
            <p className="text-sm text-muted-foreground">this will log your session and end the timer.</p>
            {errorMessage && <p role="alert" className="text-sm text-status-danger-ink">{errorMessage}</p>}
            <div className="flex flex-col gap-3">
              <button
                disabled={finishing}
                onClick={finishWorkout}
                className="w-full bg-brand text-brand-ink font-bold py-3.5 rounded-full text-sm transition-all"
              >
                {finishing ? 'saving…' : errorMessage ? 'try finishing again' : "yes, i'm done"}
              </button>
              <button
                disabled={finishing}
                onClick={() => { setShowFinishConfirm(false); setStatusFailed(false) }}
                className="w-full pill-quiet py-3.5 text-sm transition-all"
              >
                keep going
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
