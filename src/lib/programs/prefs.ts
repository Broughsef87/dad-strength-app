// ── Program preference lists, edited one entry at a time (FOR-378) ────────────
//
// user_programs.preferences is one jsonb object that several screens write:
// deload weeks, ramp restarts, skipped days, dismissed checks, knee scores.
// Writing the whole object from a screen's own copy erased whatever another
// screen saved in between: a schedule tab opened before a knee score was saved
// took that score, and its sprint-ladder drop, away (Codex PR #121 r2).
//
// So no client writes the object. A list key changes through program_pref_list
// (add or remove ONE entry inside the UPDATE, under the row lock), a knee score
// through set_knee_score. Both apply only to the run the screen loaded
// (startedAt). scripts/checks/preferences-writes.mjs fails if a whole-object
// write comes back.

export type PrefListKey =
  | 'deload_weeks' | 'deload_dismissed' | 'deload_checks_dismissed'
  | 'jump_ramp_restarts' | 'skipped_days'

/**
 * Add `elem` to (or remove it from) the list at `key`. Returns the list as the
 * row now holds it, or null when nothing was written: an error, or the run
 * was restarted since the screen loaded.
 */
export async function editPrefList(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  slug: string,
  startedAt: string | null,
  key: PrefListKey,
  elem: unknown,
  add: boolean,
): Promise<unknown[] | null> {
  const { data, error } = await supabase.rpc('program_pref_list', {
    p_slug: slug, p_started_at: startedAt, p_key: key, p_elem: elem, p_add: add,
  })
  if (error || !Array.isArray(data)) return null
  return data
}

export const numbers = (v: unknown[] | null): number[] =>
  (v ?? []).filter((n): n is number => typeof n === 'number')
