// ── Tonnage board ─────────────────────────────────────────────────────────────
// Andrew 2026-11-30: "total weight lifted all time, total for current program,
// this week (current program week), and last session with a graph."
//
// Four sums of weight × reps over completed strength sets, plus one column per
// session of the current run. Pure: rows in, numbers out, so the check in
// scripts/checks/tonnage-board.mjs drives it without a database.
//
// Run scope: "this program" and "this week" count only rows created on or after
// the active run's started_at. Week numbers restart at 1 on every run, so a
// week filter without the run bound mixes programs (the bug this replaced).

export interface TonnageRow {
  weight_lbs?: number | string | null
  reps?: number | string | null
  completed?: boolean | null
  log_type?: string | null
  week_number?: number | string | null
  day_number?: number | string | null
  created_at: string
}

export interface SessionTon {
  key: string
  week: number | null
  day: number | null
  at: string        // first set's created_at
  tonnage: number
  sets: number
}

export interface TonnageBoard {
  allTime: number
  allTimeSets: number
  program: number
  programSets: number
  thisWeek: number
  thisWeekSets: number
  lastSession: SessionTon | null
  /** Sessions of the current run, oldest first. */
  runSessions: SessionTon[]
}

const toNum = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN
  return Number.isFinite(n) ? n : null
}

/** A set counts if it is a completed strength set with real weight and reps. */
function setTonnage(r: TonnageRow): number | null {
  if (r.log_type != null && r.log_type !== 'strength_set') return null
  if (r.completed === false) return null
  const lb = toNum(r.weight_lbs)
  const reps = toNum(r.reps)
  if (lb == null || reps == null || lb <= 0 || reps <= 0) return null
  // A corrupt numeric must not become the headline (same bound as weeklyLoad).
  if (lb > 5000 || reps > 100) return null
  return lb * reps
}

/**
 * `allRows`: every completed strength set the user has ever logged (any run,
 * any program) — only weight, reps and created_at are read from them.
 * `runRows`: the active run's rows (created_at >= started_at), with week/day.
 */
export function tonnageBoard(
  allRows: TonnageRow[],
  runRows: TonnageRow[],
  currentWeek: number | null | undefined,
): TonnageBoard {
  let allTime = 0, allTimeSets = 0
  // Before this run there is no run-relative week/day to group by, so earlier
  // sessions group by calendar day. Only used when the run has no sessions yet.
  const byDay = new Map<string, SessionTon>()
  for (const r of allRows) {
    const t = setTonnage(r)
    if (t == null || !Number.isFinite(Date.parse(r.created_at))) continue
    allTime += t; allTimeSets++
    const key = 'day:' + r.created_at.slice(0, 10)
    const s = byDay.get(key) ?? { key, week: null, day: null, at: r.created_at, tonnage: 0, sets: 0 }
    s.tonnage += t; s.sets++
    if (Date.parse(r.created_at) < Date.parse(s.at)) s.at = r.created_at
    byDay.set(key, s)
  }

  let program = 0, programSets = 0, thisWeek = 0, thisWeekSets = 0
  const sessions = new Map<string, SessionTon>()
  for (const r of runRows) {
    const t = setTonnage(r)
    if (t == null || !Number.isFinite(Date.parse(r.created_at))) continue
    const week = toNum(r.week_number)
    const day = toNum(r.day_number)
    program += t; programSets++
    if (currentWeek != null && week === currentWeek) { thisWeek += t; thisWeekSets++ }
    const key = `wk${week ?? '-'}:d${day ?? '-'}`
    const s = sessions.get(key) ?? { key, week, day, at: r.created_at, tonnage: 0, sets: 0 }
    s.tonnage += t; s.sets++
    if (Date.parse(r.created_at) < Date.parse(s.at)) s.at = r.created_at
    sessions.set(key, s)
  }

  const byTime = (a: SessionTon, b: SessionTon) => Date.parse(a.at) - Date.parse(b.at)
  const runSessions = [...sessions.values()].sort(byTime)
  const before = [...byDay.values()].sort(byTime)
  return {
    allTime, allTimeSets, program, programSets, thisWeek, thisWeekSets,
    lastSession: runSessions.length ? runSessions[runSessions.length - 1]
      : before.length ? before[before.length - 1] : null,
    runSessions,
  }
}
