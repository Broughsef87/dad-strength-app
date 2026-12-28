// Runnable check for FOR-441 — the week of dinners: which day each is on,
// moving one, tonight's, and the calendar file.
//   npx tsx scripts/checks/fuel-week.mjs
//
// Runs the real functions and renders the real WeekView. The write itself is
// proven in fuel-db-proof.sql.
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as weekViewModule from '../../src/components/fuel/WeekView.tsx'
const W = await import('../../src/lib/fuel/week.ts')
const { dinnersIcs } = await import('../../src/lib/fuel/ics.ts')
const { loadActive, loadTonight, setDinnerDays, settleDays } = await import('../../src/lib/fuel/store.ts')
const unwrap = (m) => (m.default && m.default.default ? m.default.default : m.default)
const WeekView = unwrap(weekViewModule)

let pass = 0
const fails = []
const ok = (label, cond) => (cond ? pass++ : fails.push(label))
const eq = (label, got, want) => ok(`${label} (got ${JSON.stringify(got)})`, JSON.stringify(got) === JSON.stringify(want))

const MON = '2027-01-04'
const meals = [['steak', 5], ['fish', 1], ['thighs', 2], ['turkey', 2]].map(([slug, d]) => ({ slug, name: `${slug} night`, perishable_within_days: d, active_cook_minutes: 20 }))
const e = (slug, week = 1) => ({ slug, week, servings: 4 })
const four = ['steak', 'fish', 'thighs', 'turkey'].map((s) => e(s))
const at = (day, h = 9) => new Date(2027, 0, 4 + day, h).toISOString()

// ── the spread nobody chose ─────────────────────────────────────────────────
eq('what spoils soonest is cooked first', W.spreadDays(four, meals, MON, at(-1)), [5, 0, 1, 3])
eq('a plan made on Wednesday starts on Wednesday', W.spreadDays(four, meals, MON, at(2)), [5, 2, 3, 4])
eq('made too late for what is left, the dinners still fit', W.spreadDays(four, meals, MON, at(6)), [6, 3, 4, 5])
eq('week two is spread over its own seven days', W.spreadDays([...four, e('fish', 2), e('thighs', 2)], meals, MON, at(2)).slice(4), [7, 10])
let legal = true
for (let n = 1; n <= 7; n++) for (let made = -1; made < 14; made++) for (const w of [1, 2]) {
  const entries = Array.from({ length: n }, () => e('thighs', w))
  if (!W.daysFit(W.spreadDays(entries, meals, MON, at(made)), entries)) legal = false
}
ok('one to seven dinners, made any day: always one a day, always in their week', legal)
eq('an empty plan has no days', W.spreadDays([], meals, MON, null), [])

// ── stored days are read only when the plan can be read by them ─────────────
const plan = { week_start: MON, meal_ids: four, created_at: at(-1) }
eq('stored days win', W.dinnerDays({ ...plan, dinner_days: [0, 1, 2, 3] }, meals), [0, 1, 2, 3])
for (const bad of [null, undefined, [0, 1, 2], [0, 0, 1, 2], [0, 1, 2, 7], [0, 1, 2, 1.5], 'x']) eq(`days that do not fit fall back to the spread: ${JSON.stringify(bad)}`, W.dinnerDays({ ...plan, dinner_days: bad }, meals), [5, 0, 1, 3])

// ── moving ──────────────────────────────────────────────────────────────────
eq('to an open night', W.moveDinner([5, 0, 1, 3], 0, 6), [6, 0, 1, 3])
eq('onto another dinner swaps the two', W.moveDinner([5, 0, 1, 3], 0, 1), [1, 0, 5, 3])
eq('never into the other week', W.moveDinner([5, 0, 1, 3], 0, 7), [5, 0, 1, 3])
eq('a dinner that is not there moves nothing', W.moveDinner([5, 0], 4, 1), [5, 0])

// ── a rebuilt menu ──────────────────────────────────────────────────────────
const moved = { ...plan, dinner_days: [6, 2, 1, 3] }
eq('one dinner swapped: the rest keep their nights and the new one takes the free one nearest its spread',
  W.carryDays(moved, { ...plan, meal_ids: [e('steak'), e('fish'), e('thighs'), e('steak')] }, meals), [6, 2, 1, 5])
ok('carried days always fit', W.daysFit(W.carryDays(moved, { ...plan, meal_ids: [...four, e('fish'), e('steak'), e('turkey')] }, meals), [...four, e('fish'), e('steak'), e('turkey')]))
// Rebuilt on Thursday, keeping Thu, Fri and Sun (FOR-549).
const midweek = { ...plan, meal_ids: [e('fish'), e('thighs'), e('turkey')], dinner_days: [3, 4, 6] }
const added = [...midweek.meal_ids, e('steak')]
eq('a dinner added mid-week goes on a night still to come', W.carryDays(midweek, { ...plan, meal_ids: added, created_at: at(3) }, meals), [3, 4, 6, 5])
eq('and on one that has passed only when no other is open', W.daysFit(W.carryDays(midweek, { ...plan, meal_ids: [...added, e('steak')], created_at: at(3) }, meals), [...added, e('steak')]), true)
eq('a menu planned ahead has every night open', W.carryDays({ ...midweek, dinner_days: [1, 2, 3] }, { ...plan, meal_ids: added, created_at: at(-3) }, meals)[3] >= 4, true)
eq('week two of a fortnight rebuilt in its middle does the same', W.carryDays({ ...plan, meal_ids: [e('fish', 2), e('thighs', 2), e('turkey', 2)], dinner_days: [10, 11, 13] }, { ...plan, meal_ids: [e('fish', 2), e('thighs', 2), e('turkey', 2), e('steak', 2)], created_at: at(10) }, meals), [10, 11, 13, 12])
eq('a dinner moved to the other week is new there', W.carryDays(moved, { ...plan, meal_ids: [e('fish', 2)] }, meals), [7])

// ── tonight ─────────────────────────────────────────────────────────────────
const row = (week_start, version, shop_cadence_days = 7) => ({ week_start, version, shop_cadence_days })
const day = (n) => new Date(2027, 0, 4 + n, 20)
const next = '2027-01-11'
eq('Sunday\'s dinner is this week\'s, though next week is already planned', W.planForToday([row(MON, 1), row(next, 1)], day(6)), { plan: row(MON, 1), day: 6 })
eq('Monday is the new week', W.planForToday([row(MON, 1), row(next, 1)], day(7))?.plan.week_start, next)
eq('the newest version speaks', W.planForToday([row(MON, 1), row(MON, 3), row(MON, 2)], day(0))?.plan.version, 3)
eq('day nine of a fortnight', W.planForToday([row(MON, 1, 14)], day(9))?.day, 9)
eq('no plan, no dinner', W.planForToday([row(MON, 1)], day(7)), null)

const fake = (plans, missing = false) => ({ from: (t) => { let cols = ''; const b = { select: (c) => { cols = c; return b }, eq: () => b, gte: () => b, order: () => b, limit: () => b, in: () => b,
  then: (r) => r(t === 'fuel_plans' ? (missing && cols.includes('dinner_days') ? { data: null, error: { code: '42703', message: 'column fuel_plans.dinner_days does not exist' } } : { data: plans, error: null }) : { data: meals, error: null }) }; return b } })
const stored = { id: 'p', version: 1, week_start: MON, meal_ids: four, rules_snapshot: { shop_cadence_days: 7 }, created_at: at(-1), dinner_days: [5, 0, 2, 3] }
eq('tonight reads the stored day', (await loadTonight(fake([stored]), 'u', day(2)))?.slug, 'thighs')
eq('an open night has no dinner', await loadTonight(fake([stored]), 'u', day(4)), null)
eq('before the column exists, the spread answers', (await loadTonight(fake([{ ...stored, dinner_days: undefined }], true), 'u', day(1)))?.slug, 'thighs')

// ── a move says what it read ─────────────────────────────────────────────────
{
  let sent
  const db = (error) => ({ rpc: async (fn, args) => { sent = { fn, ...args }; return { data: error ? null : args.p_days, error } } })
  eq('a move sends the days it read beside the days it wants', [(await setDinnerDays(db(null), 'p', [6, 1], [0, 1])).days, sent], [[6, 1], { fn: 'fuel_set_dinner_days', p_plan_id: 'p', p_days: [6, 1], p_was: [0, 1] }])
  await setDinnerDays(db(null), 'p', [6, 1], null)
  ok('a plan nobody has moved says so', sent.p_was === null)
  for (const [code, stale] of [['FU001', true], ['FU002', true], ['22023', false], [undefined, false]]) ok(`refused with ${code}: stale is ${stale}`, (await setDinnerDays(db({ code, message: 'x' }), 'p', [6, 1], null)).stale === stale)
}

// ── a build stores its nights ───────────────────────────────────────────────
{
  const v = (version, dinner_days, meal_ids = four) => ({ id: `v${version}`, version, week_start: MON, meal_ids, dinner_days, created_at: at(-1), rules_snapshot: {} })
  const reader = (rows) => ({ from: (t) => { const b = { select: () => b, eq: () => b, gte: () => b, in: () => b, order: () => b, limit: () => b, maybeSingle: async () => ({ data: null, error: null }),
    then: (r) => r({ data: t === 'fuel_plans' ? [...rows].sort((x, y) => y.version - x.version) : meals, error: null }) }; return b } })
  // The store as the database keeps it: a plan a newer version replaced takes no move, and a write says what it read.
  const fake = (rows, { failReads = 0, failWrites = 0 } = {}) => {
    const db = { rows, from: () => {
      const f = []
      const q = { select: () => q, eq: (k, x) => (k === 'user_id' || f.push((r) => r[k] === x), q), lt: (k, x) => (f.push((r) => r[k] < x), q), order: () => q, limit: () => q,
        then: (res, rej) => Promise.resolve(failReads-- > 0 ? { data: null, error: { message: 'no signal' } } : { data: rows.filter((r) => f.every((t) => t(r))).sort((a, b) => b.version - a.version), error: null }).then(res, rej) }
      return q
    }, rpc: async (_, { p_plan_id, p_days, p_was }) => {
      if (failWrites-- > 0) return { data: null, error: { message: 'no signal' } }
      const row = rows.find((r) => r.id === p_plan_id)
      if (rows.some((r) => r.version > row.version)) return { data: null, error: { code: 'FU001' } }
      if (JSON.stringify(row.dinner_days ?? null) !== JSON.stringify(p_was)) return { data: null, error: { code: 'FU002' } }
      row.dinner_days = p_days
      return { data: p_days, error: null }
    } }
    return db
  }
  // Tab A read v1 as [5,0,1,3]; tab B then moved the steak to Sunday; A rebuilt with other servings.
  const two = fake([v(1, [6, 0, 1, 3]), v(2, null)])
  eq('a rebuild keeps the night another tab picked', await settleDays(two, 'u', two.rows[1], meals), { days: [6, 0, 1, 3], carried: true })
  ok('and once rebuilt the old plan takes no move', (await setDinnerDays(two, 'v1', [4, 0, 1, 3], [6, 0, 1, 3])).stale)
  const gap = fake([v(1, [6, 0, 1, 3]), v(2, null), v(3, null)])
  eq('a version whose nights never saved is passed over', (await settleDays(gap, 'u', gap.rows[2], meals)).days, [6, 0, 1, 3])
  // The tab closed after the version was written and before its nights were: nothing stored, nothing lost.
  const cut = [v(1, [6, 0, 1, 3]), v(2, null)]
  const reopened = await loadActive(reader(cut), 'u', day(1))
  eq('a rebuild cut short still shows the nights it replaced, on Fuel', [reopened.plan.version, W.dinnerDays(reopened.plan, meals), reopened.plan.dinner_days], [2, [6, 0, 1, 3], null])
  eq('every version is still handed back', reopened.recent.map((r) => r.version), [2, 1])
  eq('and on Today', [(await loadTonight(reader(cut), 'u', day(6)))?.slug, await loadTonight(reader(cut), 'u', day(5))], ['steak', null])
  eq('a stored week is never overruled by the one before', W.dinnerDays((await loadActive(reader([v(1, [6, 0, 1, 3]), v(2, [4, 0, 1, 3])]), 'u', day(1))).plan, meals), [4, 0, 1, 3])
  ok('a read that fails is not an empty night', (await loadTonight({ from: () => { const b = { select: () => b, eq: () => b, gte: () => b, order: () => b, limit: () => b, then: (r) => r({ data: null, error: { message: 'no signal' } }) }; return b } }, 'u', day(1))) === undefined)
  const first = fake([v(1, null)])
  eq('a first build stores the spread', await settleDays(first, 'u', first.rows[0], meals), { days: [5, 0, 1, 3], carried: false })
  const zone = process.env.TZ
  process.env.TZ = 'America/New_York'
  const late = { ...v(1, null), created_at: '2027-01-05T06:30:00Z' }
  const east = W.dinnerDays(late, meals)
  process.env.TZ = 'America/Denver'
  const trip = fake([late])
  const stored = (await settleDays(trip, 'u', late, meals)).days
  process.env.TZ = 'America/New_York'
  eq('stored nights stay put in another time zone, where the spread alone would not', [W.dinnerDays(trip.rows[0], meals), east.join() === stored.join()], [stored, false])
  if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone
  const blip = fake([v(1, [6, 0, 1, 3]), v(2, null)], { failReads: 1, failWrites: 1 })
  eq('one lost read and one lost write are tried again', (await settleDays(blip, 'u', blip.rows[1], meals)).days, [6, 0, 1, 3])
  // The version saved, its nights did not: what the page holds must still be the nights he picked (FOR-549).
  const lost = fake([v(1, [6, 0, 1, 3]), v(2, null)], { failWrites: 2 })
  const kept = await settleDays(lost, 'u', lost.rows[1], meals)
  const held = { ...lost.rows[1], before: kept.before }
  eq('nights that did not save are still the picked ones on screen', [kept.days, W.dinnerDays(held, meals)], [null, [6, 0, 1, 3]])
  eq('and moving one keeps the others', (await setDinnerDays(lost, 'v2', W.moveDinner(W.dinnerDays(held, meals), 3, 4), null)).days, [6, 0, 1, 4])
  const beaten = fake([v(1, [6, 0, 1, 3]), v(2, null), v(3, null)])
  ok('a plan another tab has replaced hands back no nights to move', !(await settleDays(beaten, 'u', beaten.rows[1], meals)).before)
  const down = fake([v(1, [6, 0, 1, 3]), v(2, null)], { failReads: 2 })
  eq('earlier nights that cannot be read are never guessed at', [await settleDays(down, 'u', down.rows[1], meals), down.rows[1].dinner_days], [{ days: null, carried: true }, null])
  const page = readFileSync(new URL('../../src/app/fuel/page.tsx', import.meta.url), 'utf8')
  ok('the page builds through it and keeps no copy of its own', /await settleDays\(supabase, userId, built, meals\)/.test(page) && !page.includes('carryDays'))
  ok('and holds the nights that did not save, or takes no move until they are read again', /nights\.before \? \{ before: nights\.before \} : \{ nights_unread: true \}/.test(page) && /const r = plan\.nights_unread \? \{ days: null, error: null, stale: true \} : await setDinnerDays\(/.test(page) && /if \(r\.stale\) \{[^}]*void refresh\(\); return false \}/.test(page))
}

// ── the calendar file ───────────────────────────────────────────────────────
const ics = dinnersIcs(MON, [{ day: 27, name: 'Crème brûlée, thighs; rice\\beans with a very long name that has to be folded somewhere', note: '20 min active', url: 'https://x.test/fuel?recipe=a' }, { day: 0, name: 'fish' }], new Date('2027-01-03T18:00:00.123Z'))
const lines = ics.split('\r\n')
ok('every line ends CRLF, none past 75 octets', !/[^\r]\n/.test(ics) && ics.endsWith('END:VCALENDAR\r\n') && lines.every((l) => new TextEncoder().encode(l).length <= 75))
const flat = ics.replace(/\r\n /g, '')
ok('text is escaped, and folding loses nothing', flat.includes('SUMMARY:Dinner: Crème brûlée\\, thighs\\; rice\\\\beans with a very long name that has to be folded somewhere\r\n'))
ok('all-day, over a month end, and not busy', flat.includes('DTSTART;VALUE=DATE:20270131\r\nDTEND;VALUE=DATE:20270201') && flat.includes('TRANSP:TRANSPARENT'))
ok('days in order, with a stamp', flat.indexOf('SUMMARY:Dinner: fish') < flat.indexOf('SUMMARY:Dinner: Cr') && flat.includes('DTSTAMP:20270103T180000Z'))
{
  const file = (days, at) => dinnersIcs(MON, days.map((d, i) => ({ day: d, name: four[i].slug })), new Date(at))
  const events = (s) => Object.fromEntries(s.split('BEGIN:VEVENT').slice(1).map((x) => [/SUMMARY:Dinner: (.*)\r/.exec(x)[1], { uid: /UID:(.*)\r/.exec(x)[1], start: /DTSTART;VALUE=DATE:(\d+)/.exec(x)[1], seq: Number(/SEQUENCE:(\d+)/.exec(x)[1]) }]))
  const a = events(file([5, 0, 1, 3], '2027-01-03T18:00:00Z')), b = events(file([5, 4, 1, 3], '2027-01-04T18:00:00Z'))
  ok('a dinner moved to an open night is the same event on its new day, in a later revision', a.fish.uid === b.fish.uid && a.fish.start === '20270104' && b.fish.start === '20270108' && b.fish.seq > a.fish.seq)
  ok('every dinner has its own id', new Set(Object.values(a).map((x) => x.uid)).size === 4)
}
ok('the recipe is linked', flat.includes('DESCRIPTION:20 min active\\nhttps://x.test/fuel?recipe=a') && flat.includes('\r\nURL:https://x.test/fuel?recipe=a'))

// ── the screen ──────────────────────────────────────────────────────────────
const html = (over = {}) => renderToStaticMarkup(createElement(WeekView, { plan: { ...plan, dinner_days: [5, 0, 1, 3] }, meals, weeks: 1, today: day(1), saving: false, onMove: async () => true, onRecipe: () => {}, onExport: () => {}, ...over }))
const h = html()
ok('seven days, one row each', (h.match(/data-day=/g) || []).length === 7 && (html({ weeks: 2 }).match(/data-day=/g) || []).length === 14)
ok('tonight is marked once', (h.match(/aria-current="date"/g) || []).length === 1 && /data-day="1" aria-current="date"[\s\S]*?thighs night[\s\S]*?tonight/.test(h))
ok('each dinner opens its recipe and can be moved; open nights say so', (h.match(/aria-label="recipe for /g) || []).length === 4 && (h.match(/aria-label="move /g) || []).length === 4 && (h.match(/nothing planned/g) || []).length === 3)
ok('a meal since retired is named, with no recipe to open', /mystery stew/.test(html({ plan: { ...plan, meal_ids: [e('u1~mystery-stew')] } })) && !/recipe for/.test(html({ plan: { ...plan, meal_ids: [e('u1~mystery-stew')] } })))

// ── shopped ─────────────────────────────────────────────────────────────────
const it = (o) => ({ stocked: false, second_trip: false, checked: false, ...o })
ok('shopped: all bought, whatever is at home or on the second trip', W.shopped([it({ checked: true }), it({ stocked: true }), it({ second_trip: true })]))
ok('not shopped: one left, or nothing to buy', !W.shopped([it({ checked: true }), it({})]) && !W.shopped([it({ stocked: true })]) && !W.shopped([]))

const today = readFileSync(new URL('../../src/components/TodayCard.tsx', import.meta.url), 'utf8')
ok('tonight sits outside the evening fold', today.indexOf("slot === 'evening' && tonight && <TonightDinner") > 0 && today.indexOf("slot === 'evening' && tonight && <TonightDinner") < today.indexOf('<ul hidden={isFolded(slot)}>'))

ok('Today reads dinner again when its tab is looked at', /addEventListener\('visibilitychange', onShow\)/.test(readFileSync(new URL('../../src/components/fuel/TonightDinner.tsx', import.meta.url), 'utf8')))

if (fails.length) { console.error('fuel-week FAILED:'); fails.forEach((f) => console.error('  x ' + f)); process.exit(1) }
console.log(`fuel-week: ${pass} checks passed`)
