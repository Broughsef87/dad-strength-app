'use client'

// Which habit comes out when the stack is full (FOR-420). The server suggests
// the weakest one past its trial; he can pick any. Nothing is picked for him
// when every habit is still in its trial. Used by AddHabit and /practice.

import { useId } from 'react'
import { PRACTICE_DEFAULTS } from '../lib/practice/config'

const CAP = PRACTICE_DEFAULTS.stackCap

export default function SwapPicker({ stack, out, disabled, onPick }: {
  stack: { practiceId: string; title: string }[]; out: string | null; disabled: boolean; onPick: (practiceId: string) => void
}) {
  const name = useId()
  return (
    <fieldset data-check="swap-picker">
      <legend className="text-sm">Your stack is full, {CAP} of {CAP}. Which one comes out?</legend>
      <div className="mt-1">
        {stack.map(h => (
          <label key={h.practiceId} className="min-h-12 flex items-center gap-3 text-sm">
            <input type="radio" name={name} checked={out === h.practiceId} disabled={disabled}
              onChange={() => onPick(h.practiceId)} className="h-5 w-5 shrink-0 accent-foreground" />
            <span className="min-w-0">{h.title}</span>
          </label>
        ))}
      </div>
      <p className="text-[12px] text-muted-foreground">It goes back to your ideas. Nothing is lost.</p>
    </fieldset>
  )
}
