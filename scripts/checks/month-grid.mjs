// The month page (FOR-529). Its own file, so reverting the feature does not
// take the check with it. Runs the grid builder over the three records, the
// habit writer for a forgotten yesterday, and renders the grid.
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import gridModule from '../../src/components/MonthGrid.tsx'
// Local-day edges are the point, so pin a zone that is not UTC.
process.env.TZ = 'America/Denver'
const { addMonths, inOrder, mergeOrder, monthBounds, monthDays, monthRows, readGoals, yesterdayBlocks, yesterdayHabits } = await import('../../src/lib/month.ts')
const { checkInHabit } = await import('../../src/lib/practice/checkin.ts')
const { localMidnightIso } = await import('../../src/lib/today.ts')

let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }

const DEC = { y: 2026, m: 12 }
const at = (d, h = 12, min = 0) => new Date(2026, 11, d, h, min).toISOString()
const now = new Date(2026, 11, 20, 10)
const span = (practiceId, slot, addedAt, removedAt = null) => ({ practiceId, title: practiceId, slot, addedAt, removedAt })
const morning = (d, completed) => ({ date: `2026-12-${String(d).padStart(2, '0')}`, mind_state: null, spirit_state: { morning: { date: `2026-12-${String(d).padStart(2, '0')}`, protocol: { steps: [{ title: 'a' }, { title: 'b' }, { title: 'c' }] }, completed } } })
const base = { month: DEC, stack: [], ticks: [], sessions: [], days: [], hasProgram: true, now }
const get = (input, key) => monthRows({ ...base, ...input }).find(r => r.key === key)

// ── the days ──────────────────────────────────────────────────────────────
ok('December has 31 days, February 2028 has 29', monthDays(DEC).length === 31 && monthDays({ y: 2028, m: 2 }).length === 29)
ok('months step across a year', JSON.stringify(addMonths(DEC, 1)) === JSON.stringify({ y: 2027, m: 1 }))
ok('the month starts and ends at local midnight', monthBounds(DEC).from === '2026-12-01T07:00:00.000Z' && monthBounds(DEC).to === '2027-01-01T07:00:00.000Z')

// ── habits ────────────────────────────────────────────────────────────────
{
  const h = get({
    stack: [span('h', 'morning', at(5, 18), at(15, 9))],
    ticks: [{ ref_id: 'h', created_at: at(6, 23, 59) }, { ref_id: 'h', created_at: at(8, 0, 1) }, { ref_id: 'other', created_at: at(9) }],
  }, 'habit:h')
  ok('a tick at 11:59pm is that day, at 12:01am the next', h.marks[5] === 'done' && h.marks[6] === 'open' && h.marks[7] === 'done')
  ok('another habit\'s tick is not its tick', h.marks[8] === 'open')
  ok('before it was added and after it came out nothing was asked', h.marks[3] === 'off' && h.marks[4] === 'open' && h.marks[13] === 'open' && h.marks[14] === 'off')
  ok('the count is out of its own days', h.done === 2 && h.of === 10)
  const again = monthRows({ ...base, stack: [span('h', 'morning', at(1), at(3)), span('h', 'evening', at(10))], ticks: [{ ref_id: 'h', created_at: at(2) }] }).filter(r => r.key === 'habit:h')
  ok('a habit dropped and tried again is one row, in the slot it has now', again.length === 1 && again[0].slot === 'evening' && again[0].marks[5] === 'off')
  ok('a habit dropped with nothing done is not shown', !get({ stack: [span('h', 'morning', at(1), at(3))] }, 'habit:h'))
}

// ── the morning, training and the evening ─────────────────────────────────
{
  const m = get({ days: [morning(1, [true, true, true]), morning(2, [true, false, false]), morning(3, [false, false, false])] }, 'morning')
  ok('morning: all blocks is an X, some is a stroke, none is a dot', m.marks[0] === 'done' && m.marks[1] === 'part' && m.marks[2] === 'open' && m.done === 1)
  const t = get({ sessions: [{ created_at: at(1, 23), audible: false }, { created_at: at(2), audible: true }, { created_at: at(3), audible: true }, { created_at: at(3), audible: false }] }, 'training')
  ok('training: a session, an audible, and both on one day', t.marks[0] === 'done' && t.marks[1] === 'audible' && t.marks[2] === 'done' && t.done === 3)
  ok('no program and no sessions: no training row', !get({ hasProgram: false }, 'training'))
  const e = get({ days: [{ date: '2026-12-04', spirit_state: null, mind_state: { evening: { day: '2026-12-04', apology: false, holding: false, gaveMore: true } } }] }, 'evening')
  ok('evening: a saved review is that day\'s X', e.marks[3] === 'done' && e.done === 1)
}

// ── today and the days ahead ──────────────────────────────────────────────
{
  const none = get({}, 'evening'), did = get({ sessions: [{ created_at: at(20, 9), audible: false }] }, 'training')
  ok('days ahead are blank', none.marks[20] === 'off' && none.marks[30] === 'off')
  ok('today is not held against a row until it is over', none.of === 19 && did.of === 20 && did.done === 1)
}

// ── only yesterday can be fixed ───────────────────────────────────────────
{
  const y = yesterdayHabits([span('old', 'morning', at(1)), span('new', 'morning', at(20, 8)), span('gone', 'morning', at(1), at(20, 8))], [{ ref_id: 'old', created_at: at(19, 22) }], now)
  ok('yesterday lists the habits that were in the stack then and still are', y.length === 1 && y[0].practiceId === 'old' && y[0].done)
  const b = yesterdayBlocks([morning(19, [true, false, true])], now)
  ok('yesterday\'s blocks come from its own row', b.day === '2026-12-19' && b.blocks.map(x => x.done).join() === 'true,false,true')
  ok('with no row, the fixed three are offered unticked', yesterdayBlocks([], now).blocks.map(x => x.title).join() === 'Prayer,Meditation,Gratitude')

  const rows = []
  const db = { from: (t) => {
    const f = []; let ins = null, del = false
    const b2 = {
      select: () => b2, insert: (p) => { ins = p; return b2 }, delete: () => { del = true; return b2 }, limit: () => b2, is: () => b2,
      eq: (k, v) => { f.push(r => r[k] === v); return b2 },
      gte: (k, v) => { f.push(r => Date.parse(r[k]) >= Date.parse(v)); return b2 },
      lt: (k, v) => { f.push(r => Date.parse(r[k]) < Date.parse(v)); return b2 },
      then: (res) => {
        if (t === 'practice_stack') return res({ data: [{ id: 's', added_at: at(18) }], error: null })
        if (ins) { rows.push({ id: String(rows.length), created_at: now.toISOString(), ...ins }); return res({ data: [], error: null }) }
        const hit = rows.filter(r => f.every(x => x(r)))
        if (del) for (const r of hit) rows.splice(rows.indexOf(r), 1)
        return res({ data: hit, error: null })
      },
    }
    return b2
  } }
  const start = (d) => localMidnightIso(new Date(2026, 11, d))
  const tick = (d, done, when = now) => checkInHabit(db, db, 'u', 'h', done, start(d), when)
  const r = await tick(19, true)
  const cell = () => get({ stack: [span('h', 'morning', at(18))], ticks: rows }, 'habit:h').marks
  ok('a tick for yesterday lands on yesterday, not today', r.ok && cell()[18] === 'done' && cell()[19] === 'open')
  await tick(20, true)
  ok('and it can be taken back without touching today', (await tick(19, false)).ok && cell()[18] === 'open' && cell()[19] === 'done')
  ok('yesterday is still open one minute before midnight', (await tick(19, true, new Date(2026, 11, 20, 23, 59))).ok)
  const n = rows.length
  ok('the day before yesterday is refused, in and out', !(await tick(18, true, new Date(2026, 11, 20, 0, 30))).ok && !(await tick(18, false, new Date(2026, 11, 20, 0, 0))).ok && !(await tick(18, false)).ok && rows.length === n)
  ok('a day before the habit was added is refused', !(await tick(17, true, new Date(2026, 11, 18, 9))).ok && rows.length === n)
}

// ── goals ─────────────────────────────────────────────────────────────────
{
  const g = readGoals([{ date: '2026-12-01', spirit_state: null, mind_state: { monthGoals: { b: { text: 'second', at: '2' }, a: { text: 'first', at: '1' }, c: null, d: { text: ' ' } } } }], DEC)
  ok('goals read in the order they were written, removed ones gone', g.map(x => x.text).join() === 'first,second')
  ok('another month\'s goals are not this month\'s', readGoals([{ date: '2026-11-01', spirit_state: null, mind_state: { monthGoals: { a: { text: 'x' } } } }], DEC).length === 0)
}

// ── his own order (FOR-544) ───────────────────────────────────────────────
{
  const rows = monthRows({ ...base, stack: [span('a', 'morning', at(1)), span('b', 'night', at(1))] })
  const keys = (r) => r.map(x => x.key).join()
  ok('with no saved order the lines run through the day', keys(inOrder(rows, [])) === 'morning,habit:a,training,evening,habit:b')
  ok('a saved order wins, whatever the time of day', keys(inOrder(rows, ['habit:b', 'evening', 'morning', 'training', 'habit:a'])) === 'habit:b,evening,morning,training,habit:a')
  ok('a line he has not placed goes at the bottom', keys(inOrder(rows, ['evening', 'morning', 'training', 'habit:b'])) === 'evening,morning,training,habit:b,habit:a')
  const two = monthRows({ ...base, stack: [span('first', 'night', at(5)), span('second', 'morning', at(6))] })
  ok('two habits added after that go at the bottom in the order he added them', keys(inOrder(two, ['evening', 'morning', 'training'])) === 'evening,morning,training,habit:first,habit:second')
  ok('moving a line does not change its time of day', inOrder(rows, ['habit:b'])[0].slot === 'night')
  // What he saw is what comes back, with hidden lines and brand new ones in the list.
  for (const [saved, shown] of [[[], ['b', 'a']], [['a', 'gone', 'b'], ['b', 'a']], [['a', 'b'], ['c', 'b', 'a']], [['gone', 'a', 'gone2', 'b'], ['b', 'c', 'a', 'd']]]) {
    const out = mergeOrder(saved, shown)
    ok(`saving ${shown} over ${saved || 'nothing'} keeps his order and drops no line`, out.filter(k => shown.includes(k)).join() === shown.join()
      && saved.every(k => out.includes(k)) && new Set(out).size === out.length)
  }
}

// ── what is drawn ─────────────────────────────────────────────────────────
{
  const MonthGrid = gridModule.default ?? gridModule
  const html = renderToStaticMarkup(createElement(MonthGrid, {
    rows: monthRows({ ...base, sessions: [{ created_at: at(1), audible: false }, { created_at: at(2), audible: true }], days: [morning(3, [true, false, false])] }), dayCount: 31, today: 20,
  }))
  ok('each row says its time of day and its days in words', html.includes('training, midday: 2 of 19 days. done on 1. audible on 2') && html.includes('partly on 3'))
  ok('the grid has nothing to tap, so training cannot be ticked here', !/<(button|a|input)\b/.test(html))
  // Laid out like a bullet journal page (FOR-544). Rows come from the real builder.
  const lines = [...html.matchAll(/<li [^>]*data-row="([^"]+)"[^>]*>(.*?)<\/li>/gs)]
  ok('a name, its days and its count are one line, in that order', lines.length > 0 && lines.every(([li, , body]) => /class="flex /.test(li)
    && /^<span class="sticky left-0[^"]*">.*?<\/span><\/span><\/span><span class="[^"]*" role="img"/s.test(body) && /<span class="sticky right-0[^"]*"[^>]*>\d+\/\d+<\/span>$/.test(body)))
  ok('every line has a mark for each day of the month', lines.length > 0 && lines.every(([, , body]) => (body.match(/data-mark=/g) ?? []).length === 31))
  // "They should snap together" (Andrew, 2026-12-28): one list, one line height, no gap between times of day.
  ok('the lines are one list with no space between them', (html.match(/<ul/g) ?? []).length === 1 && lines.every(([li]) => /^<li class="flex h-7"/.test(li)) && !/\b(mt|mb|my|gap|space-y)-/.test(html.match(/<ul[^>]*>/)[0]))
  ok('every date is across the top, once', (html.match(/data-day=/g) ?? []).length === 31)
  const page = readFileSync(new URL('../../src/app/month/page.tsx', import.meta.url), 'utf8')
  ok('an order saved while he changes month re-reads the month on screen', /setData\(d => d && \{ \.\.\.d, order \}\)[^}]*void load\(shown\.current\)/.test(page))
  ok('a failed read shows an error on the page, not a month of blanks', /if \(!read\) \{ setFailed\(true\); return \}/.test(page))
  const { readMonth } = await import('../../src/lib/monthData.ts')
  const client = (bad) => ({ from: (t) => { const q = new Proxy({}, { get: (_, k) => k === 'then' ? (res) => res(t === bad ? { data: null, error: { message: 'x' } } : { data: [], error: null }) : () => q }); return q } })
  const tables = ['practice_stack', 'practice_checkins', 'ares_session_logs', 'daily_checkins', 'user_programs', 'month_order']
  ok('a failed read of any one record fails the whole month', (await Promise.all(tables.map(t => readMonth(client(t), 'u', DEC)))).every(r => r === null) && (await readMonth(client(null), 'u', DEC)) !== null)
}

console.log(fails ? `${fails} of ${checks} checks FAILED` : `${checks} checks, 0 failures`)
process.exit(fails ? 1 : 0)
