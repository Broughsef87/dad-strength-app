// A tick lands on the day he meant when the clocks change (FOR-531), and a
// skip asks the database to move the week (FOR-496). Runs the code in Denver
// time. The database side is proved in scripts/proofs/small-race-fixes.sql.
process.env.TZ = 'America/Denver'
const { localDay } = await import('../../src/lib/today.ts')
const { checkInHabit } = await import('../../src/lib/practice/checkin.ts')
const { advanceAfterSkip } = await import('../../src/lib/programs/advance.ts')
const { scheduledDayNumbers } = await import('../../src/lib/programs/schedule.ts')
const { PROGRAMS } = await import('../../src/lib/programs/index.ts')

let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }

const at = (...a) => new Date(...a)
const hours = d => (Date.parse(d.until) - Date.parse(d.since)) / 3_600_000
const spring = localDay(at(2027, 2, 14, 12)), fall = localDay(at(2027, 10, 7, 12))
ok('the spring day is 23 hours, the fall day 25, a plain day 24', hours(spring) === 23 && hours(fall) === 25 && hours(localDay(at(2027, 5, 1, 9))) === 24)

function fake() {
  const rows = []
  const db = { from(t) {
    const f = []; let op = 'select', p
    const run = () => {
      if (t === 'practice_stack') return { data: [{ id: 's', added_at: '2026-01-01T00:00:00Z' }], error: null }
      if (op === 'insert') { rows.push({ created_at: db.now.toISOString(), ...p }); return { data: [p], error: null } }
      const hit = rows.filter(r => f.every(g => g(r)))
      if (op === 'delete') hit.forEach(r => rows.splice(rows.indexOf(r), 1))
      return { data: hit, error: null }
    }
    const b = { select: () => b, eq: () => b, is: () => b, limit: () => b,
      gte: (k, v) => (f.push(r => Date.parse(r[k]) >= Date.parse(v)), b), lt: (k, v) => (f.push(r => Date.parse(r[k]) < Date.parse(v)), b),
      insert: v => (op = 'insert', p = v, b), delete: () => (op = 'delete', b), then: (a, z) => Promise.resolve(run()).then(a, z) }
    return b
  } }
  return { rows, db }
}
const tick = (s, now, day, done = true) => { s.db.now = now; return checkInHabit(s.db, s.db, 'dad', 'h', done, day.since, now, day.until) }
const on = (r, d) => new Date(r.created_at).toDateString() === d.toDateString()

{ // 00:30 on the 15th, ticking the 14th.
  const s = fake(), now = at(2027, 2, 15, 0, 30)
  const r = await tick(s, now, spring)
  ok('spring: just after midnight, yesterday\'s tick lands on yesterday', r.ok && s.rows.length === 1 && on(s.rows[0], at(2027, 2, 14)))
  await tick(s, now, localDay(now))
  await tick(s, now, spring, false)
  ok('spring: unticking yesterday leaves today\'s tick', s.rows.length === 1 && on(s.rows[0], now))
}
{ // 23:30 on the 25-hour day itself.
  const s = fake(), now = at(2027, 10, 7, 23, 30)
  await tick(s, now, fall)
  const again = await tick(s, now, fall)
  ok('fall: the last hour is today, and a second tick finds the first', again.ok && s.rows.length === 1 && on(s.rows[0], now) && s.rows[0].created_at === now.toISOString())
  await tick(s, now, fall, false)
  ok('fall: a tick from the last hour can be taken back', s.rows.length === 0)
}
{
  const s = fake(), now = at(2027, 5, 2, 0, 30), y = localDay(at(2027, 5, 1))
  const bad = [{ ...y, until: localDay(now).until }, { ...y, until: y.since }, { ...y, until: 'soon' }]
  const got = []
  for (const d of bad) got.push(await tick(s, now, d))
  ok('an end that is not one day on is refused, and writes nothing', got.every(r => !r.ok) && s.rows.length === 0)
  const old = await tick(s, now, { since: y.since, until: undefined })
  ok('an app loaded before this still works', old.ok && s.rows.length === 1 && on(s.rows[0], at(2027, 5, 1)))
}

{
  const calls = [], program = PROGRAMS['hybrid-dad']
  const db = { rpc: async (n, a) => (calls.push([n, a]), { error: null }) }
  await advanceAfterSkip(db, '2026-12-01T00:00:00Z', program, 13)
  ok('a skip sends the run, the week and what that week schedules', calls.length === 1 && calls[0][0] === 'advance_week_if_done' &&
    JSON.stringify(calls[0][1]) === JSON.stringify({ p_started_at: '2026-12-01T00:00:00Z', p_week: 13, p_scheduled: scheduledDayNumbers(program, 13) }))
  ok('a refusal is not swallowed', await advanceAfterSkip({ rpc: async () => ({ error: { message: 'no' } }) }, null, program, 1).then(() => false, () => true))
}

console.log(`day-edges: ${checks - fails}/${checks} passed`)
if (fails) process.exit(1)
