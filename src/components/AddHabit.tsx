'use client'

// ADD A HABIT (FOR-532). He types it, picks when, and it is on the list: no
// link, no idea step, no model. It posts to /api/practice/action like every
// other stack change, so the 5-habit cap, the swap and the 7-day trial are the
// server's rules, not this form's. Used on the Today card and on /practice.

import { useId, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { PRACTICE_DEFAULTS } from '../lib/practice/config'
import { SLOTS, SLOT_LABEL, type Slot } from '../lib/practice/types'
import { nowSlot } from '../lib/today'

interface Props {
  /** What is in his stack, to choose from when it is full. */
  stack: { practiceId: string; title: string }[]
  /** Re-read the list once the habit is saved. */
  onAdded: () => Promise<void> | void
}

const { stackCap: CAP, trialDays: TRIAL } = PRACTICE_DEFAULTS
const FIELD = 'w-full min-h-12 bg-muted border border-border rounded-lg px-3 text-base focus:outline-none focus:ring-1 focus:ring-brand/50 placeholder:text-muted-foreground'

export default function AddHabit({ stack, onAdded }: Props) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [howLong, setHowLong] = useState('')
  const [slot, setSlot] = useState<Slot>('morning')
  /** The stack is full: which habit comes out. Null until the server asks. */
  const [out, setOut] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)

  // The clock is read when he opens the form, not when the page last drew.
  const start = () => { setTitle(''); setHowLong(''); setSlot(nowSlot(new Date().getHours())); setOut(null); setError(null); setAdded(null); setOpen(true) }

  const save = async () => {
    if (inFlight.current || !title.trim()) return
    inFlight.current = true
    setSaving(true)
    setError(null)
    try {
      const r = await fetch('/api/practice/action', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'add_habit', title, slot, ...(howLong.trim() ? { howLong } : {}), ...(out ? { swapOut: out } : {}) }),
      })
      const d = await r.json().catch(() => ({}))
      if (r.ok) {
        setOpen(false)
        setAdded(`Added to ${SLOT_LABEL[slot]}. We'll ask on day ${TRIAL} whether to keep it.`)
        await onAdded()
      } else if (d.code === 'swap_required' && d.suggestOut?.practiceId) {
        setOut(String(d.suggestOut.practiceId))
        // The list he sees may be older than the stack the server read.
        if (!stack.some(h => h.practiceId === d.suggestOut.practiceId)) await onAdded()
      } else {
        setError(String(d.message ?? d.error ?? 'That habit did not save. Try again.'))
      }
    } catch {
      setError('No connection. That habit did not save.')
    } finally { inFlight.current = false; setSaving(false) }
  }

  if (!open) {
    return (
      <div data-check="add-habit">
        <button type="button" onClick={start}
          className="min-h-12 inline-flex items-center gap-1.5 eyebrow-mono text-muted-foreground hover:text-foreground transition-colors">
          <Plus size={12} strokeWidth={2.5} aria-hidden /> add a habit
        </button>
        {added && <p role="status" className="text-[12px] text-muted-foreground pb-2">{added}</p>}
      </div>
    )
  }

  const chip = (on: boolean) => `pill text-xs px-4 min-h-12 ${on ? 'bg-brand text-brand-ink' : 'pill-quiet'}`
  return (
    <form data-check="add-habit" aria-label="add a habit" className="row-recessed p-3 mt-2 space-y-3"
      onSubmit={e => { e.preventDefault(); void save() }}>
      <div>
        <label htmlFor={`${id}-what`} className="eyebrow-mono-sm eyebrow-mono">habit</label>
        <input id={`${id}-what`} type="text" autoFocus value={title} maxLength={120} readOnly={saving}
          onChange={e => setTitle(e.target.value)} placeholder="read 10 pages" className={`${FIELD} mt-1`} />
      </div>
      <fieldset>
        <legend className="eyebrow-mono-sm eyebrow-mono">when</legend>
        <div className="flex flex-wrap gap-2 mt-1">
          {SLOTS.map(s => (
            <button key={s} type="button" aria-pressed={slot === s} disabled={saving} onClick={() => setSlot(s)} className={chip(slot === s)}>{SLOT_LABEL[s]}</button>
          ))}
        </div>
      </fieldset>
      <div>
        <label htmlFor={`${id}-long`} className="eyebrow-mono-sm eyebrow-mono">how long, if it matters</label>
        <input id={`${id}-long`} type="text" value={howLong} maxLength={40} readOnly={saving}
          onChange={e => setHowLong(e.target.value)} placeholder="10 minutes" className={`${FIELD} mt-1`} />
      </div>
      {out && (
        <fieldset data-check="add-habit-swap">
          <legend className="text-sm">Your stack is full, {CAP} of {CAP}. Which one comes out?</legend>
          <div className="mt-1">
            {stack.map(h => (
              <label key={h.practiceId} className="min-h-12 flex items-center gap-3 text-sm">
                <input type="radio" name={`${id}-out`} checked={out === h.practiceId} disabled={saving}
                  onChange={() => setOut(h.practiceId)} className="h-5 w-5 shrink-0 accent-foreground" />
                <span className="min-w-0">{h.title}</span>
              </label>
            ))}
          </div>
          <p className="text-[12px] text-muted-foreground">It goes back to your ideas. Nothing is lost.</p>
        </fieldset>
      )}
      {error && <p role="alert" className="text-xs text-status-danger-ink">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={saving || !title.trim()} className="pill-volt flex-1 min-h-12 text-sm disabled:saturate-[.15]">
          {saving ? 'saving…' : out ? 'swap and add' : `add for ${TRIAL} days`}
        </button>
        <button type="button" disabled={saving} onClick={() => setOpen(false)} className="pill-quiet px-4 min-h-12 text-sm">cancel</button>
      </div>
    </form>
  )
}
