// Runnable check for src/lib/analytics/maxTrend.ts — the max trend chart.
//   npx tsx scripts/checks/max-trend.mjs
//
// Andrew 2026-11-30: maxes over time for back squat, bench, deadlift, snatch,
// clean, jerk and push press. The rules pinned here are the ones a chart can
// get wrong without anyone noticing: a variation drawn as the lift, a missed
// single counted as a max, two sets on one day drawn as two points.

const { trendLiftFor, estimatedSeries, recordedSeries, TREND_LIFTS } = await import('../../src/lib/analytics/maxTrend.ts')

let pass = 0
const fails = []
const ok = (label, cond, detail) => { if (cond) pass++; else fails.push(label + (detail ? ` — ${detail}` : '')) }
const eq = (label, a, b) => ok(label, JSON.stringify(a) === JSON.stringify(b), `got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`)

// The seven lifts he named, in his order.
eq('the picker is the seven lifts Andrew named', TREND_LIFTS.map((l) => l.key),
  ['back_squat', 'bench', 'deadlift', 'snatch', 'clean', 'jerk', 'push_press'])

// Names: the lift itself feeds it; variations and complexes do not.
eq('Back Squat is the back squat', trendLiftFor('Back Squat'), 'back_squat')
eq('a tempo back squat is not', trendLiftFor('Tempo Back Squat (3s down)'), null)
eq('a pause front squat is not', trendLiftFor('Pause Front Squat'), null)
eq('Bench Press is bench', trendLiftFor('Bench Press'), 'bench')
eq('1¼ bench is not', trendLiftFor('1¼ Bench Press'), null)
eq('DB bench is not', trendLiftFor('DB Bench Press'), null)
eq('Deadlift is deadlift', trendLiftFor('Deadlift'), 'deadlift')
eq('a deficit deadlift is not', trendLiftFor('Deficit Deadlift'), null)
eq('Romanian deadlift is not', trendLiftFor('Romanian Deadlift'), null)
eq('Snatch is snatch', trendLiftFor('Snatch'), 'snatch')
eq('a snatch pull is not', trendLiftFor('Snatch Pull'), null)
eq('Power Clean is clean', trendLiftFor('Power Clean'), 'clean')
eq('a clean pull is not', trendLiftFor('Clean Pull'), null)
eq('a clean + jerk complex is not', trendLiftFor('Clean + 2 Jerks'), null)
eq('Push Jerk is jerk', trendLiftFor('Push Jerk'), 'jerk')
eq('a clean + push jerk complex is not', trendLiftFor('Power Clean + Push Jerk (1+1)'), null)
eq('Push Press is push press', trendLiftFor('Push Press'), 'push_press')
eq('a pause push press is not', trendLiftFor('Pause Push Press (in the dip)'), null)
eq('overhead press is none of them', trendLiftFor('Overhead Press'), null)

const s = (name, lb, reps, at, extra = {}) =>
  ({ block_name: name, weight_lbs: lb, reps, completed: true, log_type: 'strength_set', created_at: at, ...extra })

const rows = [
  s('Back Squat', 300, 5, '2026-08-01T13:00:00Z'),   // e1rm 350
  s('Back Squat', 320, 3, '2026-08-01T13:10:00Z'),   // e1rm 352, the day's best
  s('Back Squat', 330, 3, '2026-09-01T13:00:00Z'),   // 363
  s('Back Squat', 200, 12, '2026-09-05T13:00:00Z'),  // over 10 reps: no estimate
  s('Back Squat', 999, 1, '2026-09-06T13:00:00Z', { completed: false }),
  s('Tempo Back Squat (3s down)', 305, 5, '2026-09-07T13:00:00Z'),
  s('Snatch', 200, 1, '2026-09-02T13:00:00Z', { lights: 3 }),
  s('Snatch', 210, 1, '2026-09-02T13:05:00Z', { lights: 0 }),  // a miss
]
eq('one point per day, the day\'s best e1RM, oldest first',
  estimatedSeries(rows, 'back_squat').map((p) => [p.at, p.value]),
  [['2026-08-01', 352], ['2026-09-01', 363]])
eq('the point names the set behind it', estimatedSeries(rows, 'back_squat')[0].detail, '320 × 3')
eq('estimates are whole pounds', estimatedSeries([s('Bench Press', 205, 4, '2026-08-02T13:00:00Z')], 'bench').map((p) => p.value), [232])
// One evening session that crosses UTC midnight is one day, on his calendar.
process.env.TZ = 'America/Denver'
eq('a Denver evening session is one day, dated his day',
  estimatedSeries([s('Deadlift', 400, 3, '2026-10-06T23:40:00Z'), s('Deadlift', 410, 3, '2026-10-07T00:20:00Z')], 'deadlift').map((p) => [p.at, p.value]),
  [['2026-10-06', 451]])
process.env.TZ = 'UTC'
eq('a missed snatch is not a max', estimatedSeries(rows, 'snatch').map((p) => p.value), [200])

const hist = [
  { lift_key: 'clean_jerk', value_lbs: '275', recorded_at: '2026-11-23T21:47:00Z' },
  { lift_key: 'clean_jerk', value_lbs: '260', recorded_at: '2026-07-17T10:00:00Z' },
  { lift_key: 'power_clean', value_lbs: '220', recorded_at: '2026-07-17T10:00:00Z' },
]
eq('the clean reads the clean & jerk max, oldest first', recordedSeries(hist, 'clean').map((p) => p.value), [260, 275])
eq('jerk has no recorded max to draw', recordedSeries(hist, 'jerk'), [])
eq('push press has no recorded max to draw', recordedSeries(hist, 'push_press'), [])

console.log('')
console.log('  ── max trend ' + '─'.repeat(48))
if (fails.length) { for (const f of fails) console.log('  ✗ ' + f); process.exit(1) }
console.log(`  ✓ ${pass} checks — the lift itself, best per day, misses left out, recorded maxes stepped`)
