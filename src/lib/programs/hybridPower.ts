import { targetRpeFor } from './rpeChart'
import { MAX_ADJ } from './autoreg'
import {
  BuildDayOpts,
  DayPlan,
  LiftPrescription,
  OutsideSession,
  ProgramConfig,
  Prescription,
  resolveWeight,
} from './types'
import { exposureWeek } from './prep'
import { withoutSetPlan } from './setPlan'

// ═══════════════════════════════════════════════════════════════════════════════
// POWER DAD — knees first, athlete first (FOR-358, Andrew 2026-11-23)
//
// The old Power Dad was a strong lifter's program: three squat days, four to
// five jump exposures a week, sprints on Tuesday, a heavy deadlift on Saturday.
// It tore his knees up. The goal now is a faster, leaner, more powerful athlete
// (rugby or hockey next year, 235 lb cutting to 205-210), so the week trades
// grinding for positions, speed and variety:
//
//   · 5 days: Mon / Wed / Fri / Sat gym, Thu sprint-return + engine.
//     Tue and Sun off. "6 is just too much to reliably get done."
//   · One back squat day and one front squat day, both MODERATE. The back
//     squat runs 73-81% (Andrew 2026-11-29: +5 points) under an 81% ceiling,
//     the front squat 66-76% under 76%. Both ceilings hold after autoreg, so no
//     run of easy weeks can walk a squat back into the range that hurt him.
//   · The classic lifts, one movement per block (Andrew 2026-11-29): snatch
//     is hang snatch triples, then power snatch doubles, then heavy singles;
//     clean is a clean pull + hang power + power clean complex, then clean
//     pull + power clean, then heavy power clean singles. Both key off the
//     FULL-lift maxes and keep the classic floors (a complex floors at 65%).
//     No jerks.
//   · Bench twice (heavy Mon, close-grip Sat). Overhead stays a priority:
//     push press Wed, strict press Sat.
//   · No box, depth, broad or trap-bar jumps on the gym days, no speed box
//     squats, no split squats or lunges. Jumping and sprinting come back on
//     THURSDAY, on a four-level ladder that runs over about nine months of
//     exposure and carries across macros (see thursdaySession).
//   · ONE VARIATION PER BLOCK (Andrew 2026-11-29, replacing the weekly
//     rotation): each main lift runs one variation through Build, another
//     through Strength, and the lift itself in Peak (tempo, pause, Spoto,
//     1¼ reps, Z-press...). Monday's accessories change once a block; the
//     other accessories stay put all macro. A variation's weight discount is its
//     `offsets` entry (only the Z-press keeps one), so the percent on the card
//     is honest for the movement on the card.
//   · A block is a FAMILY (slot id + block), so autoreg follows the lift
//     through its block and starts over when the block changes.
//
// 13-week macro: Build W1-4 · Strength W5-8 · Peak W9-11 · deload W12 · test
// W13 (power clean, bench, strict press; squats to a 3RM, optional). Every gym
// day caps at 6 blocks. All loads are computed here — deterministic, never AI.
// ═══════════════════════════════════════════════════════════════════════════════

interface MacroPos {
  weekInMacro: number // 1-13
  meso: number        // 1-3 (week 13 reports meso 3)
  weekInMeso: number  // 1-4
  isDeload: boolean   // week 12
  isTest: boolean     // week 13
}

function macroPos(weekNumber: number): MacroPos {
  const weekInMacro = ((weekNumber - 1) % 13) + 1
  const isTest = weekInMacro === 13
  const meso = isTest ? 3 : Math.ceil(weekInMacro / 4)
  const weekInMeso = isTest ? 4 : ((weekInMacro - 1) % 4) + 1
  return { weekInMacro, meso, weekInMeso, isDeload: weekInMacro === 12, isTest }
}

type Four<T> = [T, T, T, T]

/** One movement for all four weeks of a block. */
function same(name: string): Four<string> { return [name, name, name, name] }

// A slot definition: per-week variation names (indexed by weekInMeso), the
// variation's discount, and a percent ramp:
//   pct(week) = pctStart + pctStep * (weekInMeso - 1) + offsets[week] + autoreg
interface SlotMeso {
  names: Four<string>
  sets: number
  reps: number
  pctStart: number
  pctStep: number
  /**
   * The variation's discount, per week, in percent of the max. A pause squat
   * is not a back squat: the same 72% that is honest on week 1 grinds on a
   * 2-second pause. Zero (or absent) is the base lift.
   */
  offsets?: Four<number>
  /** One entry per set when the sets differ (a climb). `sets` must equal its length. */
  sequence?: Array<{ reps: number; pctStart: number; pctStep: number }>
  /** Lights lifts only. Strength slots read their target off the chart (`chart` below). */
  targetRpe?: number
  note?: string
}

/**
 * Strength work reads its target RPE off the %-by-reps chart (rpeChart.ts,
 * FOR-344), exactly as Platform Dad does: `share` is the lift's own max as a
 * share of the max its percent is written against (1 when it IS that max),
 * `repScale` the calibration for a lift that runs out of reps sooner (the
 * press, FOR-351). The classic lifts are rated by lights and keep the meso
 * number.
 */
interface ChartRpe { share: number; repScale?: number }

/**
 * What a variation adds to the effort of the load (Andrew 2026-11-30: "while
 * they're light they do have a 3 second tempo lower which makes it more like
 * rpe6/7"). The load still comes off the parent max and the chart reads that
 * load; the variation then adds its own cost on top, so a tempo deadlift at 65%
 * (chart RPE 5) is rated 6.5. Bumps add: a close-grip pause bench is both
 * close-grip and paused. Capped at 10. The Olympic lifts are rated by lights
 * and never reach this.
 */
const VARIATION_RPE: Array<[RegExp, number]> = [
  [/tempo|3s (down|lower)/i, 1.5],
  [/1¼|1 1\/4/, 1.5],
  [/pause/i, 1],
  [/z-press/i, 1],
  [/spoto/i, 0.5],
  [/pendlay/i, 0.5],
  [/close-grip/i, 0.5],
]
export function variationRpeBump(name: string): number {
  return VARIATION_RPE.reduce((s, [re, b]) => (re.test(name) ? s + b : s), 0)
}

/**
 * THE MODERATE CEILING (Andrew's knees). Applied after autoreg, so feedback can
 * lower a squat but never lift it past this.
 */
const SQUAT_CEILING = 76
// Andrew 2026-11-29: back squat +5 points, and its ceiling with it so the
// increase isn't clipped. The front squat keeps 76.
const BACK_SQUAT_CEILING = 81

const CHART: ChartRpe = { share: 1 }
// FOR-351: the strict press runs out of reps sooner than the chart (Platform Dad's calibration).
const PRESS_CHART: ChartRpe = { share: 1, repScale: 0.85 }
// A push press max runs about 90% of the clean & jerk (Platform Dad, FOR-344).
const PUSH_PRESS_CHART: ChartRpe = { share: 0.9 }

const MESO_TARGET_RPE: Record<number, number> = { 1: 7, 2: 8, 3: 8 }

// Classic-lift percent floors. A light single or double of a snatch or clean
// trains nothing, so:
//   • the full lift ("Snatch", "Clean", anything from blocks): singles 85%, doubles 80%
//   • any other variation at ≤2 reps: 75%
//   • power / hang triples: 65%
// A backstop: the tables are authored above it, and it stops autoreg ever
// dropping a classic set below its floor.
function classicFloor(name: string, reps: number): number {
  const n = name.trim().toLowerCase()
  // A complex is only as heavy as its hardest movement allows (Andrew's
  // clean pull + hang power + power, 2026-11-29): the power-and-hang floor.
  if (n.includes(' + ')) return 65
  const isFullLift = n === 'snatch' || n === 'clean' || n === 'clean & jerk' || /block/.test(n)
  // Andrew's rule (FOR-335): no single on a full classic lift below 85%.
  // Power singles off the full max (Friday's Power Clean) are exempt, as on
  // Platform Dad: 85% of the clean is over a power clean max.
  if (isFullLift && reps === 1) return 85
  if (isFullLift && reps <= 2) return 80
  if (reps <= 2) return 75
  if (/power|hang/.test(n)) return 65
  return 70
}

const OLY_MAX_KEYS = new Set(['snatch', 'clean_jerk'])

function isClassicLiftSlot(slot: string, maxKey: string): boolean {
  if (!OLY_MAX_KEYS.has(maxKey)) return false
  return !slot.includes('pull') && !slot.includes('press')
}

function liftFromSlot(
  slot: string,
  def: SlotMeso,
  weekInMeso: number,
  maxKey: string,
  maxes: Record<string, number>,
  meso: number,
  adjustments: Record<string, number>,
  opts: { ceiling?: number; chart?: ChartRpe; overrides?: Partial<LiftPrescription> } = {},
): LiftPrescription {
  if (def.sequence && def.sequence.length !== def.sets) {
    throw new Error(`${slot}: sets is ${def.sets} and the sequence holds ${def.sequence.length} — a sequence's set count is its own length`)
  }
  const rawAdj = adjustments[slot] ?? 0
  const adj = Math.max(-MAX_ADJ, Math.min(MAX_ADJ, rawAdj))
  const name = def.names[weekInMeso - 1]
  const offset = def.offsets?.[weekInMeso - 1] ?? 0
  const atWeek = (pctStart: number, pctStep: number, reps: number, a = adj) => {
    let pct = Math.round((pctStart + pctStep * (weekInMeso - 1) + offset + a) * 2) / 2
    if (pct > 0 && isClassicLiftSlot(slot, maxKey)) {
      const floor = classicFloor(name, reps)
      if (pct < floor) pct = floor
    }
    if (opts.ceiling != null && pct > opts.ceiling) pct = opts.ceiling
    return pct
  }
  const percent = atWeek(def.pctStart, def.pctStep, def.reps)
  const setPlan = def.sequence?.map((step) => {
    const stepPct = atWeek(step.pctStart, step.pctStep, step.reps)
    return { reps: step.reps, percent: stepPct, targetWeightLbs: resolveWeight(stepPct, maxKey, maxes) }
  })
  const headReps = setPlan ? setPlan[0].reps : def.reps
  const headPct = setPlan ? setPlan[0].percent : percent
  // The badge says what autoreg actually moved the card by. With a ceiling or a
  // floor in the way that is less than the stored number, and the badge must
  // not claim a change the card does not show.
  const shownAdj = adj !== 0 ? headPct - atWeek(def.sequence?.[0].pctStart ?? def.pctStart, def.sequence?.[0].pctStep ?? def.pctStep, headReps, 0) : 0
  return {
    kind: 'lift',
    slot,
    // Same lift across the block's weekly variations; a new block is a new
    // lift (different reps, different table), so the carry resets there as it
    // always has.
    family: `${slot}:m${meso}`,
    name,
    sets: def.sets,
    reps: headReps,
    percent: headPct,
    maxKey,
    targetWeightLbs: resolveWeight(headPct, maxKey, maxes),
    setPlan,
    targetRpe: opts.chart
      ? Math.min(10, targetRpeFor(headPct / opts.chart.share, headReps, opts.chart.repScale) + variationRpeBump(name))
      : def.targetRpe ?? MESO_TARGET_RPE[meso] ?? 8,
    appliedAdjustmentPct: shownAdj !== 0 ? shownAdj : undefined,
    note: def.note,
    ...opts.overrides,
  }
}

/**
 * Accessories that load the spine or the hamstrings eccentrically never go to
 * failure: their RPE stops at 9 while the rest of the block climbs to 10.
 */
const RPE9_CAP = /romanian deadlift|good morning|nordic/i

/** RPE accessory. Rotating ones take the week's name from a four-name rotation. */
function accessory(slot: string, name: string, sets: number, reps: number, note?: string, rpe = 7): LiftPrescription {
  const capped = RPE9_CAP.test(name) ? Math.min(rpe, 9) : rpe
  return { kind: 'lift', slot, name, sets, reps, rpe: capped, note }
}

function rotating(slot: string, names: Four<string>, weekInMeso: number, sets: number, reps: number, note?: string, rpe?: number): LiftPrescription {
  return accessory(slot, names[weekInMeso - 1], sets, reps, note, rpe)
}

/**
 * Accessory RPE (Andrew 2026-11-29): climbs 7, 8, 9, 10 through a four-week
 * block. The peak block has three training weeks, so it runs 8, 9, 10 and
 * still finishes at 10. The deload week sits back at 7.
 */
export function accessoryRpe(meso: number, weekInMeso: number, isDeload: boolean): number {
  if (isDeload) return 7
  return meso >= 3 ? 7 + weekInMeso : 6 + weekInMeso
}

// ═══════════════════════════════════════════════════════════════════════════════
// SLOT TABLES — [Build W1-4, Strength W5-8, Peak W9-11 (+W12 deload)]
// ═══════════════════════════════════════════════════════════════════════════════

const OLY_NOTE = 'Lights, not RPE: rate every set. Fast and crisp. If it slows down, it is heavy enough.'

// Monday — Snatch. Plain snatch, any catch height. Off the full snatch max.
//   Build 4×2 hang positions → full snatch on week 4 (floor 80)
//   Strength 5×2 · Peak: climb to a heavy single
const COMPLEX_NOTE = 'One complex per set: one rep of each movement, no rest between. Lights rate the whole complex.'
// Andrew 2026-11-29: hang snatch triples, then power snatch doubles, then the
// heavy singles. One movement per block, like the rest of the week.
const SN: SlotMeso[] = [
  { names: same('Hang Snatch'), sets: 4, reps: 3, pctStart: 70, pctStep: 1.5, targetRpe: 7, note: `Pick a hang position and keep it. Power it if it goes, ride it down if it doesn't. ${OLY_NOTE}` },
  { names: same('Power Snatch'), sets: 4, reps: 2, pctStart: 75, pctStep: 1, targetRpe: 8, note: `Catch it above parallel. Doubles, same weight across. ${OLY_NOTE}` },
  {
    names: ['Snatch', 'Snatch', 'Snatch', 'Snatch'], sets: 3, reps: 1, pctStart: 85, pctStep: 1.5, targetRpe: 8,
    sequence: [
      { reps: 1, pctStart: 85, pctStep: 1.5 },
      { reps: 1, pctStart: 88, pctStep: 1.5 },
      { reps: 1, pctStart: 91, pctStep: 1.5 },
    ],
    note: `Climb to a heavy single. It shouldn't feel light, and it shouldn't be close to a miss. ${OLY_NOTE}`,
  },
]

// Monday — Back squat, MODERATE (ceiling 76).
// Andrew 2026-11-29: one variation per block (tempo, pause, then the back
// squat itself) and +5 points across the macro.
const BS: SlotMeso[] = [
  { names: same('Tempo Back Squat (3s down)'), sets: 4, reps: 5, pctStart: 73, pctStep: 2, note: 'Three seconds down, smooth up, nothing grinds. Knee above 3/10 today: take 10% off.' },
  { names: same('Pause Back Squat (2s)'), sets: 4, reps: 4, pctStart: 75, pctStep: 2, note: 'Two seconds in the hole, stay tight, stand. Knee above 3/10 today: take 10% off.' },
  { names: same('Back Squat'), sets: 4, reps: 3, pctStart: 77, pctStep: 2, note: 'Capped at 81%. Crisp triples, nothing grinds.' },
]

// Monday — Bench, heavy.
const BENCH: SlotMeso[] = [
  { names: same('Pause Bench Press (2s)'), sets: 4, reps: 5, pctStart: 72, pctStep: 2, note: 'Two seconds still on the chest, then press.' },
  { names: same('Spoto Press'), sets: 4, reps: 4, pctStart: 78, pctStep: 2, note: 'Stop an inch off the chest, hold, press.' },
  { names: same('Bench Press'), sets: 4, reps: 2, pctStart: 84, pctStep: 2 },
]

// Wednesday — Push press, off the clean (press strength, as it always was).
const PP: SlotMeso[] = [
  { names: same('Pause Push Press (in the dip)'), sets: 4, reps: 5, pctStart: 65, pctStep: 2, note: 'Hold the bottom of the dip for a second, then drive.' },
  // Week 8 at 81, not 83 (Andrew 2026-11-23): 83% of the C&J is ~92% of a push-press max, an RPE-10 triple.
  { names: same('Behind-the-Neck Push Press'), offsets: [0, 0, 0, -2], sets: 4, reps: 3, pctStart: 77, pctStep: 2 },
  { names: same('Push Press'), sets: 4, reps: 2, pctStart: 78, pctStep: 2 },
]

// Friday — Clean. Hang power and power cleans off the FULL clean max (Andrew's
// ruling: a % of the power max under-loads him).
const CL: SlotMeso[] = [
  // Andrew 2026-11-29: complexes in Build and Strength, the same each week.
  { names: same('Clean Pull + Hang Power Clean + Power Clean'), sets: 4, reps: 1, pctStart: 70, pctStep: 1.5, targetRpe: 7, note: `${COMPLEX_NOTE} Catch the cleans above parallel.` },
  { names: same('Clean Pull + 2 Power Cleans'), sets: 4, reps: 1, pctStart: 75, pctStep: 1.5, targetRpe: 8, note: 'One complex per set: one clean pull, then two power cleans, no rest between. Same weight across. Lights rate the whole complex.' },
  {
    names: ['Power Clean', 'Power Clean', 'Power Clean', 'Power Clean'], sets: 3, reps: 1, pctStart: 82, pctStep: 0.5, targetRpe: 8,
    sequence: [
      { reps: 1, pctStart: 82, pctStep: 0.5 },
      { reps: 1, pctStart: 85, pctStep: 0.5 },
      { reps: 1, pctStart: 88, pctStep: 0.5 },
    ],
    note: `Climb to a heavy single. If it rides down, ride it down and stand up. ${OLY_NOTE}`,
  },
]

// Friday — Front squat, MODERATE (ceiling 76). Front squats help his knee.
const FS: SlotMeso[] = [
  { names: same('Pause Front Squat (2s)'), sets: 4, reps: 4, pctStart: 66, pctStep: 2, note: 'Two seconds in the hole, elbows high. Knee above 3/10 today: take 10% off.' },
  { names: same('Tempo Front Squat (3s down)'), sets: 4, reps: 3, pctStart: 70, pctStep: 2, note: 'Three seconds down, elbows high, smooth up. Knee above 3/10 today: take 10% off.' },
  { names: same('Front Squat'), sets: 3, reps: 3, pctStart: 72, pctStep: 2, note: 'Capped at 76%. Crisp triples.' },
]

// Saturday — Strict press, the overhead priority.
// A Z-press runs well short of a strict press, so its block keeps the
// variation's 10-point discount; the other blocks are the percent as written.
const OHP: SlotMeso[] = [
  { names: same('Pause Overhead Press (at the chin)'), sets: 4, reps: 6, pctStart: 67, pctStep: 2, note: 'Pause a second at the chin, then press. Strict, no leg drive, glutes tight.' },
  { names: same('Z-Press'), offsets: [-10, -10, -10, -10], sets: 4, reps: 4, pctStart: 75, pctStep: 2, note: 'Seated on the floor, legs straight. Strict.' },
  { names: same('Overhead Press'), sets: 4, reps: 2, pctStart: 83, pctStep: 1.5, note: 'Strict, no leg drive, glutes tight.' },
]

// Saturday — Close-grip bench, the second bench day.
const CG: SlotMeso[] = [
  // Andrew 2026-11-29: no floor press, ever. 1¼ reps in its place.
  { names: same('Close-Grip 1¼ Bench Press'), sets: 3, reps: 8, pctStart: 63, pctStep: 2, note: 'All the way down, a quarter of the way up, back to the chest, then press out. That is one rep.' },
  { names: same('Close-Grip Pause Bench (2s)'), sets: 3, reps: 6, pctStart: 70, pctStep: 1.5 },
  { names: same('Close-Grip Bench Press'), sets: 3, reps: 5, pctStart: 75, pctStep: 1 },
]

// Saturday — conventional deadlift, moderate. Off the deadlift max. Andrew
// moved it back from the trap bar (2026-11-28). No deficit week: a deficit
// conventional pull takes the knees deeper than the trap bar did, so
// tempo takes its week.
const DL: SlotMeso[] = [
  { names: same('Tempo Deadlift (3s Lower)'), sets: 3, reps: 5, pctStart: 65, pctStep: 2.5, note: 'Fast off the floor, three seconds down. Nothing grinds.' },
  { names: same('Pause Deadlift, Below Knee'), sets: 3, reps: 4, pctStart: 70, pctStep: 2.5, note: 'Pause a second just below the knee, then finish. Nothing grinds.' },
  { names: same('Deadlift'), sets: 3, reps: 3, pctStart: 75, pctStep: 2.5, note: 'Moderate: fast off the floor, nothing grinds.' },
]

// Accessories (Andrew 2026-11-29): no weekly rotation. Monday's change once
// a block (Build, Strength, Peak); everything else stays put all macro.
// Accessories (Andrew 2026-11-29): a new exercise every block, the same one
// all block, RPE climbing through it (accessoryRpe).
const per = (a: string, b: string, c: string): Four<string>[] => [same(a), same(b), same(c)]
const HINGE = per('Romanian Deadlift', 'Snatch-Grip Romanian Deadlift', 'Single-Leg DB Romanian Deadlift')
const HAM = per('Lying Leg Curl', 'Seated Leg Curl', 'Nordic Curl (slow lower)')
const LATERAL = per('DB Lateral Raise', 'Cable Lateral Raise', 'Lean-Away Lateral Raise')
const PULLUP = per('Chin-Up', 'Neutral-Grip Pull-Up', 'Weighted Pull-Up')
const PRESS_W = per('Incline DB Press', 'DB Bench Press', 'Landmine Press')
const SHOULDER_W = per('Face Pull', 'Rear Delt Fly', 'Rear Delt DB Row')
const ARMS = per('Overhead Triceps Extension', 'Skull Crusher', 'Rope Pushdown')
const HIP = per('Hip Thrust', 'B-Stance Hip Thrust', 'Single-Leg Hip Thrust')
const LOW_BACK = per('45° Back Extension', 'Reverse Hyper', 'Good Morning')
// Andrew 2026-11-29: dips go where there is room — Friday, the shortest day.
const DIP = per('Weighted Dip', 'Weighted Dip, Pause at Bottom', 'Weighted Dip, 3s Lower')
const TRUNK = per('Ab Wheel Rollout', 'Hanging Leg Raise', 'Landmine Rotation')
const MEDBALL = per('Med-Ball Scoop Toss', 'Med-Ball Rotational Side Throw', 'Med-Ball Overhead Backward Throw')
const DB_ROW = per('One-Arm DB Row', 'Meadows Row', 'Kroc Row')
const REAR_DELT = per('Rear Delt Fly', 'Reverse Pec Deck', 'Face Pull')

// Wednesday — Barbell row, a main lift off its own max (Andrew 2026-11-29:
// "rows (barbell) should be considered main compound lifts").
const ROW: SlotMeso[] = [
  { names: same('Pause Barbell Row (1s at chest)'), sets: 4, reps: 8, pctStart: 65, pctStep: 2, note: 'Pull to the chest, hold a second, lower under control. Flat back, no heave.' },
  { names: same('Pendlay Row'), sets: 4, reps: 6, pctStart: 72, pctStep: 2, note: 'Dead stop on the floor every rep. Explode up, flat back.' },
  { names: same('Barbell Row'), sets: 4, reps: 5, pctStart: 78, pctStep: 2, note: 'Strict, a little body English at most.' },
]

// ═══════════════════════════════════════════════════════════════════════════════
// THURSDAY — sprint-return ladder + engine
//
// Andrew: "sprinting is the goal though … I want to jump and sprint but I
// really want to take 6-9 months to condition my body to do it regularly."
// Every week, not every other week: tendons adapt to small frequent doses. The
// level is set by WEEKS OF EXPOSURE, not the macro, so it carries across cycles
// — and it counts from the jump-ramp origin, so "restart jump ramp" after a
// flare drops him back to level 1 (the existing FOR-244 control).
//
//   L1  exposure  1-8   no impact: sled, marches, tendon isometrics
//   L2  exposure  9-17  low impact: tempo runs, low hops, step-down box jumps
//   L3  exposure 18-26  strides, short accelerations, broad jumps to a stick
//   L4  exposure 27+    flying sprints, low depth drops
// ═══════════════════════════════════════════════════════════════════════════════

export const SPRINT_LEVELS: ReadonlyArray<{ from: number; level: 1 | 2 | 3 | 4 }> = [
  { from: 1, level: 1 },
  { from: 9, level: 2 },
  { from: 18, level: 3 },
  { from: 27, level: 4 },
]

export function sprintLevel(weekNumber: number, from = 1): 1 | 2 | 3 | 4 {
  const wk = exposureWeek(weekNumber, from)
  let level: 1 | 2 | 3 | 4 = 1
  for (const s of SPRINT_LEVELS) if (wk >= s.from) level = s.level
  return level
}

const LEVEL_COPY: Record<1 | 2 | 3 | 4, string> = {
  1: 'level 1 of 4 — no impact: sled, marches, tendon holds',
  2: 'level 2 of 4 — low impact: tempo runs, low hops, step-down box jumps',
  3: 'level 3 of 4 — strides, short accelerations, broad jumps to a stick',
  4: 'level 4 of 4 — flying sprints and low depth drops',
}

const NECK = 'Neck: hand-resisted isometrics, 2 × 10s each direction (front, back, sides)'
const KNEE_RULE = 'Knee above 3/10 during this or the next morning: do next Thursday on the bike only, and tap "restart jump ramp" if it keeps happening.'

const ENGINE: Four<string> = [
  '15 min bike intervals: 6 × 1 min hard, 1 min easy, then easy to finish',
  '15 min row, zone 2: conversational pace the whole way',
  'Sled intervals: 8 × 20 m push, walk back; then easy bike to 15 min',
  '15 min mixed tempo: alternate 3 min bike and 3 min row, no rest at the change',
]

function thursdaySession(weekNumber: number, pos: MacroPos, from: number): DayPlan {
  if (pos.isDeload || pos.isTest) {
    return {
      dayNumber: 4, dayName: 'Easy Spin', dayType: 'outside',
      sessionIntent: 'Flush the legs. Nothing hard this week.',
      items: [{ kind: 'outside', slot: 'cond_engine', title: 'Easy Spin (recovery)', parts: ['20-25 min very easy bike, conversational pace'] }],
    }
  }
  const level = sprintLevel(weekNumber, from)
  const engine: OutsideSession = { kind: 'outside', slot: 'cond_engine', title: 'Engine', parts: [ENGINE[pos.weekInMeso - 1]], note: 'Low impact only: bike, rower or sled. No running here.' }
  const items: Prescription[] = []
  if (level === 1) {
    items.push({
      kind: 'outside', slot: 'speed_ladder', title: 'Return to Sprint — Level 1 (no impact)',
      parts: [
        NECK,
        'Sled push 6 × 15 m: drive the shins at an angle. Acceleration mechanics with no landing',
        'Backward sled drag 4 × 20 m',
        'A-march 3 × 15 m, then wall drill 3 × 10 per leg',
        'Spanish squat or wall-sit hold 4 × 30-45s',
        'Slow leg extensions 3 × 12, 3 seconds down',
        'Calf raise hold 3 × 30s',
      ],
      note: `Building the tendons that sprinting needs. ${KNEE_RULE}`,
    })
  } else if (level === 2) {
    items.push(
      {
        kind: 'outside', slot: 'speed_ladder', title: 'Return to Sprint — Level 2 (low impact)',
        parts: [NECK, 'Tempo runs on grass: 6-8 × 100 m at 60-70%, walk back', 'A-march 2 × 20 m to finish'],
        note: KNEE_RULE,
      },
      { kind: 'plyo', slot: 'ladder_hops', name: 'Line Hops', sets: 2, reps: 10, intent: 'LOW AMPLITUDE', note: 'Ankles only, quiet landings.' },
      { kind: 'plyo', slot: 'ladder_jump', name: 'Box Jump (high box, step down)', sets: 3, reps: 3, intent: 'LOW AMPLITUDE', note: 'A high box keeps the landing small. Step down, never jump down.' },
    )
  } else if (level === 3) {
    items.push(
      {
        kind: 'outside', slot: 'sprint', title: 'Return to Sprint — Level 3',
        parts: [NECK, 'Build-ups 3 × 40 m, finishing at 80-90%', '4-6 × 10-20 m accelerations, full recovery (2 min)'],
        note: KNEE_RULE,
      },
      { kind: 'plyo', slot: 'ladder_jump', name: 'Broad Jump (stick it)', sets: 3, reps: 3, intent: 'SUBMAXIMAL — ~3/4', note: 'Stick every landing. The landing is the point, not the distance.' },
    )
  } else {
    items.push(
      {
        kind: 'outside', slot: 'sprint', title: 'Return to Sprint — Level 4',
        parts: [NECK, '2 build-up strides', '3-5 × flying 20s (20 m build + 20 m fly) at 90-95%, full recovery (3 min)'],
        note: KNEE_RULE,
      },
      { kind: 'plyo', slot: 'ladder_jump', name: 'Broad Jump', sets: 3, reps: 3, note: 'Max intent, stick the landing, full reset.' },
      { kind: 'plyo', slot: 'plyo_2', name: 'Depth Drop (low box, ~12")', sets: 2, reps: 3, intent: 'LOW BOX', note: 'Step off, absorb quietly, hold the bottom.' },
    )
  }
  items.push(engine)
  return {
    dayNumber: 4, dayName: `Sprint Return L${level} + Engine`, dayType: 'outside',
    sessionIntent: 'Return-to-sprint work at your level, then 15 minutes of low-impact engine.',
    items,
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Deload, test, build
// ═══════════════════════════════════════════════════════════════════════════════

const DELOAD_NOTE = 'Deload — bar speed crisp, leave feeling fresh'

function deloadItem(p: Prescription, maxes: Record<string, number>): Prescription {
  if (p.kind !== 'lift') return p
  if (p.percent == null) return { ...p, sets: 2, note: DELOAD_NOTE }
  const pct = p.maxKey && isClassicLiftSlot(p.slot, p.maxKey) ? 65 : 60
  const d: LiftPrescription = {
    ...withoutSetPlan(p),
    sets: 2,
    percent: pct,
    appliedAdjustmentPct: undefined,
    targetRpe: p.targetRpe != null ? 6 : undefined,
    note: DELOAD_NOTE,
  }
  d.targetWeightLbs = resolveWeight(d.percent, d.maxKey, maxes)
  return d
}

function testDay(dayNumber: number): DayPlan {
  switch (dayNumber) {
    case 1:
      return {
        dayNumber, dayName: 'TEST — Power Clean + Bench', dayType: 'test',
        sessionIntent: 'Work to a new power clean, then a bench max between rests.',
        items: [
          { kind: 'lift', slot: 'test_power_clean', name: 'Power Clean — work to 1RM', sets: 6, reps: 1, maxKey: 'clean_jerk', note: 'Climb 60/70/78/84/88%+ of your clean, then PR attempts. Catch it above parallel. Log the top single. Your cleans keep running off your full clean max, so update that only if you also hit a new full clean.' },
          { kind: 'lift', slot: 'test_bench', name: 'Bench Press — work to 1RM', sets: 6, reps: 1, note: 'Climb 60/70/80/88/94%+ then max attempts. Update your bench max after.' },
        ],
      }
    case 3:
      return {
        dayNumber, dayName: 'TEST — Strict Press', dayType: 'test',
        sessionIntent: 'Work to a new strict press max.',
        items: [
          { kind: 'lift', slot: 'test_ohp', name: 'Overhead Press — work to 1RM', sets: 5, reps: 1, note: 'Strict, no leg drive. Climb 60/72/82/90%+ then max attempts. Update your OHP max after.' },
        ],
      }
    case 4:
      return {
        dayNumber, dayName: 'Easy Spin', dayType: 'outside',
        sessionIntent: 'Flush the legs between test days.',
        items: [{ kind: 'outside', slot: 'cond_engine', title: 'Easy Spin (recovery)', parts: ['20-25 min very easy bike, conversational pace'] }],
      }
    case 5:
      return {
        dayNumber, dayName: 'TEST — Squat 3RM (optional)', dayType: 'test',
        sessionIntent: 'A 3-rep max on the back or front squat, only if the knee says yes.',
        items: [
          { kind: 'lift', slot: 'test_squat_3rm', name: 'Back or Front Squat — work to a 3RM (optional)', sets: 5, reps: 3, note: 'Knee at 2/10 or less today, or skip it. Stop at RPE 9: a 3RM, not a grinder.' },
        ],
      }
    case 6:
      return {
        dayNumber, dayName: 'Move + Update Maxes', dayType: 'outside',
        sessionIntent: 'The macro is done. Move easy and update your maxes.',
        items: [{ kind: 'outside', slot: 'move', title: 'Celebrate & Move', parts: ['15-20 min easy walk or spin', 'Update your bench, OHP and barbell row maxes in the app (and your clean, if you hit a new full clean). Next macro computes from them'] }],
      }
    default:
      return { dayNumber, dayName: 'Rest', dayType: 'rest', sessionIntent: 'Rest.', items: [] }
  }
}

function buildDay(weekNumber: number, dayNumber: number, maxes: Record<string, number>, adjustments: Record<string, number> = {}, opts?: BuildDayOpts): DayPlan {
  const pos = macroPos(weekNumber)
  if (opts?.forceDeload && !pos.isTest) pos.isDeload = true
  if (pos.isTest) return testDay(dayNumber)

  const m = pos.meso - 1
  const w = pos.weekInMeso
  const lift = (slot: string, def: SlotMeso, maxKey: string, ceiling?: number, overrides?: Partial<LiftPrescription>, chart?: ChartRpe) =>
    liftFromSlot(slot, def, w, maxKey, maxes, pos.meso, adjustments, { ceiling, chart, overrides })
  const deload = (items: Prescription[]) => (pos.isDeload ? items.map((i) => deloadItem(i, maxes)) : items)
  const r = accessoryRpe(pos.meso, w, pos.isDeload)

  switch (dayNumber) {
    case 1:
      return {
        dayNumber, dayName: 'Snatch + Back Squat + Bench', dayType: 'gym',
        sessionIntent: pos.isDeload ? 'Deload — light, fast, out feeling fresh.' : 'Snatch first while fresh, then the back squat, bench and hamstrings.',
        items: deload([
          lift('sn_top', SN[m], 'snatch'),
          lift('back_squat_heavy', BS[m], 'back_squat', BACK_SQUAT_CEILING, undefined, CHART),
          lift('bench_heavy', BENCH[m], 'bench', undefined, undefined, CHART),
          rotating('acc_hinge', HINGE[m], w, 3, 8, 'Hips back, flat back, feel the hamstrings.', r),
          rotating('acc_ham', HAM[m], w, 3, 10, undefined, r),
          rotating('acc_lateral', LATERAL[m], w, 3, 12, undefined, r),
        ]),
      }
    case 3:
      return {
        dayNumber, dayName: 'Push Press + Upper', dayType: 'gym',
        sessionIntent: pos.isDeload ? 'Deload — light presses, out quick.' : 'Push press and a heavy barbell row, then pull-ups, a press, shoulders and arms.',
        items: deload([
          lift('push_press', PP[m], 'clean_jerk', undefined, undefined, PUSH_PRESS_CHART),
          lift('bb_row', ROW[m], 'barbell_row', undefined, undefined, CHART),
          rotating('acc_wpu', PULLUP[m], w, 4, 6, 'Add load when every rep is crisp. Log added lbs as the weight.', r),
          rotating('db_incline', PRESS_W[m], w, 3, 10, undefined, r),
          rotating('acc_shoulder', SHOULDER_W[m], w, 3, 15, undefined, r),
          rotating('acc_arms', ARMS[m], w, 3, 10, undefined, r),
        ]),
      }
    case 4:
      return thursdaySession(weekNumber, pos, opts?.jumpRampFromWeek ?? 1)
    case 5:
      return {
        dayNumber, dayName: 'Clean + Front Squat', dayType: 'gym',
        sessionIntent: pos.isDeload ? 'Deload — a few crisp cleans, nothing else heavy.' : 'Cleans first, then a moderate front squat, hips, low back, dips and trunk.',
        items: deload([
          lift('cl_top', CL[m], 'clean_jerk'),
          lift('front_squat', FS[m], 'front_squat', SQUAT_CEILING, undefined, CHART),
          rotating('acc_hip', HIP[m], w, 3, 8, undefined, r),
          rotating('acc_lowback', LOW_BACK[m], w, 3, 12, undefined, r),
          rotating('acc_dip', DIP[m], w, 3, 8, undefined, r),
          rotating('acc_trunk', TRUNK[m], w, 3, 10, undefined, r),
        ]),
      }
    case 6:
      return {
        dayNumber, dayName: 'Strict Press + Close-Grip + Hinge', dayType: 'gym',
        sessionIntent: pos.isDeload ? 'Deload — move, don\'t grind.' : 'Throws to wake up, strict press, close-grip bench, a moderate deadlift, back and rear delts.',
        items: deload([
          { ...rotating('acc_medball', MEDBALL[m], w, 4, 3, 'Explosive, no landing. Full reset between throws.'), rpe: undefined },
          // A short Saturday keeps the press and the pull, not the warm-up throws.
          lift('ohp_press', OHP[m], 'ohp', undefined, { shortDay: true }, PRESS_CHART),
          lift('cg_bench', CG[m], 'bench', undefined, undefined, CHART),
          lift('sat_dl', DL[m], 'deadlift', undefined, { shortDay: true }, CHART),
          rotating('acc_db_row', DB_ROW[m], w, 3, 10, undefined, r),
          rotating('acc_rear_delt', REAR_DELT[m], w, 3, 15, undefined, r),
        ]),
      }
    case 2:
    case 7:
    default:
      return { dayNumber, dayName: 'Rest', dayType: 'rest', sessionIntent: 'Rest. Five days a week is the plan.', items: [] }
  }
}

export const hybridPower: ProgramConfig = {
  // Slug stays 'hybrid-power': it keys user_programs, generated_workouts and
  // user_exercise_subs. The display name is what anyone reads.
  slug: 'hybrid-power',
  name: 'Power Dad',
  tagline: 'Athletic power · sprint return · knees first',
  description:
    'Built to make you a faster, leaner, more powerful athlete without wrecking your knees. Four gym days: snatch, moderate back squat and heavy bench on Monday; push press, a heavy barbell row and upper on Wednesday; cleans and a moderate front squat on Friday; strict press, close-grip bench and a moderate deadlift on Saturday. Thursday brings sprinting and jumping back on a slow, level-by-level ramp, then 15 minutes of low-impact engine. Each main lift runs one variation per block (pauses, tempos, Spoto, 1¼ reps, Z-press), then the lift itself in the peak block; The Friday cleans run as complexes. Five days a week, 6 blocks max per gym day. 13-week macro: build, strength, peak, deload week 12, test week 13.',
  daysPerWeek: 5,
  gymDayNumbers: [1, 3, 5, 6],
  macroWeeks: 13,
  requiredMaxes: [
    { key: 'snatch', label: 'Snatch', hint: 'Best full-lift single — all snatch work keys off this' },
    { key: 'clean_jerk', label: 'Clean', hint: 'Best clean single — the cleans and push press key off this' },
    { key: 'back_squat', label: 'Back Squat', hint: 'Best recent single (lbs)' },
    { key: 'front_squat', label: 'Front Squat', hint: 'Best recent single (lbs)' },
    { key: 'bench', label: 'Bench Press', hint: 'Best recent single (lbs)' },
    { key: 'deadlift', label: 'Deadlift', hint: 'Best recent single — the Saturday deadlift keys off this' },
    { key: 'ohp', label: 'Overhead Press', hint: 'Strict press single — estimate: best 5×5 × 1.15' },
    { key: 'barbell_row', label: 'Barbell Row', hint: 'Best strict bent-over row single — the Wednesday row keys off this' },
  ],
  rampLabel: (weekNumber, from) => `Thursday sprint return: ${LEVEL_COPY[sprintLevel(weekNumber, from)]}`,
  buildDay,
}
