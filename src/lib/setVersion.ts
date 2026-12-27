// A set save can lose its reply, look failed, and still land after a newer one
// (FOR-513). So an update names the version it read and raises it by one: once
// any other save has landed, the late one matches no row and changes nothing.
import type { SupabaseClient } from '@supabase/supabase-js'

type Row = { id: string; version: number }
type Result = { error: { code?: string; message?: string } | null }

/** Update one set row if nothing has saved it since it was read. No data back means it had moved on. */
export function updateSet(db: SupabaseClient, table: 'workout_logs' | 'ares_session_logs',
  read: Row, fields: Record<string, unknown>, columns = 'id') {
  return db.from(table).update({ ...fields, version: read.version + 1 })
    .match({ id: read.id, version: read.version }).select(columns).maybeSingle()
}

/**
 * Save one program log row. A late first insert is refused by the table's
 * unique key, which holds the slot in some databases and not in others, so a
 * refused insert looks again for whichever row holds the place.
 */
export async function saveSessionSet(db: SupabaseClient, input: Record<string, unknown>): Promise<Result> {
  const row: Record<string, unknown> = { slot: null, ...input }
  const lookup = () => {
    const q = db.from('ares_session_logs').select('id, slot, version')
      .match({ user_id: row.user_id, generated_workout_id: row.generated_workout_id, block_name: row.block_name })
    return row.set_number == null ? q.is('set_number', null) : q.eq('set_number', row.set_number)
  }
  type Found = Row & { slot: string | null }
  const update = async (found: Found): Promise<Result> => {
    const { data, error } = await updateSet(db, 'ares_session_logs', found, row)
    return { error: error ?? (data ? null : { message: 'This set changed while it was saving. Try again.' }) }
  }

  const before = await lookup()
  if (before.error) return before
  const own = (before.data as Found[]).find(r => r.slot === row.slot)
  if (own) return update(own)
  const { error } = await db.from('ares_session_logs').insert(row)
  if (error?.code !== '23505') return { error }
  const after = await lookup()
  if (after.error) return after
  const found = after.data as Found[]
  const holder = found.find(r => r.slot === row.slot) ?? found[0]
  return holder ? update(holder) : { error }
}
