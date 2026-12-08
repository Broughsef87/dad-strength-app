'use client'

import { useState } from 'react'
import { HOLD_ABOVE, DROP_ABOVE } from '../lib/programs/kneeGate'

// THE ONE-TAP KNEE SCORE (FOR-359). Thursday's sprint ladder climbs on weeks of
// exposure, and these scores are what hold or drop it. The day page asks on
// Thursday ("thu") and the next morning ("fri"). One tap saves; tapping again
// replaces it. Stored in user_programs.preferences.knee_scores[week].
export default function KneeScore({ supabase, userId, slug, week, when, initial, onSaved }: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any
  userId: string
  slug: string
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
    // Read the preferences fresh and change one key of one week, so nothing
    // else on the row (deloads, ramp restarts, skipped days) is written from a
    // stale copy.
    const { data, error } = await supabase
      .from('user_programs').select('preferences')
      .eq('user_id', userId).eq('program_slug', slug).eq('status', 'active')
      .maybeSingle()
    if (error || !data) { setSaving(false); setFailed(true); return }
    const prefs = (data.preferences ?? {}) as Record<string, unknown>
    const all = (prefs.knee_scores && typeof prefs.knee_scores === 'object' && !Array.isArray(prefs.knee_scores)
      ? prefs.knee_scores : {}) as Record<string, Record<string, number>>
    const next = { ...all, [String(week)]: { ...(all[String(week)] ?? {}), [when]: n } }
    const { error: e2 } = await supabase
      .from('user_programs').update({ preferences: { ...prefs, knee_scores: next } })
      .eq('user_id', userId).eq('program_slug', slug).eq('status', 'active')
    setSaving(false)
    if (e2) { setFailed(true); return }
    setScore(n)
    onSaved?.(n)
  }

  const verdict = score == null ? null
    : score > DROP_ABOVE ? 'above 5: the sprint ladder drops a level next week. bike only next thursday.'
    : score > HOLD_ABOVE ? 'above 3: bike only next thursday. two of these on a level hold the ladder there.'
    : 'good. the ladder keeps climbing on schedule.'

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
      {failed && <p className="text-status-danger-ink text-xs">Not saved. Tap again to retry.</p>}
    </div>
  )
}
