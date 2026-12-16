// The home Today list (FOR-455). Its own file, so reverting the feature does
// not take the check with it. Whetstone's three criteria:
//   1. ticking a habit on Today writes that day's practice_checkins row
//   2. (the idea card's one button: practice-card-labels.mjs)
//   3. the protocol is one row in Morning; Morning habits stay their own rows
// The tick rule and the grouping RUN here against an in-memory database; the
// card is a signed-in client component, so its wiring is read from source.
import { readFileSync } from 'node:fs'
const { checkInHabit, validSince, MAX_DAY_MS } = await import('../../src/lib/practice/checkin.ts')
const { todayGroups, localMidnightIso } = await import('../../src/lib/today.ts')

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
  ok('since: older than a day and a half is refused, so an untick cannot reach old days', !(await checkInHabit(db, admin, UID, P1, false, ancient, now)).ok && s.practice_checkins.length === 1)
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
ok('a habit tick posts action checkin with the day\'s start', /action: 'checkin', practiceId: h\.practiceId, done, since: localMidnightIso\(new Date\(\)\)/.test(card))
ok('the route takes checkin and runs checkInHabit', /z\.literal\('checkin'\)/.test(route) && /checkInHabit\(supabase, createAdminClient\(\), user\.id/.test(route))
ok('done state is read back from practice_checkins since local midnight', /from\('practice_checkins'\)\.select\('ref_id'\)\.eq\('kind', 'habit_done'\)\.gte\('created_at', day\)/.test(card) && /const day = localMidnightIso\(new Date\(\)\)/.test(card))
ok('the protocol is ONE row, rendered once, in the morning group', (card.match(/<MorningProtocol /g) ?? []).length === 1 && /slot === 'morning' && \([\s\S]{0,200}data-check="protocol-row"|slot === 'morning' && \([\s\S]{0,400}protocol-row/.test(card))
{ // The protocol row's <li> closes before the habit rows start: habits are never inside it.
  const rowAt = card.indexOf('data-check="protocol-row"'), habitsAt = card.indexOf('{g.habits.map(habitRow)}')
  const liClose = card.indexOf('</li>', card.indexOf('<MorningProtocol '))
  ok('habit rows are siblings after the protocol row, never inside it', rowAt > 0 && /<MorningProtocol [^>]*\/>/.test(card) && liClose > rowAt && liClose < habitsAt)
}
ok('the routine stays mounted so the row reads its progress from it', /hidden=\{!protocolOpen\}/.test(card) && /onProgress=\{setProgress\}/.test(card))
ok('objectives sit under Anytime, through their one writer', /anytime[\s\S]{0,200}<DailyObjectivesCard bare \/>/.test(card))
ok('the dashboard renders the Today card, and no second protocol or objectives card', /<TodayCard/.test(dash) && !/<MorningProtocol/.test(dash) && !/<DailyObjectivesCard/.test(dash))
ok('a list loaded yesterday is re-read, never ticked (Codex r1)', /if \(loadedFor !== localMidnightIso\(new Date\(\)\)\) \{[^}]*await load\(\); return \}/.test(card) && /visibilitychange/.test(card))
ok('every "Open Protocol" press reopens the row, not only the first', /\[forceProtocol, openProtocolNonce\]/.test(card) && /setOpenProtocolNonce\(n => n \+ 1\)/.test(dash))
ok('every row is a 48px target', (card.match(/min-h-12/g) ?? []).length >= 3)

console.log(`today-checklist: ${checks - fails}/${checks} checks passed — a tick writes the day's row, the protocol is one Morning row, habits stay their own rows`)
if (fails) process.exit(1)
