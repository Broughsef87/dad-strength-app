// The morning: three fixed blocks (FOR-463, Andrew 2026-12-16).
//
// "We keep prayer, meditation and gratitude but just as fixed blocks of 5-10."
// This replaced the AI-written morning routine. Nothing here is generated: the
// blocks are the same every day, and the dad's own morning-slot habits follow
// them as their own rows on the Today card.
//
// The entry it saves has the shape the old routine saved
// (daily_checkins.spirit_state.morning = { date, protocol, completed, gratitude }),
// so a day is "done" by the same rule before and after the switch: every step
// ticked (src/lib/adherence.ts). Old saved routines are left as they are.

export interface MorningStep {
  pillar: string
  minutes: number
  title: string
  guidance: string
  prompt: string
  /** How the row states its length. Absent on routines saved before FOR-463. */
  minutesLabel?: string
}

export interface MorningPlan {
  theme: string
  greeting: string
  steps: MorningStep[]
  closingWord: string
}

/** The longest gratitude line the row takes (checkin_morning_set refuses more). */
export const GRATITUDE_MAX = 500

export const GRATITUDE_PILLAR = 'Gratitude'

export const FIXED_MORNING: MorningPlan = {
  theme: 'prayer · meditation · gratitude',
  greeting: '',
  closingWord: '',
  steps: [
    { pillar: 'Prayer', minutes: 5, minutesLabel: '5–10 min', title: 'Prayer', guidance: 'Five to ten minutes. Take the shorter end on a rough night.', prompt: '' },
    { pillar: 'Meditation', minutes: 5, minutesLabel: '5–10 min', title: 'Meditation', guidance: 'Five to ten minutes. Sit still and breathe.', prompt: '' },
    { pillar: GRATITUDE_PILLAR, minutes: 5, minutesLabel: '5–10 min · three lines', title: 'Gratitude', guidance: 'Write up to three things. One line saved ticks the block.', prompt: '' },
  ],
}

/** The gratitude block is done once at least one line has words in it. */
export function gratitudeDone(lines: readonly string[]): boolean {
  return lines.some((l) => l.trim().length > 0)
}
