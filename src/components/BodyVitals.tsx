'use client'

import { useEffect, useState } from 'react'
import { createClient } from '../utils/supabase/client'
import { useUser } from '../contexts/UserContext'
import { Dumbbell, Flame, ChevronRight, AlertTriangle, CheckCircle } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { readTrainedDays, trainedThisWeek, weekStreak } from '../lib/rest'
import CircularProgress from './ui/CircularProgress'
import { useCountUp } from '../hooks/useCountUp'
import { motion } from 'framer-motion'
import { fadeUp } from './ui/motion'

const DEFAULT_WEEKLY_TARGET = 4

export default function BodyVitals() {
  const supabase = createClient()
  const { user, loading: userLoading } = useUser()
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [sessionsThisWeek, setSessionsThisWeek] = useState(0)
  const [streak, setStreak] = useState(0)
  /** The days did not load: say so, never show a 0 he did not earn. */
  const [failed, setFailed] = useState(false)
  const [weeklyTarget, setWeeklyTarget] = useState(DEFAULT_WEEKLY_TARGET)
  const [workoutId, setWorkoutId] = useState<string | null>(null)

  useEffect(() => {
    if (userLoading) return
    const load = async () => {
      if (!user) { setLoading(false); return }

      // Try to pull weekly target from user profile
      const { data: profile } = await supabase
        .from('user_profiles')
        .select('program_data')
        .eq('id', user.id)
        .maybeSingle()
      if (profile?.program_data?.frequency) {
        setWeeklyTarget(profile.program_data.frequency)
      }

      const { data: workouts } = await supabase
        .from('workouts')
        .select('id')
        .eq('user_id', user.id)
        .order('created_at', { ascending: true })
        .limit(1)
      if (workouts && workouts.length > 0) setWorkoutId(workouts[0].id)

      // The same days feed the week's count and the streak.
      const days = await readTrainedDays(supabase, user.id)
      setFailed(days === null)
      if (days) {
        setSessionsThisWeek(trainedThisWeek(days, new Date()))
        setStreak(weekStreak(days, new Date()))
      }

      setLoading(false)
    }
    load()
  }, [user, userLoading])

  const onTrack = sessionsThisWeek >= Math.floor(weeklyTarget * 0.5)
  const crushing = sessionsThisWeek >= weeklyTarget

  const streakDisplay = useCountUp(streak)
  const sessionsDisplay = useCountUp(sessionsThisWeek)

  // Full at four weeks, a month of them.
  const streakPercent = Math.min((streak / 4) * 100, 100)
  const sessionsPercent = Math.min((sessionsThisWeek / weeklyTarget) * 100, 100)

  if (loading) {
    return (
      <div className="bg-card rounded-xl p-5 border border-border">
        <div className="h-3 bg-muted rounded w-1/2 mb-3" />
        <div className="h-7 bg-muted rounded w-1/3" />
      </div>
    )
  }

  return (
    <motion.div
      variants={fadeUp}
      initial="hidden"
      animate="visible"
      className="tile rounded-xl p-5 cursor-pointer group transition-all duration-300 hover:border-brand/25"
      onClick={() => router.push(workoutId ? `/workout/${workoutId}` : '/train')}
    >
      <div className="flex items-center justify-between mb-5">
        <div className="flex items-center gap-2.5">
          <div className="p-1.5 bg-brand/10 rounded-lg text-brand">
            <Dumbbell size={16} strokeWidth={1.5} />
          </div>
          <h3 className="font-medium text-sm font-display tracking-[0.06em]">Body Vitals</h3>
        </div>
        <ChevronRight size={14} className="text-muted-foreground group-hover:text-foreground transition-colors" />
      </div>

      <div className="flex items-center justify-around mb-4 py-2">
        <div className="flex flex-col items-center gap-2">
          <CircularProgress
            value={streakPercent}
            size={80}
            strokeWidth={6}
            color="hsl(16 80% 54%)"
            trackColor="hsl(240 5% 16%)"
            label={failed ? '–' : `${streakDisplay}`}
            sublabel={streak === 1 ? 'week' : 'weeks'}
          />
          <div className="flex items-center gap-1 text-muted-foreground">
            <Flame size={10} strokeWidth={1.5} />
            <span className="text-[9px] lowercase font-medium font-display">Streak</span>
          </div>
        </div>

        <div className="w-px h-16 bg-border" />

        <div className="flex flex-col items-center gap-2">
          <CircularProgress
            value={sessionsPercent}
            size={80}
            strokeWidth={6}
            color={crushing ? 'hsl(142 76% 36%)' : onTrack ? 'hsl(48 96% 53%)' : 'hsl(16 80% 54%)'}
            trackColor="hsl(240 5% 16%)"
            label={failed ? '–' : `${sessionsDisplay}/${weeklyTarget}`}
            sublabel="sessions"
          />
          <div className="flex items-center gap-1 text-muted-foreground">
            <Dumbbell size={10} strokeWidth={1.5} />
            <span className="text-[9px] lowercase font-medium font-display">This Week</span>
          </div>
        </div>
      </div>

      {failed ? (
        <p className="p-3 text-xs text-status-danger-ink" role="status">Could not load your week. Open this page again.</p>
      ) : crushing ? (
        <div className="p-3 bg-status-good-fill/10 border border-status-good-fill/30 rounded-lg flex items-center gap-2.5">
          <CheckCircle size={12} className="text-status-good-ink shrink-0" />
          <p className="text-xs text-status-good-ink lowercase font-medium">
            Weekly target hit.
          </p>
        </div>
      ) : onTrack ? (
        <div className="p-3 bg-status-danger-fill/8 border border-status-danger-fill/20 rounded-lg flex items-center gap-2.5">
          <Flame size={12} className="text-status-danger-ink shrink-0" />
          <p className="text-xs text-status-danger-ink lowercase font-medium">
            {weeklyTarget - sessionsThisWeek} session{weeklyTarget - sessionsThisWeek !== 1 ? 's' : ''} to go.
          </p>
        </div>
      ) : sessionsThisWeek === 0 ? (
        <div className="p-3 bg-brand/8 border border-brand/20 rounded-lg flex items-center gap-2.5">
          <Dumbbell size={12} className="text-brand shrink-0" />
          <p className="text-xs text-brand lowercase font-medium">
            The iron waits. No sessions yet this week.
          </p>
        </div>
      ) : (
        <div className="p-3 bg-status-danger-fill/8 border border-status-danger-fill/20 rounded-lg flex items-center gap-2.5">
          <AlertTriangle size={12} className="text-status-danger-ink shrink-0" />
          <p className="text-xs text-status-danger-ink lowercase font-medium">
            Behind on the week.
          </p>
        </div>
      )}
    </motion.div>
  )
}
