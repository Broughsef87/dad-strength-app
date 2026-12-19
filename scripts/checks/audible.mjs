// FOR-493. Exercise the real session lookup, finish boundary and readers without a database.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PROGRAMS } from '../../src/lib/programs/index.ts'
import { nextOpenDay, weekFinished } from '../../src/lib/programs/advance.ts'
import { scheduledDayNumbers } from '../../src/lib/programs/schedule.ts'
import { finishSession, undoAudible, audibleDetails, isToday, AUDIBLE } from '../../src/lib/programs/completion.ts'
import { adherence, liftTrends, weeklyLoad } from '../../src/lib/analytics/training.ts'

const program = PROGRAMS['hybrid-dad']
const days = scheduledDayNumbers(program, 13)
const run = { program, week: 13, day: days[0], startedAt: '2026-12-01T00:00:00Z' }
const calls = []
const workout = { id: 'row', workout_data: { plan: { items: ['existing'] } } }
let existing = null, conflict = false, failure = null
const db = {
  from(table) {
    assert.equal(table, 'generated_workouts')
    const query = {
      select() { return query }, eq(k, v) { calls.push([k, v]); return query },
      gte(k, v) { calls.push([k, v]); return query }, order() { return query },
      limit() { return { data: existing ? [existing] : [] } },
      insert(payload) { calls.push(['insert', payload]); existing = workout; return query },
      single() { return conflict ? { error: { code: '23505' } } : { data: workout } },
    }
    return query
  },
  async rpc(name, args) { calls.push([name, args]); return { error: failure } },
}
const save = (args = run, input = { note: ' 45 min ruck ', minutes: 45 }) =>
  finishSession(db, 'user', args, { audible: input })

await assert.rejects(save({ ...run, day: 7 }), /rest/i)
for (const minutes of [0, -1, 1.5, NaN, 1441]) await assert.rejects(save(run, { note: '', minutes }), /minutes/i)
assert.equal(calls.length, 0)
await save()
assert(calls.some(([k,v]) => k === 'created_at' && v === run.startedAt))
assert.equal(calls.filter(([k]) => k === 'insert').length, 1)
const [rpc, args] = calls.at(-1)
assert.equal(rpc, 'finish_training_session')
assert.equal(args.p_workout, 'row')
assert.equal(args.p_started_at, run.startedAt)
assert.deepEqual(args.p_scheduled, days)
assert.deepEqual(args.p_audible, { note: '45 min ruck', minutes: 45 })
await save(run, { note: '', minutes: null })
assert.equal(calls.filter(([k]) => k === 'insert').length, 1)
assert.deepEqual(calls.at(-1)[1].p_audible, { note: '', minutes: null })
existing = null
conflict = true
await save()
assert.equal(calls.at(-1)[1].p_workout, 'row')
await finishSession(db, 'user', run, { workoutId: 'normal', upsert: assert.fail })
assert.equal(calls.at(-1)[0], rpc)
assert.equal(calls.at(-1)[1].p_audible, null)
failure = { message: 'Already finished' }
await assert.rejects(save(), /Already finished/)
failure = { code: 'PGRST202', message: 'missing function' }
await assert.rejects(save(), /unavailable/i)
await assert.rejects(finishSession(db, 'user', run, { workoutId: 'normal', upsert: async row => {
  assert.equal(row.log_type, 'session_complete')
  return { error: { message: 'write failed' } }
} }), /write failed/)
// An installation without the RPC must still save and advance a normal
// session. Exercise that fallback all the way through advanceWeekIfDone.
const legacyWrites = []
const legacy = {
  rpc: db.rpc,
  from(table) {
    const query = {
      select() { return query }, eq() { return query }, gte() { return query }, in() { return query },
      maybeSingle() {
        return { data: { started_at: run.startedAt, current_week: run.week,
          preferences: { skipped_days: [{ week: run.week, day: days.at(-1) }] } } }
      },
      data: table === 'generated_workouts' ? [{ id: 'normal' }] : days.slice(0, -1).map(day_number => ({ day_number })),
      upsert(row) { legacyWrites.push([table, row]); return { error: null } },
      update(row) { legacyWrites.push([table, row]); return query },
    }
    return query
  },
}
await finishSession(legacy, 'user', run, { workoutId: 'normal', upsert: async row => {
  legacyWrites.push(['ares_session_logs', row])
  return { error: null }
} })
assert.deepEqual(legacyWrites.map(([table]) => table), ['ares_session_logs', 'workout_logs', 'user_programs'])
assert.equal(legacyWrites[0][1].log_type, 'session_complete')
assert.equal(legacyWrites[1][1].generated_workout_id, 'normal')
assert.equal(legacyWrites[1][1].set_number, 0)
assert.equal(legacyWrites[2][1].current_week, 14)
failure = null

const now = new Date(2026, 11, 19, 23, 59)
const mark = { id: 'sentinel', created_at: now.toISOString(), log_type: 'session_complete', notes: AUDIBLE,
  week_number: 13, day_number: days[0], completed: true, block_name: '__session_complete__' }
assert(isToday(mark.created_at, now))
assert(!isToday(mark.created_at, new Date(2026, 11, 20)))
assert.deepEqual(audibleDetails(JSON.stringify({ audible: args.p_audible })), args.p_audible)
for (const notes of [null, 'junk', '{}', '{"audible":true}']) assert.equal(audibleDetails(notes), null)
await assert.rejects(undoAudible(db, { ...mark, notes: null }, now))
await assert.rejects(undoAudible(db, mark, new Date(2026, 11, 20)))
failure = { message: 'Already undone' }
await assert.rejects(undoAudible(db, mark, now), /Already undone/)
failure = null
await undoAudible(db, mark, now)
assert.equal(calls.at(-1)[0], 'undo_training_audible')
assert.equal(calls.at(-1)[1].p_id, mark.id)
assert.equal(nextOpenDay(program, 13, [days[0]], []), days[1])
assert(weekFinished(program, 13, days.slice(0,-1), [days.at(-1)]))
const sets = [{ ...mark, log_type: 'strength_set', block_name: 'Back Squat', weight_lbs: 200, reps: 4 }]
assert.equal(adherence([mark]).totalSessions, 1)
assert.deepEqual(liftTrends([...sets, mark], {}), liftTrends(sets, {}))
assert.deepEqual(weeklyLoad([...sets, mark], {}, {}), weeklyLoad(sets, {}, {}))

// The runner never applies migrations. Pin the transaction's important predicates too.
const source = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
const sql = source('supabase/migrations/20261219_training_audible.sql')
assert(sql.includes("'" + AUDIBLE + "'"))
assert.match(sql, /for update/i)
assert.match(sql, /if w.day_number = any\(done\)[^]*raise exception 'This session is already done/i)
assert.match(sql, /insert into public.ares_session_logs[^;]*'session_complete'[^;]*'audible:v1'/i)
assert.match(sql, /insert into public.workout_logs[^;]*mark, uid, w.id, p_label, 0, 0, 0, true/i)
assert.match(sql, /advanced_by_audible = case when p_audible is not null then mark end/i)
assert.match(sql, /before update of current_week, program_slug, started_at/i)
assert.match(sql, /advanced_by_audible = p_id/i)
assert.match(sql, /u.current_week = entry.week_number \+ 1/i)
assert.match(sql, /g.created_at >= coalesce\(u.started_at/i)
assert.match(sql, /current_week = .*week_number \+ 1/i)
assert.match(sql, /created_at at time zone p_zone/i)
assert.match(sql, /delete from public.ares_session_logs[^;]*log_type = 'session_complete'[^;]*notes = 'audible:v1'/i)
assert.match(sql, /delete from public.workout_logs[^;]*id = p_id[^;]*set_number = 0/i)
for (const page of ['src/components/TodayCard.tsx', 'src/app/train/[program]/[day]/page.tsx']) {
  assert.match(source(page), /<AudibleAction/)
}
assert.match(source('src/app/history/page.tsx'), /audibleDetails/)
assert.match(source('src/components/TrainingData.tsx'), /\.neq\('log_type', 'session_complete'\)/)
assert.match(source('src/components/FirstWeekChecklist.tsx'), /setReversibleWorkout\(true\)/)
console.log('audible: create, reuse, credit, undo, analytics and transaction guards passed')
