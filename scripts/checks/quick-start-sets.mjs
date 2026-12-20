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

async function setup(initial = {}, rows = [], before) {
  const workout = { id: 'w', user_id: 'u', status: 'active' }
  const calls = [], errors = []
  const db = {
    before,
    from(table) {
      const filters = {}
      let action = 'read', values, columns, orderBy, limit
      const query = {
        select(fields) { columns = fields.split(',').map(s => s.trim()); return query },
        eq(key, value) { filters[key] = value; return query },
        match(where) { Object.assign(filters, where); return query },
        order(key) { orderBy = key; return query },
        limit(count) { limit = count; return query },
        insert(data) { action = 'insert'; values = data; return query },
        update(data) { action = table === 'workouts' ? 'finish' : 'update'; values = data; return query },
        maybeSingle: run, single: run,
        then(resolve, reject) { return run(true).then(resolve, reject) },
      }
      async function run(many = false) {
        const call = { action: many ? 'load' : action, values, filters }
        calls.push(call)
        const override = await db.before?.(call)
        if (override) return override
        const source = table === 'workouts' ? [workout] : rows
        let matches = source.filter(r => Object.entries(filters).every(([k,v]) => r[k] === v))
        if (orderBy) matches.sort((a, b) => a[orderBy].localeCompare(b[orderBy]))
        if (limit !== undefined) matches = matches.slice(0, limit)
        const project = r => Object.fromEntries(columns.map(k => [k, r[k]]))
        if (many) return { data: matches.map(project) }
        if (action === 'insert') {
          if (rows.some(r => r.id === values.id)) return { error: { code: '23505' } }
          rows.push({ ...values })
          return { data: { id: values.id } }
        }
        if (matches.length > 1) return failure
        if (!matches.length) return empty
        if (values) Object.assign(matches[0], values)
        return { data: project(matches[0]) }
      }
      return query
    },
  }
  const player = await createQuickStart(db, 'u', 'w', exercises, initial, failed => errors.push(failed))
  return { ...player, rows, workout, calls, errors, db }
}

{
  const s = await setup()
  s.change(row, 0, 'weight', '120')
  s.change(row, 0, 'reps', '6')
  await tick()
  assert.deepEqual(s.calls.map(c => c.action), ['load'])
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
  const s = await setup()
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
  const s = await setup()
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
    const s = await setup()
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
  const s = await setup()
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
  const s = await setup()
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

const prior = { id: 'old', workout_id: 'w', user_id: 'u', exercise_name: 'Row', set_number: 1, completed: true, weight_lbs: 120, reps: 5 }
const draft = { 'a-0': { weight: '100', reps: '3', completed: true } }
const reload = logs => JSON.parse(JSON.stringify(logs))

// Restore all saved sets, including unchecked ones. Only a fresh toggle may
// uncheck the saved Row. A missing checked set still needs its first save.
{
  const s = await setup({
    'a-0': { weight: '91', reps: '3', completed: false },
    'ex-1-1': { weight: '82', reps: '4', completed: true },
    'ex-1-2': { weight: '50', reps: '5' },
  }, [
    { ...prior, id: 'other', user_id: 'someone', completed: false },
    { ...prior, id: 'elsewhere', workout_id: 'other', completed: false },
    { ...prior }, { ...prior, id: 'repeat', set_number: 3, completed: false },
  ])
  assert.equal(s.getLogs()['a-0'].completed, true)
  assert.equal(s.getLogs()[repeat.id + '-0'].completed, false)
  s.change(row, 0)
  assert.equal(await s.finish(), 'saved')
  assert.deepEqual(s.rows.map(r => r.completed), [false, false, false, false, true])
  assert.equal(s.rows[4].weight_lbs, 82)
}

// Duplicate rows arrive in reverse ID order. Reload, edit and retry must
// consistently use the same one, leaving the other row alone.
{
  const s = await setup(draft, [{ ...prior, id: 'z', weight_lbs: 90 }, { ...prior, id: 'a' }])
  assert.equal(s.getLogs()['a-0'].weight, '120')
  s.db.before = ({ action }) => action === 'update' ? failure : undefined
  s.change(row, 0, 'weight', '130')
  assert.equal(await s.finish(), 'sets')
  s.db.before = null
  assert.equal(await s.finish(), 'saved')
  assert.deepEqual(s.rows.map(r => r.weight_lbs), [90, 130])
  assert.equal(s.calls.some(c => c.action === 'insert'), false)
}

// Lose the first reply, then reload before the first insert is visible.
// Its commit races the new player's insert, with only the primary key unique.
{
  const a = await setup()
  let delayed
  a.db.before = ({ action, values }) => {
    if (action !== 'insert') return
    delayed = values
    throw Error('lost response')
  }
  a.change(row, 0, 'weight', '100')
  const saved = reload(a.change(row, 0))
  await tick()
  assert.equal(a.errors.at(-1), true)
  const b = await setup(saved, a.rows)
  b.db.before = ({ action }) => {
    if (action === 'insert') b.rows.push(delayed)
  }
  assert.equal(await b.finish(), 'saved')
  assert.equal(b.calls.find(c => c.action === 'insert').values.id, delayed.id)
  assert.equal(b.rows.length, 1)
  assert.equal(b.calls.some(c => c.action === 'update'), false)
}

// Device A's snapshot predates B's edit. Finish must leave B's values
// alone, even if B makes a further edit after A reloads.
for (const editAfterReload of [false, true]) {
  const a = await setup()
  a.change(row, 0, 'weight', '100')
  a.change(row, 0, 'reps', '3')
  const saved = reload(a.change(row, 0))
  await tick()
  const b = await setup({}, a.rows)
  b.change(row, 0, 'weight', '120')
  b.change(row, 0, 'reps', '5')
  await tick()
  const restored = await setup(saved, a.rows)
  assert.equal(restored.getLogs()['a-0'].weight, '120')
  assert.equal(summarizeSets(exercises, restored.getLogs(), {}).volume, 600)
  if (editAfterReload) {
    b.change(row, 0, 'weight', '125')
    await tick()
  }
  assert.equal(await restored.finish(), 'saved')
  assert.equal(a.rows[0].weight_lbs, editAfterReload ? 125 : 120)
  assert.deepEqual(restored.calls.map(c => c.action), ['load', 'finish'])
}

// A missing draft is insert-only, even after failure or a unique conflict.
for (const conflict of [false, true]) {
  const s = await setup(reload(draft))
  s.db.before = ({ action }) => action === 'read' ? failure : undefined
  assert.equal(await s.finish(), 'sets')
  assert.equal(s.workout.status, 'active')
  if (!conflict) s.rows.push({ ...prior })
  s.db.before = ({ action }) => {
    if (action !== 'insert') return
    s.rows.push({ ...prior })
    return { error: { code: '23505' } }
  }
  assert.equal(await s.finish(), 'saved')
  assert.equal(s.getLogs()['a-0'].weight, '120')
  assert.deepEqual(s.rows, [prior])
  assert.equal(s.calls.some(c => c.action === 'update'), false)
}

// A fresh edit to a restored, previously missing set may update a row
// that appeared after load, including on retry.
{
  const s = await setup(reload(draft))
  s.rows.push({ ...prior })
  s.db.before = ({ action }) => action === 'update' ? failure : undefined
  s.change(row, 0, 'weight', '135')
  assert.equal(await s.finish(), 'sets')
  s.db.before = null
  assert.equal(await s.finish(), 'saved')
  assert.deepEqual(s.rows, [{ ...prior, weight_lbs: 135, reps: 3 }])
}

// A failed restore must never be mistaken for an empty workout.
for (const result of [failure, empty, () => { throw Error('network') }]) {
  const rows = [{ ...prior }]
  await assert.rejects(setup(reload(draft), rows, () => typeof result === 'function' ? result() : result))
  assert.deepEqual(rows, [prior])
}

console.log('Quick Start set writes, ordering, retries, reload, duplicates, two devices and finish passed')
