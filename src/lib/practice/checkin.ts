// Ticking a habit on the home Today list (FOR-455). A tick writes one
// practice_checkins row (kind habit_done, ref_id = the practice) for the day;
// an untick takes that day's row back out. The day starts at `since`, the dad's
// local midnight as his phone reads it, so the list and the write agree on
// what "today" is.
//
// practice_checkins has no delete policy (spec 3: dropped is a status, not a
// delete). An untick is not a drop: it says "I didn't do this today after all",
// and a row left behind would count a habit done that wasn't. So the untick
// goes through the service-role client, scoped to this user, this habit and
// this day, and nothing older than yesterday can be reached.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { ActionResult } from './actions'

/**
 * How far back `since` may reach: yesterday's local midnight, so the month page
 * can add a tick he forgot (FOR-529). That is always under 48 hours ago, and
 * the midnight before it never is, even just after midnight (Codex, PR #150).
 * On the one 25-hour day a year, its last hour is refused rather than let in.
 */
export const MAX_DAY_MS = 48 * 60 * 60 * 1000

/** `since` must be a real time, not in the future, and no older than yesterday. */
export function validSince(since: string, now: Date): boolean {
  const t = Date.parse(since)
  if (Number.isNaN(t)) return false
  return t <= now.getTime() && now.getTime() - t < MAX_DAY_MS
}

export async function checkInHabit(
  db: SupabaseClient, admin: SupabaseClient, userId: string,
  practiceId: string, done: boolean, since: string, now: Date = new Date(), ends?: string,
): Promise<ActionResult> {
  if (!validSince(since, now)) return { ok: false, code: 'refused', message: 'That day has passed. Reload and try again.' }

  // The day ends at the next local midnight, which only his phone knows: 23 or
  // 25 hours on when the clocks change (FOR-531). An app loaded before that
  // was sent gets 24. A request held across midnight with yesterday's start
  // must not reach today's tick (Codex r2).
  const hours = ends === undefined ? 24 : (Date.parse(ends) - Date.parse(since)) / 3_600_000
  if (!(hours >= 23 && hours <= 25)) return { ok: false, code: 'refused', message: 'That day has passed. Reload and try again.' }
  const until = new Date(Date.parse(since) + hours * 3_600_000).toISOString()
  // A day that is over takes its tick at its own midday. Stamped now, a tick
  // for yesterday would land on today (FOR-529).
  const over = Date.parse(until) <= now.getTime()

  // Only a habit in his live stack can be ticked.
  const live = await db.from('practice_stack').select('id, added_at').eq('user_id', userId).eq('practice_id', practiceId).is('removed_at', null).limit(1)
  if (live.error) return { ok: false, code: 'db', message: 'Couldn\'t save that. Try again.' }
  if (!Array.isArray(live.data) || live.data.length === 0) return { ok: false, code: 'not_found', message: 'That habit is not in your stack any more.' }
  if (done && over && Date.parse((live.data[0] as { added_at?: string }).added_at ?? '') >= Date.parse(until)) {
    return { ok: false, code: 'refused', message: 'That habit was not in your stack yet that day.' }
  }

  const today = await db.from('practice_checkins').select('id')
    .eq('user_id', userId).eq('kind', 'habit_done').eq('ref_id', practiceId).gte('created_at', since).lt('created_at', until)
  if (today.error) return { ok: false, code: 'db', message: 'Couldn\'t save that. Try again.' }
  const rows = (today.data ?? []) as { id: string }[]

  if (done) {
    if (rows.length > 0) return { ok: true, message: 'Done for today.' }
    const ins = await db.from('practice_checkins').insert({
      user_id: userId, kind: 'habit_done', ref_id: practiceId,
      ...(over ? { created_at: new Date(Date.parse(since) + 12 * 60 * 60 * 1000).toISOString() } : {}),
    }).select('id')
    if (ins.error) return { ok: false, code: 'db', message: 'Couldn\'t save that. Try again.' }
    return { ok: true, message: over ? 'Done for that day.' : 'Done for today.' }
  }

  if (rows.length === 0) return { ok: true, message: 'Not done today.' }
  const del = await admin.from('practice_checkins').delete()
    .eq('user_id', userId).eq('kind', 'habit_done').eq('ref_id', practiceId).gte('created_at', since).lt('created_at', until)
  if (del.error) return { ok: false, code: 'db', message: 'Couldn\'t save that. Try again.' }
  return { ok: true, message: 'Not done today.' }
}
