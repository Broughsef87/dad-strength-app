// The home Today list (FOR-455). Its own file, so reverting the feature does
// not take the check with it. Whetstone's three criteria:
//   1. ticking a habit on Today writes that day's practice_checkins row
//   2. (the idea card's one button: practice-card-labels.mjs)
//   3. the protocol is one row in Morning; Morning habits stay their own rows
// Exercise the tick rule against an in-memory database and render the card
// before sign-in. Check the signed-in event wiring in source.
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import todayModule from '../../src/components/TodayCard.tsx'
const { checkInHabit, validSince, MAX_DAY_MS } = await import('../../src/lib/practice/checkin.ts')
const { todayGroups, localMidnightIso, ringArcs, nowSlot, weekStrip, weekStartIso, trialDay } = await import('../../src/lib/today.ts')
const { SLOT_LABEL } = await import('../../src/lib/practice/types.ts')

let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }
const UID = 'u1', P1 = 'p1', P2 = 'p2'

// A tiny PostgREST stand-in: eq/is/gte/limit filters, insert, delete, select.
// The user client cannot delete (no delete policy), the admin client can.
function fakeDb(state, { canDelete = false, failOn = null } = {}) {
  return {
    from(table) {
      state[table] ??= []
      const filters = []
      let op = 'select', payload = null, lim = Infinity
      const run = () => {
        if (failOn === `${op}:${table}`) return { data: null, error: { message: 'injected' } }
        const rows = state[table]
        if (op === 'insert') {
          if (table === 'practice_checkins' && !['opened_plan', 'habit_done', 'status_change', 'answered', 'stack_edit'].includes(payload.kind)) return { data: null, error: { code: '23514' } }
          const r = { id: `c${rows.length + 1}`, created_at: new Date().toISOString(), ...payload }
          rows.push(r); return { data: [{ id: r.id }], error: null }
        }
        const hit = rows.filter(r => filters.every(f => f(r)))
        if (op === 'delete') {
          if (!canDelete) return { data: null, error: { code: '42501', message: 'no delete policy' } }
          state[table] = rows.filter(r => !hit.includes(r)); return { data: null, error: null }
        }
        return { data: hit.slice(0, lim), error: null }
      }
      const b = {
        select() { return b },
        insert(p) { op = 'insert'; payload = p; return b },
        delete() { op = 'delete'; return b },
        eq(k, v) { filters.push(r => r[k] === v); return b },
        is(k, v) { filters.push(r => (r[k] ?? null) === v); return b },
        gte(k, v) { filters.push(r => Date.parse(r[k]) >= Date.parse(v)); return b },
        lt(k, v) { filters.push(r => Date.parse(r[k]) < Date.parse(v)); return b },
        limit(n) { lim = n; return b },
        then(res, rej) { return Promise.resolve(run()).then(res, rej) },
      }
      return b
    },
  }
}

const now = new Date()
const since = localMidnightIso(now)
const fresh = () => ({
  practice_stack: [
    { id: 's1', user_id: UID, practice_id: P1, slot: 'morning', removed_at: null },
    { id: 's2', user_id: UID, practice_id: P2, slot: 'evening', removed_at: new Date(0).toISOString() },
  ],
  practice_checkins: [
    // yesterday's tick, which an untick today must not reach
    { id: 'old', user_id: UID, kind: 'habit_done', ref_id: P1, created_at: new Date(Date.parse(since) - 60_000).toISOString() },
  ],
})
const todays = (s) => s.practice_checkins.filter(r => r.kind === 'habit_done' && r.ref_id === P1 && Date.parse(r.created_at) >= Date.parse(since))

// ── 1. a tick writes that day's row ───────────────────────────────────────
{
  const s = fresh(), db = fakeDb(s), admin = fakeDb(s, { canDelete: true })
  const r = await checkInHabit(db, admin, UID, P1, true, since, now)
  ok('tick: writes one habit_done row for the practice, today', r.ok && todays(s).length === 1 && todays(s)[0].user_id === UID)
  const again = await checkInHabit(db, admin, UID, P1, true, since, now)
  ok('tick: ticking twice still leaves one row for the day', again.ok && todays(s).length === 1)
  const un = await checkInHabit(db, admin, UID, P1, false, since, now)
  ok('untick: takes today\'s row out', un.ok && todays(s).length === 0)
  ok('untick: yesterday\'s row is untouched', s.practice_checkins.some(r => r.id === 'old'))
  const un2 = await checkInHabit(db, admin, UID, P1, false, since, now)
  ok('untick with nothing ticked is a no-op', un2.ok && s.practice_checkins.length === 1)
}
{
  const s = fresh(), db = fakeDb(s), admin = fakeDb(s, { canDelete: true })
  const r = await checkInHabit(db, admin, UID, P2, true, since, now)
  ok('a habit taken out of the stack cannot be ticked', !r.ok && r.code === 'not_found' && s.practice_checkins.length === 1)
  const other = await checkInHabit(db, admin, 'u2', P1, true, since, now)
  ok('another user\'s habit cannot be ticked', !other.ok && other.code === 'not_found')
}
{
  const s = fresh(), db = fakeDb(s), admin = fakeDb(s, { canDelete: true })
  const future = new Date(now.getTime() + 60_000).toISOString()
  const ancient = new Date(now.getTime() - MAX_DAY_MS - 60_000).toISOString()
  ok('since: a future time is refused', !(await checkInHabit(db, admin, UID, P1, true, future, now)).ok)
  ok('since: older than yesterday is refused, so an untick cannot reach old days', !(await checkInHabit(db, admin, UID, P1, false, ancient, now)).ok && s.practice_checkins.length === 1)
  ok('since: garbage is refused', !validSince('yesterday', now) && validSince(since, now))
}
{
  const s = fresh(), db = fakeDb(s, { failOn: 'insert:practice_checkins' }), admin = fakeDb(s, { canDelete: true })
  const r = await checkInHabit(db, admin, UID, P1, true, since, now)
  ok('a failed write says so and leaves nothing', !r.ok && r.code === 'db' && todays(s).length === 0)
  s.practice_checkins.push({ id: 't', user_id: UID, kind: 'habit_done', ref_id: P1, created_at: now.toISOString() })
  const denied = await checkInHabit(fakeDb(s), fakeDb(s), UID, P1, false, since, now)
  ok('an untick through a client that cannot delete fails loudly, never "saved"', !denied.ok && todays(s).length === 1)
}

{ // A request held across midnight keeps yesterday's start: it must not reach today's tick (Codex r2).
  const s = fresh(), db = fakeDb(s), admin = fakeDb(s, { canDelete: true })
  const yStart = new Date(Date.parse(since) - 24 * 3600_000).toISOString()
  s.practice_checkins.push({ id: 'today', user_id: UID, kind: 'habit_done', ref_id: P1, created_at: new Date(Date.parse(since) + 60_000).toISOString() })
  const late = new Date(Date.parse(since) + 120_000)
  const r = await checkInHabit(db, admin, UID, P1, false, yStart, late)
  ok('a late untick with yesterday\'s start removes yesterday\'s tick only, never today\'s', r.ok && s.practice_checkins.some(x => x.id === 'today') && !s.practice_checkins.some(x => x.id === 'old'))
}

// ── 3. grouping: protocol row in Morning, habits their own rows ───────────
{
  const hs = [
    { practiceId: 'a', slot: 'morning', title: 'Cold shower', what: null, howLong: null },
    { practiceId: 'b', slot: 'evening', title: 'Read 10 pages', what: 'Read before bed', howLong: '10 minutes' },
  ]
  const g = todayGroups(hs, { training: false })
  ok('morning always shows (it holds the protocol row)', g.morning.show && todayGroups([], { training: false }).morning.show)
  ok('a morning habit is its own row in Morning', g.morning.habits.length === 1 && g.morning.habits[0].practiceId === 'a')
  ok('empty groups are hidden; training shows with a program', !g.work.show && !g.night.show && g.evening.show && !g.training.show && todayGroups([], { training: true }).training.show)
  ok('local midnight is today at 00:00 on this device', new Date(localMidnightIso(now)).getHours() === 0 && Date.parse(localMidnightIso(now)) <= now.getTime())
}

// ── the card's wiring (source; the card needs a signed-in browser) ─────────
const card = readFileSync(new URL('../../src/components/TodayCard.tsx', import.meta.url), 'utf8')
const dash = readFileSync(new URL('../../src/app/dashboard/page.tsx', import.meta.url), 'utf8')
const route = readFileSync(new URL('../../src/app/api/practice/action/route.ts', import.meta.url), 'utf8')

// FOR-494: adding a program to the same day only adds an opener. Before
// effects run, there are no habits, so this also exercises empty Midday.
{
  const TodayCard = todayModule.default ?? todayModule
  const render = trainingLine => renderToStaticMarkup(createElement(TodayCard, {
    trainingLine, trainingWeek: { week: 2, of: 8 }, session: null,
  }))
  const plain = render(null), program = render('Dad Strong · session 2 of 5 this week')
  const midday = program.split('data-slot="training"')[1]?.split('data-slot="anytime"')[0] ?? ''
  const head = midday.match(/data-check="group-head">([\s\S]*?)<\/button>/)?.[1] ?? ''
  const count = html => html.match(/data-check="today-count">([\s\S]*?)<\/p>/)?.[1]
  const ring = html => html.match(/data-check="day-ring">([\s\S]*?)<\/svg>/)?.[1]
  ok('a program adds no item to the day total', count(plain) && count(plain) === count(program))
  ok('a program adds no arc to the day ring', ring(plain) && ring(plain) === ring(program))
  ok('Midday with only a program shows no count, completion or fold',
    head.includes('midday') && !/\d+\/\d+|✓/.test(head) && !/aria-expanded|<ul hidden/.test(midday))
  ok('the opener, program line and week bar stay outside the folding habits',
    /data-check="session-card"[\s\S]*Dad Strong · session 2 of 5 this week[\s\S]*week 2 of 8[\s\S]*width:25%[\s\S]*data-check="session-row"[\s\S]*<ul/.test(midday))
  ok('done training folds the session card to a line that opens it again; not done, it always shows',
    /const sessionDone = trainedToday \|\| \(!!trainingHabit && doneIds\.has\(trainingHabit\.practiceId\)\)/.test(card) &&
    card.includes("trainingLine !== null && !(sessionDone && isFolded(slot)) && (") &&
    card.includes('(!sessionDone || sessionOpen) && <div') && card.includes('setSessionOpen(o => !o)'))
  ok('the workout button and both audible actions sit above the folding habits',
    /onClick=\{onStartSession\}[\s\S]*<AudibleAction undo=[\s\S]*<AudibleAction session=[\s\S]*<ul hidden=\{isFolded\(slot\)\}>/.test(card) &&
    !/setUnfolded\(.*\.add\('training'\)/.test(card))
  const tally = card.slice(card.indexOf('const tally:'), card.indexOf('const arcs ='))
  ok('only checked habit IDs count at Midday, even after a workout or audible',
    tally.includes('g.habits.filter(h => doneIds.has(h.practiceId)).length') &&
    !/trainedToday|trainingLine|completions|audible/.test(tally))
}

ok('a habit tick posts action checkin with the day it belongs to', /action: 'checkin', practiceId: h\.practiceId, done, \.\.\.localDay\(new Date\(\)\)/.test(card))
ok('the route takes checkin and runs checkInHabit', /z\.literal\('checkin'\)/.test(route) && /checkInHabit\(supabase, createAdminClient\(\), user\.id/.test(route))
ok('done state is read back from practice_checkins since local midnight', /from\('practice_checkins'\)\.select\('ref_id'\)\.eq\('kind', 'habit_done'\)\.gte\('created_at', day\)/.test(card) && /const day = localMidnightIso\(new Date\(\)\)/.test(card))
// FOR-463: the morning is three block rows MorningProtocol renders itself,
// straight into the Morning list, and the habits follow as siblings.
ok('the morning blocks render once, in the morning group', (card.match(/<MorningProtocol /g) ?? []).length === 1 && /slot === 'morning' && <MorningProtocol onSaved=\{onSaved\} onProgress=\{setProgress\} \/>/.test(card))
ok('habit rows come after the blocks in the same list, never inside them', card.indexOf('<MorningProtocol ') > 0 && card.indexOf('<MorningProtocol ') < card.indexOf('{g.habits.map(habitRow)}'))
ok('objectives sit under Anytime, through their one writer', /anytime[\s\S]{0,200}<DailyObjectivesCard bare (?:onProgress=\{setTodos\} )?\/>/.test(card))
ok('the dashboard renders the Today card, and no second protocol or objectives card', /<TodayCard/.test(dash) && !/<MorningProtocol/.test(dash) && !/<DailyObjectivesCard/.test(dash))
ok('a list loaded yesterday is re-read, never ticked (Codex r1)', /if \(loadedFor !== localMidnightIso\(new Date\(\)\)\) \{[^}]*await load\(\); return \}/.test(card) && /visibilitychange/.test(card))
ok('every "Open Protocol" press unfolds Morning again, not only the first', /\[forceProtocol, openProtocolNonce\]/.test(card) && /setOpenProtocolNonce\(n => n \+ 1\)/.test(dash))
ok('every row is a 48px target', (card.match(/min-h-12/g) ?? []).length >= 2 && /min-h-12/.test(readFileSync(new URL('../../src/components/MorningProtocol.tsx', import.meta.url), 'utf8')))

// ── The day ring, spine and week strip (FOR-455 "make it pop"). These RUN. ──
{
  const arcs = ringArcs([{ key: 'morning', total: 2, done: 2 }, { key: 'training', total: 1, done: 0 }, { key: 'work', total: 0, done: 0 }, { key: 'anytime', total: 1, done: 1 }], 10)
  ok('ring: one arc per group with items; an empty group gets none', arcs.map(a => a.key).join() === 'morning,training,anytime')
  ok('ring: arcs are sized by item count (2 of 4 items = half the circle, less the gap)', Math.abs((arcs[0].end - arcs[0].start) - 170) < 1e-9)
  ok('ring: fill is the done fraction, clamped', arcs[0].fill === 1 && arcs[1].fill === 0 && ringArcs([{ key: 'x', total: 2, done: 5 }])[0].fill === 1)
  ok('ring: arcs run in order and never overlap', arcs.every((a, i) => i === 0 || a.start > arcs[i - 1].end) && arcs.at(-1).end <= 360)
  ok('ring: nothing on today draws no arcs', ringArcs([{ key: 'a', total: 0, done: 0 }]).length === 0)
  ok('ring: a lone group closes the full circle with no gap', (() => { const [a] = ringArcs([{ key: 'a', total: 3, done: 1 }]); return a.start === 0 && a.end === 360 })())
  ok('now: 6am morning, noon midday, 3pm work, 7pm evening, 11pm and 2am night', nowSlot(6) === 'morning' && nowSlot(12) === 'training' && nowSlot(15) === 'work' && nowSlot(19) === 'evening' && nowSlot(23) === 'night' && nowSlot(2) === 'night')
  ok('the training slot is called midday on screen, and the Today card and the practice picker read the one label', SLOT_LABEL.training === 'midday' && /SLOT_LABEL as SLOT_NAMES/.test(readFileSync(new URL('../../src/components/TodayCard.tsx', import.meta.url), 'utf8')) && /\{SLOT_LABEL\[sl\]\}/.test(readFileSync(new URL('../../src/app/practice/page.tsx', import.meta.url), 'utf8')))
  const now = new Date(2026, 11, 15, 19, 0)
  const at = (d, h = 8) => new Date(2026, 11, d, h).toISOString()
  const strip = weekStrip([at(9), at(14), at(14, 22), at(15)], now)
  ok('strip: 7 days, oldest first, today last', strip.length === 7 && strip.join() === 'true,false,false,false,false,true,true')
  ok('strip: a check-in older than 7 days is not shown', weekStrip([at(8)], now).every(x => !x))
  ok('strip: the read starts at local midnight six days ago', weekStartIso(now) === new Date(2026, 11, 9).toISOString())
  ok('trial: added today is day 1, six days ago is day 7, past that is no trial', trialDay(at(15, 6), now, 7) === 1 && trialDay(at(9, 23), now, 7) === 7 && trialDay(at(8), now, 7) === null)
  ok('the card draws the ring from ringArcs and the strip from weekStrip, today\'s dot from the tick state', /ringArcs\(/.test(card) && /weekStrip\(week\.get\(h\.practiceId\)/.test(card) && /days\[6\] = on/.test(card))
  ok('the strip read stops before today, so today has one source (the tick)', /gte\('created_at', weekStartIso\(new Date\(\)\)\)\.lt\('created_at', day\)/.test(card))
  ok('a group folded as done keeps the protocol mounted (hidden, not unmounted)', /<ul hidden=\{isFolded\(slot\)\}>/.test(card) && (card.match(/<MorningProtocol /g) ?? []).length === 1)
  ok('"Open Protocol" unfolds Morning, where the blocks are', /if \(forceProtocol\) setUnfolded\(u => new Set\(u\)\.add\('morning'\)\)/.test(card) && /ref=\{slot === 'morning' \? protocolRef : undefined\}/.test(card))
  ok('a lone group draws a circle, since an SVG arc cannot close on itself (Codex r1)', /a\.end - a\.start >= 360 \?/.test(card) && /<circle cx=\{c\} cy=\{c\} r=\{r\}[^>]*pathLength=\{1\}/.test(card))
  ok('a kept habit shows no trial day (Codex r1)', /addedAt: r\.practice_practices\?\.status === 'kept' \? null : r\.added_at/.test(card))
  ok('the clock ticks, so NOW moves with the day on an open tab (Codex r1)', /setInterval\(\(\) => setNow\(new Date\(\)\), 60_000\)/.test(card))
  ok('ring: a thin arc beside a big one never reverses (1 protocol vs 36 to-dos, Codex r2)', ringArcs([{ key: 'm', total: 1, done: 0 }, { key: 'a', total: 36, done: 0 }]).every(a => a.end > a.start))
  ok('a tab open across midnight re-reads the day (Codex r2)', /useEffect\(\(\) => \{ if \(loadedFor && loadedFor !== localMidnightIso\(now\)\) void load\(\) \}, \[now, loadedFor, load\]\)/.test(card))
  ok('to-dos not yet read never make the day "all done" (Codex r2)', /left === 0 \? \(todos === null \? 'done · reading your to-dos' : 'all done today'\)/.test(card))
  ok('the card follows the theme: no forced dark class (Andrew 12-15)', !/className="dark /.test(card) && /data-check="today-card"/.test(card))
  ok('a habit row shows its title and one short line; the full practice opens from its own button', /line-clamp-2/.test(card) && /truncate/.test(card) && /data-check="habit-more"/.test(card) && /\{open && full && <p/.test(card))
}

console.log(`today-checklist: ${checks - fails}/${checks} checks passed — habit ticks, morning blocks and uncounted workout opener`)
if (fails) process.exit(1)
