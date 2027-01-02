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
import SwapPicker from './SwapPicker'

interface Props {
  /** What is in his stack, to choose from when it is full. */
  stack: { practiceId: string; title: string }[]
  /** Re-read the list once the habit is saved. */
  onAdded: () => Promise<void> | void
}

const { trialDays: TRIAL } = PRACTICE_DEFAULTS
const FIELD = 'w-full min-h-12 bg-muted border border-border rounded-lg px-3 text-base focus:outline-none focus:ring-1 focus:ring-brand/50 placeholder:text-muted-foreground'

export default function AddHabit({ stack, onAdded }: Props) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [howLong, setHowLong] = useState('')
  const [slot, setSlot] = useState<Slot>('morning')
  /** The server said the stack is full, and which habit comes out. */
  const [full, setFull] = useState(false)
  const [out, setOut] = useState<string | null>(null)
  /** He chose to add it to a full stack without taking one out (FOR-569). */
  const [over, setOver] = useState(false)
  /** The server said this looks like one he has. Null until it asks; `separate` once he says it is not. */
  const [covered, setCovered] = useState<string | null>(null)
  const [separate, setSeparate] = useState(false)
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)

  // The clock is read when he opens the form, not when the page last drew.
  const start = () => { setTitle(''); setHowLong(''); setSlot(nowSlot(new Date().getHours())); setFull(false); setOut(null); setOver(false); setCovered(null); setSeparate(false); setError(null); setAdded(null); setOpen(true) }

  const save = async (different = separate, without = over) => {
    if (inFlight.current || !title.trim()) return
    inFlight.current = true
    setOver(without)
    setSaving(true)
    setError(null)
    try {
      const r = await fetch('/api/practice/action', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'add_habit', title, slot, ...(howLong.trim() ? { howLong } : {}), ...(without ? { over: true } : out ? { swapOut: out } : {}), ...(different ? { separate: true } : {}) }),
      })
      const d = await r.json().catch(() => ({}))
      if (r.ok) {
        setOpen(false)
        setAdded(`Added to ${SLOT_LABEL[slot]}. We'll ask on day ${TRIAL} whether to keep it.`)
        await onAdded()
      } else if (d.code === 'covered') {
        setCovered(String(d.message))
      } else if (d.code === 'swap_required') {
        const pick = d.suggestOut?.practiceId ? String(d.suggestOut.practiceId) : null
        setCovered(null)
        setFull(true)
        setOut(pick)
        // The list he sees may be older than the stack the server read.
        await onAdded()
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
      onSubmit={e => { e.preventDefault(); void save(separate, false) }}>
      <div>
        <label htmlFor={`${id}-what`} className="eyebrow-mono-sm eyebrow-mono">habit</label>
        <input id={`${id}-what`} type="text" autoFocus value={title} maxLength={120} readOnly={saving}
          onChange={e => { setTitle(e.target.value); setCovered(null); setSeparate(false) }} placeholder="read 10 pages" className={`${FIELD} mt-1`} />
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
      {full && <SwapPicker stack={stack} out={out} disabled={saving} onPick={setOut} />}
      {error && <p role="alert" className="text-xs text-status-danger-ink">{error}</p>}
      {covered ? (
        <div data-check="add-habit-covered" role="status">
          <p className="text-sm">{covered}</p>
          <div className="flex flex-wrap gap-2 mt-2">
            <button type="button" disabled={saving} onClick={() => setOpen(false)} className="pill-quiet px-4 min-h-12 text-sm">keep the one I have</button>
            <button type="button" disabled={saving} onClick={() => { setSeparate(true); setCovered(null); void save(true) }} className="pill-quiet px-4 min-h-12 text-sm">they&apos;re different, add it</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={saving || !title.trim() || (full && !out)} className="pill-volt flex-1 min-h-12 text-sm disabled:saturate-[.15]">
            {saving ? 'saving…' : full ? 'swap and add' : `add for ${TRIAL} days`}
          </button>
          <button type="button" disabled={saving} onClick={() => setOpen(false)} className="pill-quiet px-4 min-h-12 text-sm">cancel</button>
          {full && <button type="button" disabled={saving || !title.trim()} onClick={() => void save(separate, true)} className="pill-quiet basis-full min-h-12 text-sm">add without swapping</button>}
        </div>
      )}
    </form>
  )
}
