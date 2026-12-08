'use client'

import { useState } from 'react'
import { HOLD_ABOVE, DROP_ABOVE } from '../lib/programs/kneeGate'

// THE ONE-TAP KNEE SCORE (FOR-359). Thursday's sprint ladder climbs on weeks of
// exposure, and these scores are what hold or drop it. The day page asks on
// Thursday ("thu") and the next morning ("fri"). One tap saves; tapping again
// replaces it. Stored in user_programs.preferences.knee_scores[week].
export default function KneeScore({ supabase, slug, startedAt, week, when, initial, onSaved }: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any
  slug: string
  /** user_programs.started_at of the run the page loaded. A save from before a
   *  restart matches no row and is refused, not written into the new run. */
  startedAt: string
  week: number
  when: 'thu' | 'fri'
  initial: number | null
  onSaved?: (score: number) => void
}) {
  const [score, setScore] = useState<number | null>(initial)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  const save = async (n: number) => {
    if (saving) return
    setSaving(true)
    setFailed(false)
    // set_knee_score merges this one score inside the UPDATE, under the row
    // lock: a save from another tab is re-read, not overwritten, and nothing
    // else on the row (deloads, ramp restarts) is written at all.
    const { data, error } = await supabase.rpc('set_knee_score', {
      p_slug: slug, p_started_at: startedAt, p_week: week, p_when: when, p_score: n,
    })
    setSaving(false)
    if (error || data !== true) { setFailed(true); return }
    setScore(n)
    onSaved?.(n)
  }

  const verdict = score == null ? null
    : score > DROP_ABOVE ? 'above 5: the sprint ladder drops a level next week. bike only next thursday.'
    : score > HOLD_ABOVE ? 'above 3: bike only next thursday. two of these on a level hold the ladder there.'
    : 'good. a clean week. two in a row clear a hold.'

  return (
    <div className="tile px-4 py-3 space-y-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <p className="eyebrow-mono-sm">knee check</p>
        {score != null && <span className="pill-quiet px-2.5 py-0.5 text-[11px]">{score}/10</span>}
      </div>
      <p className="text-sm text-foreground">
        {when === 'thu' ? 'how does the knee feel today, 0 to 10?' : 'how does the knee feel this morning, after thursday?'}
      </p>
      <div className="grid grid-cols-11 gap-1" role="group" aria-label="knee score, 0 to 10">
        {Array.from({ length: 11 }, (_, n) => (
          <button key={n} type="button" disabled={saving} onClick={() => save(n)}
            aria-pressed={score === n}
            className={`${score === n ? 'pill-volt' : 'pill-quiet'} text-xs py-1.5 tabular-nums disabled:saturate-[.15]`}>
            {n}
          </button>
        ))}
      </div>
      {verdict && <p className="text-xs text-muted-foreground">{verdict}</p>}
      {failed && <p className="text-status-danger-ink text-xs">Not saved. Tap again to retry, or reload if you restarted the program.</p>}
    </div>
  )
}
