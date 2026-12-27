'use client'

// ── The load ──────────────────────────────────────────────────────────────────
// Andrew 2026-11-30: "total weight lifted all time, total for current program,
// this week (current program week), and last session with a graph."
//
// All time is the one number that spans every program. Everything else is the
// active RUN only (created_at >= started_at): week numbers restart at 1 on
// every run, so an unscoped week read once showed him "week 8" from a program
// he left in October while he was in Power Dad week 2.
//
// The sums live in src/lib/analytics/tonnage.ts; this file only reads and draws.

import { useCallback, useEffect, useState } from 'react'
import { createClient } from '../utils/supabase/client'
import { useUser } from '../contexts/UserContext'
import { tonnageBoard, type TonnageBoard, type TonnageRow } from '../lib/analytics/tonnage'
import { getProgram } from '../lib/programs'
import { RUN_EPOCH } from '../lib/programs/run'
import { ColumnChart } from './charts/primitives'

const kilo = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)))
const full = (n: number) => Math.round(n).toLocaleString('en-US')
const DAY = ['', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

// PostgREST caps a response (1,000 rows on this project), so a lifetime of sets
// is read in pages. Without this the all-time number silently stops growing.
const PAGE = 1000
const MAX_PAGES = 50

/** `inset` draws it as the lower part of another card, with no tile of its own. */
export default function WeekPulse({ compact = false, inset = false }: { compact?: boolean; inset?: boolean }) {
  const [supabase] = useState(() => createClient())
  const { user } = useUser()
  const [loaded, setLoaded] = useState(false)
  const [board, setBoard] = useState<TonnageBoard | null>(null)
  const [programName, setProgramName] = useState<string | undefined>()
  const [currentWeek, setCurrentWeek] = useState<number | undefined>()

  const load = useCallback(async () => {
    if (!user) { setLoaded(true); return }
    const { data: prog } = await supabase.from('user_programs')
      .select('program_slug, started_at, current_week')
      .eq('user_id', user.id).eq('status', 'active').maybeSingle()
    const runStart = (prog?.started_at as string | undefined) ?? RUN_EPOCH
    const week = typeof prog?.current_week === 'number' ? prog.current_week : undefined

    // Every program, every run: weight, reps and time only.
    const allRows: TonnageRow[] = []
    for (let p = 0; p < MAX_PAGES; p++) {
      const { data } = await supabase.from('ares_session_logs')
        .select('weight_lbs, reps, completed, log_type, created_at')
        .eq('user_id', user.id).eq('log_type', 'strength_set').eq('completed', true)
        .order('created_at', { ascending: true })
        .range(p * PAGE, p * PAGE + PAGE - 1)
      if (!data?.length) break
      allRows.push(...(data as TonnageRow[]))
      if (data.length < PAGE) break
    }

    // This run only, with its own week and day numbers.
    const runRows: TonnageRow[] = []
    for (let p = 0; p < MAX_PAGES; p++) {
      const { data } = await supabase.from('ares_session_logs')
        .select('weight_lbs, reps, completed, log_type, week_number, day_number, created_at')
        .eq('user_id', user.id).eq('log_type', 'strength_set').eq('completed', true)
        .gte('created_at', runStart)
        .order('created_at', { ascending: true })
        .range(p * PAGE, p * PAGE + PAGE - 1)
      if (!data?.length) break
      runRows.push(...(data as TonnageRow[]))
      if (data.length < PAGE) break
    }

    setBoard(tonnageBoard(allRows, runRows, week))
    setProgramName(prog?.program_slug ? getProgram(prog.program_slug)?.name : undefined)
    setCurrentWeek(week)
    setLoaded(true)
  }, [user, supabase])

  useEffect(() => { load() }, [load])

  return (
    <WeekPulseView
      loaded={loaded} board={board} compact={compact} inset={inset}
      programName={programName} currentWeek={currentWeek}
    />
  )
}

/** Pure render, so the proof harness can drive it outside the auth wall. */
export function WeekPulseView({
  loaded, board, compact = false, inset = false, programName, currentWeek,
}: {
  loaded: boolean
  board: TonnageBoard | null
  compact?: boolean
  inset?: boolean
  programName?: string
  currentWeek?: number
}) {
  const frame = inset ? 'mt-5 pt-5 border-t border-border' : `tile ${compact ? 'p-4' : 'p-5'}`
  if (!loaded) return <div className={frame}><div className="skeleton h-28" /></div>
  if (!board || board.allTimeSets === 0) return null

  const sessions = board.runSessions.slice(-10)
  const last = board.lastSession
  const lastInRun = last != null && sessions.length > 0 && sessions[sessions.length - 1].key === last.key

  // FOR-439 M7: on a phone the three 30px numbers ran together ("185.2k38.5k4.8k").
  // Under 420px they sit 2 + 1 with short labels; wider, three across as before.
  const cells: { label: string; short: string; value: number; sets: number }[] = [
    { label: (programName ?? 'this program').toLowerCase(), short: (programName ?? 'program').toLowerCase().split(/\s+/)[0], value: board.program, sets: board.programSets },
    { label: currentWeek != null ? `week ${currentWeek}` : 'this week', short: currentWeek != null ? `wk ${currentWeek}` : 'week', value: board.thisWeek, sets: board.thisWeekSets },
    { label: 'last session', short: 'last', value: last?.tonnage ?? 0, sets: last?.sets ?? 0 },
  ]

  return (
    <div className={frame}>
      <p className="eyebrow-mono mb-3">the load · lb lifted</p>

      <div className="flex items-baseline gap-2">
        <span className={`stat-num ${compact ? 'text-[44px]' : 'text-[72px]'}`}>{full(board.allTime)}</span>
      </div>
      <p className="eyebrow-mono mt-2">all time · {board.allTimeSets.toLocaleString('en-US')} sets</p>

      <div className="grid grid-cols-2 min-[420px]:grid-cols-3 gap-x-3 gap-y-4 mt-5">
        {cells.map(c => (
          <div key={c.label} className="min-w-0">
            <p className="eyebrow-mono eyebrow-mono-sm truncate"><span className="min-[420px]:hidden">{c.short}</span><span className="hidden min-[420px]:inline">{c.label}</span></p>
            <p className="stat-num text-[30px] mt-1">{kilo(c.value)}</p>
            <p className="eyebrow-mono eyebrow-mono-sm mt-1">{c.sets} {c.sets === 1 ? 'set' : 'sets'}</p>
          </div>
        ))}
      </div>

      {sessions.length > 0 && (
        <div className="mt-5">
          <p className="eyebrow-mono eyebrow-mono-sm mb-2">
            {programName ? programName.toLowerCase() : 'this program'} · by session
          </p>
          <ColumnChart
            height={compact ? 96 : 120}
            data={sessions.map(s => ({
              label: s.day != null ? DAY[s.day] ?? `d${s.day}` : '',
              value: s.tonnage,
              sub: `wk ${s.week ?? '-'} · day ${s.day ?? '-'} · ${full(s.tonnage)} lb · ${s.sets} sets`,
            }))}
            format={kilo}
            highlight={lastInRun ? sessions.length - 1 : undefined}
            ariaLabel={`Pounds lifted per session over the last ${sessions.length} sessions of this program`}
          />
        </div>
      )}
    </div>
  )
}
