// ── The knee gate on Power Dad's Thursday sprint ladder (FOR-359) ────────────
//
// The ladder used to climb on weeks of exposure alone. The only knee control
// was a note on the card and the manual "restart jump ramp" button, which is a
// guard that depends on someone remembering. Now the athlete taps a 0-10 knee
// score on Thursday and again the next morning, and the scores move the ladder:
//
//   * a score above 5 drops the ladder one level (never below level 1);
//   * two scores above 3 while on a level hold the ladder at that level, even
//     after its weeks of exposure are up;
//   * a hold lifts after two clean weeks in a row (at least one score logged,
//     every score 3 or under). A week with no score breaks the run. [Blaine's call: the ticket gave no release rule,
//     and a hold that never lifts would pin the athlete at a level forever.]
//
// A week's scores move the ladder from the FOLLOWING week. Nothing already
// prescribed is ever re-prescribed, the same rule as the ramp restart.
// No scores at all reproduces the plain exposure ladder exactly.

/** Thursday's score and the next morning's, keyed by absolute program week. */
export type KneeScores = Record<number, { thu?: number; fri?: number }>

export type SprintLevel = 1 | 2 | 3 | 4

/** The exposure week each level starts at on an ungated ladder. The one copy. */
export const SPRINT_LEVELS: ReadonlyArray<{ from: number; level: SprintLevel }> = [
  { from: 1, level: 1 },
  { from: 9, level: 2 },
  { from: 18, level: 3 },
  { from: 27, level: 4 },
]

/** Weeks of exposure a level runs before the next one, derived from SPRINT_LEVELS. */
const levelWeeks = (level: 1 | 2 | 3): number =>
  SPRINT_LEVELS[level].from - SPRINT_LEVELS[level - 1].from

export const HOLD_ABOVE = 3
export const DROP_ABOVE = 5

const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 10

export function weekScores(scores: KneeScores | undefined, week: number): number[] {
  const w = scores?.[week]
  if (!w) return []
  return [w.thu, w.fri].filter(valid)
}

export interface GateState {
  level: SprintLevel
  /** Two or more scores above 3 on this level, not yet cleared. */
  held: boolean
  /** The week a drop last happened, if the latest change was a drop. */
  droppedAt: number | null
}

/**
 * Where the ladder stands for `weekNumber`. `from` is the week the ramp last
 * (re)started. Scores from weeks before `from` belong to an earlier ramp and
 * are ignored.
 */
export function gatedSprintState(weekNumber: number, from = 1, scores?: KneeScores): GateState {
  const start = Math.max(1, from)
  let level: SprintLevel = 1
  let weeksAtLevel = 0
  let highs = 0
  let cleanRun = 0
  let droppedAt: number | null = null

  for (let w = start; w < weekNumber; w++) {
    weeksAtLevel++
    const s = weekScores(scores, w)
    if (s.some((n) => n > DROP_ABOVE)) {
      level = Math.max(1, level - 1) as SprintLevel
      weeksAtLevel = 0
      highs = 0
      cleanRun = 0
      droppedAt = w + 1
      continue
    }
    const over = s.filter((n) => n > HOLD_ABOVE).length
    highs += over
    // An unlogged week breaks the clean run: "two clean weeks in a row" means
    // two logged, consecutive weeks, so a gap never releases a hold (Codex
    // PR #121 r1, P1). That includes a deload or test week, which logs nothing.
    if (over > 0 || s.length === 0) cleanRun = 0
    else cleanRun++
    if (highs >= 2 && cleanRun >= 2) { highs = 0; cleanRun = 0 }

    if (level < 4 && weeksAtLevel >= levelWeeks(level as 1 | 2 | 3) && highs < 2) {
      level = (level + 1) as SprintLevel
      weeksAtLevel = 0
      highs = 0
      cleanRun = 0
      droppedAt = null
    }
  }
  return { level, held: highs >= 2, droppedAt }
}

export const gatedSprintLevel = (weekNumber: number, from = 1, scores?: KneeScores): SprintLevel =>
  gatedSprintState(weekNumber, from, scores).level

/** Read preferences.knee_scores defensively: anything malformed is dropped. */
export function parseKneeScores(raw: unknown): KneeScores {
  const out: KneeScores = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const week = Number(k)
    if (!Number.isInteger(week) || week < 1 || !v || typeof v !== 'object') continue
    const { thu, fri } = v as { thu?: unknown; fri?: unknown }
    const entry: { thu?: number; fri?: number } = {}
    if (valid(thu)) entry.thu = thu
    if (valid(fri)) entry.fri = fri
    if (entry.thu != null || entry.fri != null) out[week] = entry
  }
  return out
}
