'use client'

// "Doesn't work for me" (FOR-420): what he has ruled out, so a habit that runs
// into it is never added. The rule is lib/practice/constraints; this is the list.

import { useId, useState } from 'react'
import { CONSTRAINT_MAX, constraintLabel, parseConstraint } from '../lib/practice/constraints'
import { SLOTS, SLOT_LABEL, type Slot } from '../lib/practice/types'

interface Props {
  constraints: string[]
  busy: boolean
  notice: { text: string; danger?: boolean } | null
  /** Saves one line on or off the list; true when it saved. */
  onSet: (slot: Slot | 'any', what: string, on: boolean) => Promise<boolean>
}

export default function PracticeConstraints({ constraints, busy, notice, onSet }: Props) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [what, setWhat] = useState('')
  const [slot, setSlot] = useState<Slot | 'any'>('any')
  return (
    <section className="tile p-5" aria-label="doesn't work for me" data-check="constraints">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="eyebrow-mono">doesn&apos;t work for me</p>
          <p className="text-[12px] text-muted-foreground mt-1">{constraints.length ? `${constraints.length} ruled out. Habits that run into these stay out of your stack.` : 'Rule out a time or a kind of habit.'}</p>
        </div>
        <button type="button" className="pill-quiet text-xs px-4 min-h-12 shrink-0" aria-expanded={open} onClick={() => setOpen(v => !v)}>{open ? 'done' : 'edit'}</button>
      </div>
      {open && <>
        <ul className="mt-3 space-y-2">
          {constraints.map(raw => {
            const c = parseConstraint(raw)
            return (
              <li key={raw} className="row-recessed pl-3 flex items-center justify-between gap-2">
                <span className="text-sm min-w-0 break-words">{constraintLabel(raw)}</span>
                <button type="button" className="min-h-12 px-3 text-xs text-muted-foreground shrink-0" disabled={busy}
                  aria-label={`Take ${constraintLabel(raw)} off the list`} onClick={() => void onSet(c.slot, c.what, false)}>take off</button>
              </li>
            )
          })}
        </ul>
        <form className="mt-3 space-y-3" onSubmit={async e => { e.preventDefault(); if (await onSet(slot, what, true)) { setWhat(''); setSlot('any') } }}>
          <div>
            <label htmlFor={`${id}-what`} className="eyebrow-mono-sm eyebrow-mono">what doesn&apos;t work</label>
            <input id={`${id}-what`} type="text" value={what} maxLength={CONSTRAINT_MAX} onChange={e => setWhat(e.target.value)}
              placeholder={slot === 'any' ? 'cold showers' : 'writing, or leave blank for anything'}
              className="w-full min-h-12 mt-1 bg-muted border border-border rounded-lg px-3 text-base focus:outline-none focus:ring-1 focus:ring-brand/50 placeholder:text-muted-foreground" />
          </div>
          <fieldset>
            <legend className="eyebrow-mono-sm eyebrow-mono">when</legend>
            <div className="flex flex-wrap gap-2 mt-1">
              {(['any', ...SLOTS] as const).map(s => (
                <button key={s} type="button" aria-pressed={slot === s} onClick={() => setSlot(s)}
                  className={`pill text-xs px-4 min-h-12 ${slot === s ? 'bg-brand text-brand-ink' : 'pill-quiet'}`}>{s === 'any' ? 'any time' : SLOT_LABEL[s]}</button>
              ))}
            </div>
          </fieldset>
          <button type="submit" className="pill-quiet text-sm px-4 min-h-12 disabled:text-muted-foreground" disabled={busy || (slot === 'any' && !what.trim())}>rule it out</button>
        </form>
      </>}
      {notice && <p role={notice.danger ? 'alert' : 'status'} className={`text-xs mt-2 ${notice.danger ? 'text-status-danger-ink' : 'text-muted-foreground'}`}>{notice.text}</p>}
    </section>
  )
}
