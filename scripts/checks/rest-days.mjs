// Rest days and the weekly streak (FOR-564). Its own file, so reverting the
// feature does not take the check with it.
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import gridModule from '../../src/components/MonthGrid.tsx'
process.env.TZ = 'America/Denver'
const { readTrainedDays, restDays, trainedThisWeek, weekStreak } = await import('../../src/lib/rest.ts')
const { monthRows, yesterdayRest } = await import('../../src/lib/month.ts')

let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }
const d = (n) => `2026-12-${String(n).padStart(2, '0')}`
const at = (n, h = 12) => new Date(2026, 11, n, h).toISOString()
const rest = (n, on = true) => ({ date: d(n), spirit_state: null, mind_state: { restDay: on } })
const now = new Date(2026, 11, 20, 10) // a Sunday

// ── the mark ──────────────────────────────────────────────────────────────
ok('only a day marked true is a rest day', [...restDays([rest(1), rest(2, false), { date: d(3), mind_state: null }, { date: d(4), mind_state: { restDay: 'yes' } }], [])].join() === d(1))
ok('training on a rest day wins over the mark', restDays([rest(1)], [d(1)]).size === 0)

// ── the month ─────────────────────────────────────────────────────────────
{
  const stack = [
    { practiceId: 'box', title: 'About 90 minutes, most days', slot: 'training', addedAt: at(1), removedAt: null },
    { practiceId: 'li', title: 'Daily session in the Li app', slot: 'training', addedAt: at(1), removedAt: null },
  ]
  const input = {
    month: { y: 2026, m: 12 }, stack, hasProgram: true, now,
    ticks: [{ ref_id: 'box', created_at: at(2) }, { ref_id: 'box', created_at: at(4) }],
    sessions: [{ created_at: at(2), audible: false }, { created_at: at(5), audible: true }],
    days: [rest(3), rest(4), rest(5), rest(20)],
  }
  const rows = monthRows(input)
  const row = (k) => rows.find(r => r.key === k)
  const box = row('habit:box'), tr = row('training')
  ok('a rest day shows as rest on the training habit and the training line', box.marks[2] === 'rest' && tr.marks[2] === 'rest')
  ok('a tick wins, on the habit it belongs to', box.marks[3] === 'done')
  ok('a session or an audible wins', tr.marks[4] === 'audible' && box.marks[4] === 'open')
  ok('a rest day is not in the total', box.done === 2 && box.of === 18 && monthRows({ ...input, days: [] }).find(r => r.key === 'habit:box').of === 19)
  ok('today can be a rest day', box.marks[19] === 'rest')
  ok('other habits and lines are still asked for', row('habit:li').marks[2] === 'open' && row('evening').marks[2] === 'open')
  const Grid = gridModule.default ?? gridModule
  const html = renderToStaticMarkup(createElement(Grid, { rows, dayCount: 31, today: 20 }))
  ok('the grid draws it and says it', html.includes('data-mark="rest"') && html.includes('rest day on 3, 20'))
  const y = (o) => yesterdayRest({ ...input, ...o }, now)
  ok('yesterday can be marked, and shows its mark', y({}).rest === false && y({}).day === d(19) && y({ days: [rest(19)] }).rest === true)
  ok('not when he trained yesterday, or has no training habit', y({ ticks: [{ ref_id: 'box', created_at: at(19) }] }) === null && y({ sessions: [{ created_at: at(19), audible: true }] }) === null && y({ stack: [stack[1]] }) === null)
}

// ── the weekly streak ─────────────────────────────────────────────────────
{
  // Weeks run Monday to Sunday: Dec 14-20, 7-13, Nov 30-Dec 6.
  const w = (...ns) => ns.map(d)
  const full = [...w(7, 9, 11, 13), ...w(1, 2, 4, 5)]
  ok('days off inside a week do not break it', weekStreak(full, now) === 2)
  ok('the week he is in cannot break it', weekStreak([...full, ...w(14, 15)], now) === 2)
  ok('and adds to it at 4 days', weekStreak([...full, ...w(14, 15, 17, 18)], now) === 3)
  ok('a past week of 3 ends it', weekStreak([...w(7, 9, 11), ...w(1, 2, 4, 5), ...w(14, 15, 17, 18)], now) === 1)
  ok('two workouts on one day are one day', weekStreak(w(7, 7, 9, 11), now) === 0)
  ok('no days, no streak', weekStreak([], now) === 0)
  ok('Sunday belongs to the week before Monday', trainedThisWeek(w(13, 14, 20, 21), now) === 2)
  ok('it runs across a clock change', weekStreak(['2026-10-26', '2026-10-28', '2026-10-30', '2026-11-01', '2026-11-02', '2026-11-04', '2026-11-06', '2026-11-08'], new Date(2026, 10, 9, 0, 30)) === 2)
}

// ── what counts as a workout ──────────────────────────────────────────────
{
  const db = (tables, bad) => ({ from: (t) => {
    const f = []
    const q = { select: () => q, order: () => q, in: (k, v) => { f.push(r => v.includes(r[k])); return q }, eq: (k, v) => { f.push(r => r[k] === undefined || r[k] === v); return q },
      then: (res) => res(t === bad ? { data: null, error: { message: 'x' } } : { data: (tables[t] ?? []).filter(r => f.every(x => x(r))), error: null }) }
    return q
  } })
  const tables = {
    workout_logs: [{ created_at: at(7, 23) }, { created_at: at(9) }],
    practice_stack: [{ practice_id: 'box', slot: 'training', added_at: at(1), removed_at: null, practice_practices: { title: 'About 90 minutes, most days' } }, { practice_id: 'li', slot: 'training', added_at: at(1), removed_at: null, practice_practices: { title: 'Li app' } }],
    practice_checkins: [{ ref_id: 'box', created_at: at(9) }, { ref_id: 'box', created_at: at(10) }, { ref_id: 'li', created_at: at(11) }],
  }
  ok('sessions and the training box, once a day, on the local day', (await readTrainedDays(db(tables), 'u')).sort().join() === [d(7), d(9), d(10)].join())
  // Codex: replacing the habit rewrote the weeks before it.
  const habit = (id, from, to, title) => ({ practice_id: id, slot: 'training', added_at: at(from), removed_at: to && at(to), practice_practices: { title } })
  const swap = {
    practice_stack: [habit('new', 14, null, 'Lift weights'), habit('box', 1, 14, 'About 90 minutes, most days'), habit('li', 1, null, 'About 20 minutes')],
    practice_checkins: [...[7, 9, 11, 13, 14].map(n => ({ ref_id: 'box', created_at: at(n) })), { ref_id: 'new', created_at: at(16) }, { ref_id: 'li', created_at: at(17) }],
  }
  const kept = await readTrainedDays(db(swap), 'u')
  ok('replacing the training habit keeps the weeks before it', weekStreak(kept, now) === 1 && [...kept].sort().join() === [7, 9, 11, 13, 14, 16].map(d).join())
  const stack = swap.practice_stack.map(r => ({ practiceId: r.practice_id, title: r.practice_practices.title, slot: r.slot, addedAt: r.added_at, removedAt: r.removed_at }))
  const month = monthRows({ month: { y: 2026, m: 12 }, stack, ticks: swap.practice_checkins, sessions: [], days: [rest(8), rest(9), rest(15)], hasProgram: true, now })
  const marks = (k) => month.find(r => r.key === k).marks
  ok('and its rest days, on the habit he had then', marks('habit:box')[7] === 'rest' && marks('habit:box')[8] === 'done' && marks('habit:new')[14] === 'rest' && marks('habit:li')[7] === 'open')
  ok('a failed read is no answer, not a streak of 0', (await Promise.all(Object.keys(tables).map(t => readTrainedDays(db(tables, t), 'u')))).every(x => x === null))
}

// ── a failed read on screen ───────────────────────────────────────────────
{
  const src = (p) => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8')
  const vitals = src('components/BodyVitals.tsx')
  ok('Profile and the schedule show no number when the days did not load',
    (vitals.match(/label=\{failed \? '–'/g) ?? []).length === 2 && vitals.includes('{failed ? (') && src('app/profile/page.tsx').includes("{stats.streak ?? '–'}") && src('app/schedule/page.tsx').includes("{streak ?? '–'}"))
}

console.log(`${checks - fails}/${checks} rest day checks passed`)
process.exit(fails ? 1 : 0)
