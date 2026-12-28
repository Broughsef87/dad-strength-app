// The one read behind the month tracker, for the card on Today and the /month
// page. Every record it shows is read here; a failed read of any of them is a
// failure, never a month of blanks.
import type { SupabaseClient } from '@supabase/supabase-js'
import { isAudible, type Completion } from './programs/completion'
import type { Slot } from './practice/types'
import { monthBounds, monthDays, type DayRow, type Month, type MonthInput, type StackSpan } from './month'

export type MonthData = Omit<MonthInput, 'now'> & { order: string[] }

export async function readMonth(supabase: SupabaseClient, userId: string, mo: Month): Promise<MonthData | null> {
  const { from, to } = monthBounds(mo)
  const keys = monthDays(mo)
  const [st, ck, tr, dc, pg, od] = await Promise.all([
    supabase.from('practice_stack').select('practice_id, slot, added_at, removed_at, practice_practices(title)').eq('user_id', userId).order('position'),
    supabase.from('practice_checkins').select('ref_id, created_at').eq('user_id', userId).eq('kind', 'habit_done').gte('created_at', from).lt('created_at', to),
    supabase.from('ares_session_logs').select('id, notes, log_type, created_at').eq('user_id', userId).eq('log_type', 'session_complete').gte('created_at', from).lt('created_at', to),
    supabase.from('daily_checkins').select('date, spirit_state, mind_state').eq('user_id', userId).gte('date', keys[0]).lte('date', keys[keys.length - 1]),
    supabase.from('user_programs').select('id').eq('user_id', userId).eq('status', 'active').limit(1),
    supabase.from('month_order').select('keys').eq('user_id', userId).limit(1),
  ])
  if (st.error || ck.error || tr.error || dc.error || pg.error || od.error) return null
  return {
    month: mo,
    stack: ((st.data ?? []) as unknown as { practice_id: string; slot: Slot; added_at: string; removed_at: string | null; practice_practices: { title: string } | null }[])
      .map((r): StackSpan => ({ practiceId: r.practice_id, title: r.practice_practices?.title ?? 'habit', slot: r.slot, addedAt: r.added_at, removedAt: r.removed_at })),
    ticks: (ck.data ?? []) as MonthData['ticks'],
    sessions: ((tr.data ?? []) as Completion[]).map(r => ({ created_at: r.created_at, audible: isAudible(r) })),
    days: (dc.data ?? []) as DayRow[],
    hasProgram: (pg.data ?? []).length > 0,
    order: ((od.data ?? []) as { keys: string[] }[])[0]?.keys ?? [],
  }
}

/** Saves the order of the lines. false when it did not land. */
export async function saveMonthOrder(supabase: SupabaseClient, keys: string[]): Promise<boolean> {
  try {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return false
    const { error } = await supabase.from('month_order').upsert({ user_id: user.id, keys, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
    return !error
  } catch { return false }
}
