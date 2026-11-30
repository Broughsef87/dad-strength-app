// ── Max trend ─────────────────────────────────────────────────────────────────
// Andrew 2026-11-30: "a trend chart showing my maxes over time ... with a drop
// down to select which lift. Big 3, snatch, clean, jerk and push press."
//
// Two series per lift, all time (every program, every run):
//   · estimated: the best Epley e1RM of each training day, from logged sets of
//     the lift itself. Variations (pause, tempo, hang, complexes) are left out
//     on purpose: a pause squat reads lighter than a back squat, and putting
//     it on the same line would draw a fake dip.
//   · recorded: the max he entered or tested, from user_max_history, drawn as
//     a step. Jerk and push press have no max of their own in the app, so
//     they show the estimate only.
// Pure: rows in, points out, pinned by scripts/checks/max-trend.mjs.

import { e1rm, canonicalLiftName } from './training'

export type TrendLift = 'back_squat' | 'bench' | 'deadlift' | 'snatch' | 'clean' | 'jerk' | 'push_press'

export const TREND_LIFTS: { key: TrendLift; label: string; maxKey: string | null; names: string[] }[] = [
  { key: 'back_squat', label: 'back squat', maxKey: 'back_squat', names: ['back squat'] },
  { key: 'bench', label: 'bench', maxKey: 'bench', names: ['bench press'] },
  { key: 'deadlift', label: 'deadlift', maxKey: 'deadlift', names: ['deadlift'] },
  { key: 'snatch', label: 'snatch', maxKey: 'snatch', names: ['snatch'] },
  // The clean max is stored as the clean & jerk; the clean is what limits it.
  { key: 'clean', label: 'clean', maxKey: 'clean_jerk', names: ['clean', 'power clean', 'squat clean'] },
  { key: 'jerk', label: 'jerk', maxKey: null, names: ['jerk', 'split jerk', 'push jerk', 'power jerk', 'jerk from rack', 'jerk from blocks'] },
  { key: 'push_press', label: 'push press', maxKey: null, names: ['push press'] },
]

export interface MaxSetRow {
  block_name: string | null
  weight_lbs?: number | string | null
  reps?: number | string | null
  completed?: boolean | null
  log_type?: string | null
  lights?: number | null
  created_at: string
}

export interface MaxHistoryRow { lift_key: string; value_lbs: number | string; recorded_at: string }

export interface TrendPt { at: string; value: number; detail?: string }

const norm = (s: string) => canonicalLiftName(s).toLowerCase().replace(/\s+/g, ' ').trim()

/** Which trend lift a logged block feeds, or null. Exact names only. */
export function trendLiftFor(blockName: string | null | undefined): TrendLift | null {
  if (!blockName) return null
  const n = norm(blockName)
  for (const l of TREND_LIFTS) if (l.names.includes(n)) return l.key
  return null
}

/** Best e1RM per calendar day (UTC date of the set), oldest first. */
export function estimatedSeries(rows: MaxSetRow[], lift: TrendLift): TrendPt[] {
  const byDay = new Map<string, TrendPt>()
  for (const r of rows) {
    if (r.log_type != null && r.log_type !== 'strength_set') continue
    if (r.completed === false) continue
    if (r.lights === 0) continue                     // a missed classic lift is not a lift
    if (trendLiftFor(r.block_name) !== lift) continue
    const raw = e1rm(r.weight_lbs, r.reps)
    if (raw == null) continue
    const est = Math.round(raw)                      // whole pounds on a chart
    const day = r.created_at.slice(0, 10)
    const cur = byDay.get(day)
    if (!cur || est > cur.value) {
      byDay.set(day, { at: day, value: est, detail: `${Number(r.weight_lbs)} × ${Number(r.reps)}` })
    }
  }
  return [...byDay.values()].sort((a, b) => a.at.localeCompare(b.at))
}

/** Recorded maxes for the lift, oldest first. */
export function recordedSeries(history: MaxHistoryRow[], lift: TrendLift): TrendPt[] {
  const key = TREND_LIFTS.find(l => l.key === lift)?.maxKey
  if (!key) return []
  return history
    .filter(h => h.lift_key === key && Number(h.value_lbs) > 0)
    .map(h => ({ at: h.recorded_at.slice(0, 10), value: Number(h.value_lbs) }))
    .sort((a, b) => a.at.localeCompare(b.at))
}
