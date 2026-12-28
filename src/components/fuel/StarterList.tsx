'use client'

// ── Fuel: the one-time staples and snacks setup (FOR-442) ────────────────────
// Two dials, a ticked list, one button. Each item goes through the same add as
// "every list" does by hand, one at a time, so a failure part way keeps what
// landed and leaves the rest ticked for another go.
import { useState } from 'react'
import { Check } from 'lucide-react'
import { defaultSection } from '../../lib/fuel/custom'
import { DIETS, TREATS, starterFor, starterSection, type Diet, type Treats } from '../../lib/fuel/starter'

function Choice({ on, label, disabled, onClick }: { on: boolean; label: string; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick}
      className={`pill px-3 min-h-[44px] text-[12px] lowercase ${on ? 'bg-foreground text-background font-semibold' : 'pill-quiet'}`}>{label}</button>
  )
}

export default function StarterList({ sectionOrder, already, onAdd, onSaving, waiting = false, onClose }: {
  sectionOrder: string[]
  /** Names already on every list when this opened. */
  already: string[]
  /** Returns what went wrong, in words, or null when it landed. */
  onAdd: (item: string, section: string, everyList: boolean) => Promise<string | null>
  /** True while the picks are being saved: the page holds still, so this form and its list outlive the save. */
  onSaving: (on: boolean) => void
  /** The page is re-reading the list: a save waits for it. */
  waiting?: boolean
  onClose: () => void
}) {
  // Held from the moment it opened: what this very form adds must not reshuffle it mid-save.
  const [had] = useState(already)
  const [diets, setDiets] = useState<Diet[]>([])
  const [treats, setTreats] = useState<Treats>(1)
  // Only what he changed by hand; everything else follows its own default.
  const [touched, setTouched] = useState<Map<string, boolean>>(new Map())
  const [added, setAdded] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const offered = starterFor(diets, treats, [...had, ...added])
  const ticked = (s: (typeof offered)[number]) => touched.get(s.item) ?? !s.lasts
  const picks = offered.filter(ticked)

  const save = async () => {
    if (!picks.length || saving || waiting) return
    setSaving(true); onSaving(true); setError(null)
    for (const s of picks) {
      let e: string | null
      try { e = await onAdd(s.item, starterSection(s, sectionOrder, defaultSection(sectionOrder)), true) } catch { e = 'no signal' }
      if (e) { setError(`stopped at ${s.item}: ${e}`); setSaving(false); onSaving(false); return }
      setAdded((xs) => [...xs, s.item])
    }
    onSaving(false)
    onClose()
  }

  return (
    <section className="tile p-3 space-y-3" aria-label="staples and snacks">
      <div className="px-1">
        <p className="eyebrow-mono">staples and snacks · every list</p>
        <p className="text-[12px] text-muted-foreground mt-1">keep what your house buys. it goes on this list and every list you build, until you stop it.</p>
      </div>
      <div role="group" aria-label="diet" className="space-y-1">
        <p className="eyebrow-mono-sm px-1">diet</p>
        <div className="flex flex-wrap gap-1.5">
          {DIETS.map((d) => <Choice key={d.id} label={d.label} on={diets.includes(d.id)} disabled={saving} onClick={() => setDiets((xs) => (xs.includes(d.id) ? xs.filter((x) => x !== d.id) : [...xs, d.id]))} />)}
        </div>
      </div>
      <div role="group" aria-label="treats" className="space-y-1">
        <p className="eyebrow-mono-sm px-1">treats</p>
        <div className="flex flex-wrap gap-1.5">
          {TREATS.map((t) => <Choice key={t.level} label={t.label} on={treats === t.level} disabled={saving} onClick={() => setTreats(t.level)} />)}
        </div>
      </div>
      {(['staple', 'snack'] as const).map((kind) => {
        const rows = offered.filter((s) => s.kind === kind)
        return rows.length > 0 && (
          <div key={kind}>
            <p className="eyebrow-mono-sm px-1 mb-1">{kind}s</p>
            <ul className="grid grid-cols-2 gap-1">
              {rows.map((s) => (
                <li key={s.item}>
                  <button type="button" role="checkbox" aria-checked={ticked(s)} disabled={saving} onClick={() => setTouched((m) => new Map(m).set(s.item, !ticked(s)))}
                    className={`tap-row row-recessed w-full h-full min-h-[48px] flex items-center gap-2 px-2.5 text-left text-sm ${ticked(s) ? '' : 'text-muted-foreground'}`}>
                    <span className={`check-box ${ticked(s) ? 'on' : ''}`} aria-hidden="true">{ticked(s) && <Check size={14} strokeWidth={3} />}</span>
                    <span className="min-w-0">{s.item}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
      {diets.some((d) => d.startsWith('no-')) && <p className="text-[11px] text-muted-foreground px-1">brands differ. for an allergy, read the label.</p>}
      {error && <p className="status-msg danger text-[12px]" role="alert">{error}</p>}
      <div className="flex gap-2">
        <button type="button" className="pill-quiet shrink-0 px-4 min-h-[48px] text-[12px] lowercase" disabled={saving} onClick={onClose}>not now</button>
        <button type="button" className={`${picks.length ? 'pill-volt' : 'pill-quiet text-muted-foreground'} flex-1 min-h-[48px] text-sm lowercase`} disabled={saving || waiting || !picks.length} onClick={() => void save()}>
          {saving ? 'adding…' : picks.length ? `add ${picks.length} to every list` : 'nothing ticked'}
        </button>
      </div>
    </section>
  )
}
