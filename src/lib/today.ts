// The home Today list's shape (FOR-455), in plain code so it can be checked.
// Groups run in slot order; a group with nothing in it is hidden, except
// Morning, which always holds the protocol row. Anytime (objectives) is not a
// slot and is rendered after these by the card.
import { SLOTS, type Slot } from './practice/types'

export interface TodayHabit { practiceId: string; slot: Slot; title: string; what: string | null; howLong: string | null }

export type TodayGroups = Record<Slot, { show: boolean; habits: TodayHabit[] }>

export function todayGroups(habits: TodayHabit[], opts: { training: boolean }): TodayGroups {
  const out = {} as TodayGroups
  for (const slot of SLOTS) {
    const hs = habits.filter(h => h.slot === slot)
    const fixed = slot === 'morning' || (slot === 'training' && opts.training)
    out[slot] = { show: fixed || hs.length > 0, habits: hs }
  }
  return out
}

/** The device's local midnight today, as an ISO instant: where "today" starts for a habit tick. */
export function localMidnightIso(now: Date): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
}
