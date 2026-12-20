// FOR-510. Run the player's write and finish paths against an in-memory Supabase fake.
import assert from 'node:assert/strict'
import { prepareExercises, createQuickStart, summarizeSets } from '../../src/lib/quickStart.ts'

const exercises = prepareExercises([
  { id: 'a', name: 'Row', sets: 2 },
  { name: 'Press', sets: 3 },
  { id: 'a', name: 'Row', sets: 1 },
])
const [row, press, repeat] = exercises
assert.equal(press.id, 'ex-1')
assert.notEqual(row.id, repeat.id)
assert.deepEqual(prepareExercises([{ name: 'Row', sets: 2 }, { name: 'Row', sets: 1 }]).map(e => e.offset), [0, 2])

const failure = { error: { code: 'offline' }, data: null }
const empty = { error: null, data: null }
const tick = () => new Promise(resolve => setImmediate(resolve))

function setup(initial = {}) {
  const rows = []
  const workout = { id: 'w', user_id: 'u', status: 'active' }
  const calls = [], errors = []
  const db = {
    from(table) {
      const filters = {}
      let action = 'read', values
      const query = {
        select() { return query },
        eq(key, value) { filters[key] = value; return query },
        match(where) { Object.assign(filters, where); return query },
        insert(data) { action = 'insert'; values = data; return query },
        update(data) { action = table === 'workouts' ? 'finish' : 'update'; values = data; return query },
        maybeSingle: run, single: run,
      }
      async function run() {
        const call = { action, values, filters }
        calls.push(call)
        const override = await db.before?.(call)
        if (override) return override
        const source = table === 'workouts' ? [workout] : rows
        const matches = source.filter(r => Object.entries(filters).every(([k,v]) => r[k] === v))
        if (action === 'insert') {
          if (rows.some(r => r.id === values.id)) return { error: { code: '23505' } }
          rows.push({ ...values })
          return { data: { id: values.id } }
        }
        if (matches.length > 1) return failure
        if (!matches.length) return empty
        if (values) Object.assign(matches[0], values)
        return { data: { id: matches[0].id } }
      }
      return query
    },
  }
  const player = createQuickStart(db, 'u', 'w', exercises, initial, failed => errors.push(failed))
  return { ...player, rows, workout, calls, errors, db }
}

{
  const s = setup()
  s.change(row, 0, 'weight', '120')
  s.change(row, 0, 'reps', '6')
  await tick()
  assert.equal(s.calls.length, 0)
  s.change(row, 0)
  s.change(press, 1, 'weight', '85.5')
  s.change(press, 1, 'reps', '5')
  s.change(press, 1)
  s.change(repeat, 0, 'weight', '180')
  s.change(repeat, 0)
  await tick()
  assert.deepEqual(s.rows.map(r => [r.user_id, r.workout_id, r.exercise_name, r.set_number, r.weight_lbs, r.reps, r.completed]), [
    ['u', 'w', 'Row', 1, 120, 6, true], ['u', 'w', 'Press', 2, 85.5, 5, true], ['u', 'w', 'Row', 3, 180, 0, true],
  ])
  s.change(row, 0)
  await tick()
  assert.equal(s.rows[0].completed, false)
  s.change(row, 0)
  s.change(repeat, 0)
  s.change(row, 0, 'weight', '115.5')
  const logs = s.change(row, 0, 'reps', '8')
  assert.equal(await s.finish(), 'saved')
  assert.equal(s.rows.length, 3)
  assert.deepEqual(s.rows.map(r => [r.weight_lbs, r.reps, r.completed]), [[115.5, 8, true], [85.5, 5, true], [180, 0, false]])
  assert.deepEqual(summarizeSets(exercises, logs, { Row: 110, Press: 90 }), {
    volume: 115.5 * 8 + 85.5 * 5, newPRs: [{ exercise: 'Row', weight: 115.5, reps: 8 }],
  })
  assert.equal(s.workout.status, 'completed')
  assert.ok(s.workout.completed_at)
}

// Hold the first insert. Another set may finish first, but a second write to
// the held set and the workout update must both wait.
{
  const s = setup()
  let releaseInsert, releaseUpdate
  const slowInsert = new Promise(resolve => { releaseInsert = resolve })
  const slowUpdate = new Promise(resolve => { releaseUpdate = resolve })
  s.db.before = ({ action, values }) => {
    if (action === 'insert' && values.exercise_name === 'Row') return slowInsert
    if (action === 'update' && values.reps === 9) return slowUpdate
  }
  s.change(row, 0)
  await tick()
  s.change(row, 0, 'weight', '107')
  s.change(row, 0, 'reps', '9')
  s.change(press, 0)
  const finishing = s.finish()
  await tick()
  assert.deepEqual(s.rows.map(r => r.exercise_name), ['Press'])
  assert.equal(s.calls.filter(c => c.action === 'read').length, 2)
  assert.equal(s.workout.status, 'active')
  releaseInsert()
  await tick()
  assert.equal(s.rows[1].reps, 0)
  assert.equal(s.workout.status, 'active')
  assert.equal(await s.finish(), 'busy')
  assert.equal(s.change(row, 0, 'reps', '20')['a-0'].reps, '9')
  releaseUpdate()
  assert.equal(await finishing, 'saved')
  assert.deepEqual(s.rows.map(r => [r.weight_lbs, r.reps]), [[0, 0], [107, 9]])
  assert.equal(s.calls.at(-1).action, 'finish')
}

// Another set's success must not clear a failed uncheck or let Finish skip it.
{
  const s = setup()
  s.change(row, 0)
  await tick()
  s.db.before = ({ action }) => action === 'update' ? failure : undefined
  s.change(row, 0)
  await tick()
  s.change(press, 0)
  await tick()
  assert.equal(s.errors.at(-1), true)
  assert.equal(await s.finish(), 'sets')
  assert.equal(s.rows[0].completed, true)
  s.db.before = null
  assert.equal(await s.finish(), 'saved')
  assert.deepEqual(s.rows.map(r => r.completed), [false, true])
}

for (const action of ['read', 'insert', 'update', 'finish']) {
  for (const result of [failure, () => { throw Error('network') }, ...(action === 'read' ? [] : [empty])]) {
    const s = setup()
    if (action === 'update') {
      s.change(row, 0)
      await tick()
    }
    s.db.before = call => call.action === action ? (typeof result === 'function' ? result() : result) : undefined
    s.change(row, 0, 'weight', '95')
    if (action !== 'update') s.change(row, 0)
    await tick()
    if (action !== 'finish') assert.equal(s.errors.at(-1), true)
    assert.equal(await s.finish(), action === 'finish' ? 'status' : 'sets')
    assert.equal(s.workout.status, 'active')
    if (action !== 'finish') {
      assert.equal(s.calls.filter(c => c.action === action).length, 2)
      assert(!s.calls.some(c => c.action === 'finish'))
    }
    if (action === 'read' || action === 'update') assert.equal(s.calls.filter(c => c.action === 'insert').length, action === 'read' ? 0 : 1)
    s.db.before = null
    assert.equal(await s.finish(), 'saved')
    assert.equal(s.rows.length, 1)
    assert.equal(s.rows[0].weight_lbs, 95)
    assert.equal(s.errors.at(-1), false)
  }
}

// The first request can still commit between the retry's lookup and insert.
// Without a unique set index only the original primary key prevents a duplicate.
{
  const s = setup()
  let delayed
  s.db.before = ({ action, values }) => {
    if (action !== 'insert') return
    if (delayed) {
      s.rows.push(delayed)
      return
    }
    delayed = values
    throw Error('timeout')
  }
  s.change(row, 0)
  await tick()
  s.change(row, 0, 'weight', '42')
  assert.equal(await s.finish(), 'saved')
  assert.equal(s.rows.length, 1)
  assert.equal(s.rows[0].weight_lbs, 42)
}

// A committed insert with a lost reply, or a competing insert with a future unique key.
for (const conflict of [false, true]) {
  const s = setup()
  s.db.before = ({ action, values }) => {
    if (action !== 'insert') return
    s.rows.push({ ...values, id: conflict ? 'winner' : values.id, reps: 1 })
    if (conflict) return { error: { code: '23505' } }
    throw Error('lost response')
  }
  s.change(row, 0, 'reps', '7')
  s.change(row, 0)
  assert.equal(await s.finish(), 'saved')
  assert.equal(s.rows.length, 1)
  assert.equal(s.rows[0].reps, 7)
  assert.equal(s.calls.filter(c => c.action === 'insert').length, 1)
}

{
  const s = setup({ 'a-0': { weight: '91', reps: '3', completed: false }, 'ex-1-1': { weight: '82', reps: '4', completed: true } })
  const prior = { id: 'old', workout_id: 'w', user_id: 'u', exercise_name: 'Row', set_number: 1, completed: true }
  s.rows.push({ ...prior, id: 'other', user_id: 'someone' }, { ...prior, id: 'elsewhere', workout_id: 'other' }, prior)
  assert.equal(await s.finish(), 'saved')
  assert.deepEqual(s.rows.map(r => r.completed), [true, true, false, true])
  assert.equal(s.rows[3].weight_lbs, 82)
}

console.log('Quick Start set writes, ordering, retries and finish passed')
