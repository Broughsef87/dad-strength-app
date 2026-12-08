'use client'

import { useState } from 'react'
import { editPrefList, numbers } from '../lib/programs/prefs'

// THE MISS-TREND QUESTION (FOR-337). Misses on the snatch and clean & jerk are
// how Andrew knows he needs a deload, so a run of them asks the question. It
// never acts on its own: "yes" marks next week as a deload exactly the way the
// toggle on the program page does (preferences.deload_weeks), and "not yet"
// puts the question away for that week (preferences.deload_dismissed).
export default function DeloadAsk({ supabase, slug, startedAt, week, onAnswered }: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any
  slug: string
  /** user_programs.started_at of the run the page loaded (FOR-378). */
  startedAt: string | null
  /** The week the deload would be: next week. */
  week: number
  onAnswered: (key: 'deload_weeks' | 'deload_dismissed', weeks: number[]) => void
}) {
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  const answer = async (key: 'deload_weeks' | 'deload_dismissed') => {
    if (saving) return
    setSaving(true)
    setFailed(false)
    // One week added inside the UPDATE, on the run the page loaded, so nothing
    // else on the row (knee scores, ramp restarts, the other list) is written
    // from a stale copy (FOR-378).
    const list = await editPrefList(supabase, slug, startedAt, key, week, true)
    setSaving(false)
    if (list == null) { setFailed(true); return }
    const next = numbers(list)
    onAnswered(key, next)
  }

  return (
    <div className="border border-status-danger-fill/40 bg-status-danger-fill/5 rounded-lg px-4 py-3 space-y-2.5">
      <p className="text-sm text-foreground">Misses are trending up. Take next week as a deload?</p>
      <p className="text-xs text-muted-foreground">
        Week {week} would run lighter. You can undo it on the program page.
      </p>
      <div className="flex gap-2">
        <button type="button" disabled={saving} onClick={() => answer('deload_weeks')}
          className="pill-volt text-xs px-4 py-1.5 disabled:saturate-[.15]">
          yes, deload
        </button>
        <button type="button" disabled={saving} onClick={() => answer('deload_dismissed')}
          className="pill-quiet text-xs px-4 py-1.5">
          not yet
        </button>
      </div>
      {failed && <p className="text-status-danger-ink text-xs">Not saved. Tap again to retry.</p>}
    </div>
  )
}
