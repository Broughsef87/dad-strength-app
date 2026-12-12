// Effort, in RPE or RIR (Andrew 2026-12-12, FOR-408): "I think
// psychologically RIR works better for bodybuilding/accessory work."
//
// The engine (autoreg, progression, fatigue checks) reads RPE and nothing
// else. RIR is how an accessory is SHOWN and ENTERED; it converts here and
// only here, so the two can never drift: RIR = 10 − RPE.

import type { LiftPrescription } from './types'

/** The most reps in reserve the picker offers; the top button reads "5+". */
export const RIR_MAX = 5

export const rirToRpe = (rir: number): number => 10 - rir
export const rpeToRir = (rpe: number): number => Math.max(0, 10 - rpe)

/** True when this item is rated in reps in reserve instead of RPE. */
export function usesRir(item: Pick<LiftPrescription, 'effort' | 'targetRir'>): boolean {
  return item.effort === 'rir' || item.targetRir != null
}

/** The RIR target, from targetRir or the item's RPE. Null when it has neither. */
export function targetRirOf(item: Pick<LiftPrescription, 'targetRir' | 'rpe' | 'targetRpe'>): number | null {
  if (item.targetRir != null) return item.targetRir
  const rpe = item.targetRpe ?? item.rpe
  return rpe != null ? rpeToRir(rpe) : null
}

/** "2 RIR: stop with 2 good reps left." */
export function rirHint(rir: number): string {
  if (rir <= 0) return 'nothing left in the tank'
  if (rir >= RIR_MAX) return `stop with ${RIR_MAX} or more good reps left`
  return `stop with ${rir} good rep${rir === 1 ? '' : 's'} left`
}

// A lift the user adds by hand carries no program metadata, so its name
// decides. Timed holds and carries have no "reps left", and a main barbell
// lift stays on RPE like it does in the program (Codex P2 on #125).
const RPE_ONLY_NAMES = /plank|carry|hold|walk|hang|squat|deadlift|bench press|overhead press|clean|snatch|jerk/i

/** The effort scale for an exercise added by hand: RIR unless its name says otherwise. */
export function addedEffort(name: string): 'rir' | undefined {
  return RPE_ONLY_NAMES.test(name) ? undefined : 'rir'
}
