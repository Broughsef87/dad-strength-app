// Runnable check for src/lib/analytics/tonnage.ts — the load card's numbers.
//   npx tsx scripts/checks/tonnage-board.mjs
//
// Andrew 2026-11-30 asked for four numbers: all time, this program, this week
// (the program's week) and last session, plus a per-session graph. The card
// once showed him "week 8" from a program he had left, because week numbers
// restart on every run. These assertions pin the scoping, not just the sums.

const { tonnageBoard } = await import('../../src/lib/analytics/tonnage.ts')

let pass = 0
const fails = []
const ok = (label, cond, detail) => {
  if (cond) pass++
  else fails.push(label + (detail ? ` — ${detail}` : ''))
}
const eq = (label, a, b) => ok(label, Object.is(a, b), `got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`)

const row = (week, day, lb, reps, at, extra = {}) => ({
  log_type: 'strength_set', completed: true, week_number: week, day_number: day,
  weight_lbs: lb, reps, created_at: at, ...extra,
})

// An old run that reached week 8, then a new run started 11-23 now in week 2.
const OLD = [
  row(7, 1, 300, 5, '2026-10-20T13:00:00Z'),
  row(8, 1, 200, 5, '2026-10-26T13:00:00Z'),   // the "week 8" that leaked
  row(8, 3, 100, 10, '2026-10-28T13:00:00Z'),
]
const RUN_START = '2026-11-23T21:47:27Z'
const NEW = [
  row(1, 1, 225, 5, '2026-11-24T13:00:00Z'),
  row(1, 1, 225, 5, '2026-11-24T13:05:00Z'),
  row(1, 3, 135, 8, '2026-11-26T13:00:00Z'),
  row(2, 1, 245, 5, '2026-11-30T13:00:00Z'),
  row(2, 1, 245, 5, '2026-11-30T13:06:00Z'),
]
const TRAPS = [
  row(2, 1, 245, 5, '2026-11-30T13:07:00Z', { completed: false }),      // not done
  row(2, 1, 0, 10, '2026-11-30T13:08:00Z'),                              // bodyweight
  row(2, 1, 245, 5, '2026-11-30T13:09:00Z', { log_type: 'velocity' }),   // not a strength set
  row(2, 1, 9999, 5, '2026-11-30T13:10:00Z'),                            // corrupt
  row(2, 1, '135', '3', '2026-11-30T13:11:00Z'),                         // numerics as strings count
]
const ALL = [...OLD, ...NEW, ...TRAPS]
const RUN = ALL.filter((r) => r.created_at >= RUN_START)

const b = tonnageBoard(ALL, RUN, 2)
const sum = (rs) => rs.reduce((t, r) => t + Number(r.weight_lbs) * Number(r.reps), 0)

eq('all time counts every program and run', b.allTime, sum(OLD) + sum(NEW) + 135 * 3)
eq('all time set count', b.allTimeSets, OLD.length + NEW.length + 1)
eq('this program is the current run only', b.program, sum(NEW) + 135 * 3)
eq('this week is the run\'s week 2, not any earlier run\'s week', b.thisWeek, 245 * 5 * 2 + 135 * 3)
eq('this week set count', b.thisWeekSets, 3)
ok('the old run\'s week 8 is nowhere in this program', !b.runSessions.some((s) => s.week === 8))
eq('one column per session of this run', b.runSessions.length, 3)
eq('sessions are oldest first', b.runSessions.map((s) => `${s.week}.${s.day}`).join(','), '1.1,1.3,2.1')
eq('last session is today\'s', `${b.lastSession?.week}.${b.lastSession?.day}`, '2.1')
eq('last session tonnage', b.lastSession?.tonnage, 245 * 5 * 2 + 135 * 3)

// A fresh run with nothing logged: program and week are zero, last session is
// still the most recent day of training, and nothing from before counts as this run.
const fresh = tonnageBoard(OLD, [], 1)
eq('a fresh run reads zero for this program', fresh.program, 0)
eq('a fresh run reads zero for this week', fresh.thisWeek, 0)
eq('a fresh run has no run sessions', fresh.runSessions.length, 0)
eq('last session falls back to the most recent day trained', fresh.lastSession?.at, '2026-10-28T13:00:00Z')
eq('all time still counts the history', fresh.allTime, sum(OLD))

// Week 1 of the run has the same week/day numbers as the old run's week 1;
// two runs never merge into one session.
const clash = tonnageBoard(
  [row(1, 1, 100, 1, '2026-07-01T13:00:00Z'), row(1, 1, 100, 1, '2026-12-01T13:00:00Z')],
  [row(1, 1, 100, 1, '2026-12-01T13:00:00Z')], 1)
eq('a previous run\'s week 1 day 1 is not this run\'s', clash.runSessions[0]?.tonnage, 100)

console.log('')
console.log('  ── tonnage board ' + '─'.repeat(44))
if (fails.length) {
  for (const f of fails) console.log('  ✗ ' + f)
  process.exit(1)
}
console.log(`  ✓ ${pass} checks — all time spans every run; program, week and sessions are this run only`)
