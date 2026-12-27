// FOR-513. A set save loses its reply, a newer one lands, then the first one
// reaches the database. The newer value must stay, in Quick Start and in the
// program logger.
import assert from 'node:assert/strict'
import { prepareExercises, createQuickStart } from '../../src/lib/quickStart.ts'
import { saveSessionSet } from '../../src/lib/setVersion.ts'
import { sessionWriter } from '../../src/lib/programs/sessionLogs.ts'

let checks = 0
const same = (got, want, what) => { assert.deepEqual(got, want, what); checks++ }
const tick = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise(r => setImmediate(r)) }

// A table that runs each statement when it ARRIVES, against the rows of that
// moment. `lose` makes the next write look failed and hands back a function
// that lets it arrive later.
function database(rows, key) {
  let losing = false
  let late
  const db = { rows, lose() { losing = true }, arrive: () => late(), from }
  function from(table) {
    const filters = []
    let action = 'read', values, limit, one = false
    const q = {
      select: () => q, order: () => q,
      limit(n) { limit = n; return q },
      eq(k, v) { filters.push([k, v]); return q },
      is(k, v) { filters.push([k, v]); return q },
      match(o) { filters.push(...Object.entries(o)); return q },
      insert(v) { action = 'insert'; values = v; return q },
      update(v) { action = 'update'; values = v; return q },
      single() { one = true; return q }, maybeSingle() { one = true; return q },
      then: (ok, no) => send().then(ok, no),
    }
    function run() {
      if (table === 'workouts') return { data: { id: 'w' }, error: null }
      if (action === 'insert') {
        const added = { id: `row-${rows.length}`, version: 0, ...values }
        if (rows.some(r => r.id === added.id || key?.every(k => (r[k] ?? null) === (added[k] ?? null)))) {
          return { data: null, error: { code: '23505' } }
        }
        rows.push(added)
        return { data: { ...added }, error: null }
      }
      let hit = rows.filter(r => filters.every(([k, v]) => (r[k] ?? null) === (v ?? null)))
      if (limit) hit = hit.slice(0, limit)
      if (action === 'update') hit.forEach(r => Object.assign(r, values))
      const copy = hit.map(r => ({ ...r }))
      return { data: one ? copy[0] ?? null : copy, error: null }
    }
    async function send() {
      if (losing && action !== 'read') {
        losing = false
        late = run
        throw new Error('reply lost')
      }
      return run()
    }
    return q
  }
  return db
}

// ── Quick Start ─────────────────────────────────────────────────────────────
const exercises = prepareExercises([{ id: 'a', name: 'Row', sets: 1, reps: '5' }])
const saved = { id: 's1', user_id: 'u', workout_id: 'w', exercise_name: 'Row', set_number: 1, weight_lbs: 100, reps: 5, completed: true, version: 0 }
const quick = async rows => {
  const db = database(rows)
  return { db, player: await createQuickStart(db, 'u', 'w', exercises, {}, () => {}) }
}
for (const newer of ['135', '100']) {
  // 100 is the value the row already holds: going back to it must still count as a save.
  const { db, player } = await quick([{ ...saved }])
  db.lose()
  player.change(exercises[0], 0, 'weight', '130')
  await tick()
  player.change(exercises[0], 0, 'weight', newer)
  same(await player.finish(), 'saved', 'the newer save lands and the workout finishes')
  db.arrive()
  same(db.rows[0].weight_lbs, Number(newer), `a late 130 does not replace ${newer}`)
}
{
  const { db, player } = await quick([])
  db.lose()
  player.change(exercises[0], 0)
  await tick()
  player.change(exercises[0], 0, 'weight', '135')
  same(await player.finish(), 'saved', 'a set whose first save was lost still saves')
  db.arrive()
  same(db.rows.map(r => r.weight_lbs), [135], 'a late first save adds no second row and changes nothing')
}
{
  // The late save lands first after all: the next one is not blocked by it.
  const { db, player } = await quick([{ ...saved }])
  db.lose()
  player.change(exercises[0], 0, 'weight', '130')
  await tick()
  db.arrive()
  same(db.rows[0].weight_lbs, 130, 'a lost save that lands before the next one counts')
  player.change(exercises[0], 0, 'weight', '135')
  await player.finish()
  same(db.rows[0].weight_lbs, 135, 'and the next one replaces it')
}

// ── Program sets ────────────────────────────────────────────────────────────
const slotKey = ['user_id', 'generated_workout_id', 'block_name', 'slot', 'set_number']
const oldKey = slotKey.filter(k => k !== 'slot')
let day = 0
const program = (rows, key) => {
  const db = database(rows, key)
  const base = { user_id: 'u', generated_workout_id: `day-${day++}`, week_number: 1, day_number: 1 }
  rows.forEach(r => Object.assign(r, base))
  return { db, writer: sessionWriter(base, row => saveSessionSet(db, row), async () => ({ error: null })) }
}
const set = (weight, slot = 'top', n = 1) => ({ block_name: 'Squat', slot, set_number: n, log_type: 'strength_set', weight_lbs: weight, reps: 5, completed: true })

for (const key of [slotKey, oldKey]) {
  const kind = key === slotKey ? 'slot key' : 'old key'
  for (const start of [[], [{ id: 'p1', version: 3, ...set(100) }]]) {
    const { db, writer } = program(start, key)
    db.lose()
    writer.save([set(130)])
    await tick()
    same(writer.status(), 'failed', `${kind}: a lost reply shows as not saved`)
    writer.save([set(135)])
    await writer.drain()
    db.arrive()
    same(db.rows.map(r => r.weight_lbs), [135], `${kind}: a late 130 does not replace 135`)
  }
  {
    // The same lift on two cards: one row each with the slot key, one shared row with the old one.
    const { db, writer } = program([], key)
    writer.save([set(200), set(150, 'backoff')])
    await writer.drain()
    same(db.rows.map(r => [r.slot, r.weight_lbs]), key === slotKey ? [['top', 200], ['backoff', 150]] : [['backoff', 150]], `${kind}: rows are kept as the key allows`)
  }
  {
    const { db, writer } = program([], key)
    const note = notes => ({ block_name: 'Sprints', slot: null, set_number: null, log_type: 'monostructural', notes, completed: true })
    writer.save([note('easy')])
    await writer.drain()
    writer.save([note('hard')])
    await writer.drain()
    same(db.rows.map(r => r.notes), ['hard'], `${kind}: conditioning, which has no set number, updates its one row`)
  }
}
{
  // Another device saved in between the read and the write: say so, then save on the retry.
  const { db, writer } = program([{ id: 'p1', version: 0, ...set(100) }], slotKey)
  const from = db.from
  let reads = 0
  db.from = table => {
    const q = from(table)
    const { update } = q
    q.update = v => { if (!reads++) db.rows[0].version = 5; return update(v) }
    return q
  }
  writer.save([set(110)])
  await tick()
  same([writer.status(), db.rows[0].weight_lbs], ['failed', 100], 'a save beaten by another device is not reported as saved')
  await writer.drain()
  same([writer.status(), db.rows[0].weight_lbs, db.rows[0].version], ['saved', 110, 6], 'and the retry saves it')
}

console.log(`late-set-saves: ${checks} checks passed — a delayed older save never replaces a newer one`)
