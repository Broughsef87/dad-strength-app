// FOR-508 / FOR-509. Run the same card edits, remounts, queue and finish gate as the day page.
import assert from 'node:assert/strict'
import { editSets, sessionWriter, setEntries, setLog, setRows } from '../../src/lib/programs/sessionLogs.ts'

const base = { user_id: 'u', generated_workout_id: 'day', week_number: 1, day_number: 1 }
const lift = { kind: 'lift', name: 'Clean', slot: 'top', sets: 3, reps: 3, targetWeightLbs: 100 }
const row = (number, weight, slot = 'top') => ({
  block_name: lift.name, slot, set_number: number, log_type: 'strength_set',
  weight_lbs: weight, reps: 3, completed: true,
})
const ok = { error: null }
const fail = { error: { message: 'offline' } }
const tick = () => new Promise(resolve => setImmediate(resolve))
function gate() {
  let release
  const wait = new Promise(resolve => { release = resolve })
  return { wait, release }
}

// A slow request would arrive last without ordering. Read back BEFORE it lands.
{
  const slow = gate()
  const sent = []
  const landed = []
  const writer = sessionWriter(base, async r => {
    sent.push(r)
    if (sent.length === 1) await slow.wait
    landed.push(r.weight_lbs)
    return ok
  })
  const loaded = [row(1, 80), row(1, 220, 'other')]
  const read = (item = lift) => setEntries(item, writer.overlay(loaded))
  writer.save([row(1, 105)])
  await tick()
  writer.save([row(1, 110)])
  writer.save([row(1, 115), row(2, 120), row(3, 125)])
  writer.resize(lift, 4)
  const grown = read({ ...lift, sets: 4 })
  assert.deepEqual(grown.map(s => [s.weight, s.reps, s.done]), [
    ['115', '3', true], ['120', '3', true], ['125', '3', true], ['', '', false],
  ])
  assert.equal(read({ ...lift, slot: 'other' })[0].weight, '220')
  assert.equal(read({ ...lift, name: 'Another lift' })[0].done, false)
  const changed = editSets(grown, 3, 'done', true)
  assert.deepEqual(changed.map(s => s.setIndex), [3])
  assert.deepEqual(editSets(grown, 0, 'weight', '115'), [])
  let finished = false
  const finishing = writer.finish(async () => { finished = true })
  await tick()
  assert.equal(finished, false)
  assert.equal(sent.length, 1)
  slow.release()
  await finishing
  assert.equal(finished, true)
  assert.deepEqual(landed, [105, 115, 120, 125])
  assert.equal(read()[0].weight, '115')
}

// Return an error for one set and reject a different request. Saving
// conditioning and recovering one failed set cannot clear the other.
{
  const attempts = []
  const jump = { kind: 'plyo', name: 'Jump', slot: 'power', sets: 3, reps: 4 }
  const outside = { block_name: 'Sprints', slot: null, set_number: null, log_type: 'monostructural', notes: 'easy', completed: true }
  const retry = gate()
  let offline = true
  const writer = sessionWriter(base, async r => {
    attempts.push(r)
    if (r.set_number === 1 && attempts.length === 1) throw Error('connection lost')
    if (r.set_number === 2 && offline) return fail
    if (r.set_number === 2) await retry.wait
    return ok
  })
  const statuses = []
  const unsubscribe = writer.subscribe(() => statuses.push(writer.status()))
  const sets = setEntries(jump, [])
  writer.save(setRows(jump, [sets[0], sets[1]], 'soft landing'))
  await tick()
  assert.equal(writer.status(), 'failed')
  assert.equal(attempts.length, 2, 'no busy retry loop')
  assert.equal(sessionWriter(base, async () => assert.fail('duplicate writer')), writer)
  writer.save([outside])
  await tick()
  assert.deepEqual(attempts.map(r => r.set_number), [1, 2, 1, 2, null])
  assert.equal(writer.status(), 'failed')
  assert.equal(writer.overlay([]).find(r => r.block_name === 'Sprints').notes, 'easy')
  let finished = 0
  const complete = async () => { finished++ }
  await assert.rejects(writer.finish(complete), /unsaved/)
  assert.equal(finished, 0)
  assert.equal(attempts.length, 6, 'finish retried only the outstanding row')
  assert.equal(writer.status(), 'failed')
  assert.equal(setLog(jump, writer.overlay([]), 1).notes, 'soft landing')
  const changed = editSets(setEntries(jump, writer.overlay([])), 1, 'reps', '')
  assert.deepEqual(changed.map(s => s.setIndex), [1, 2])
  writer.save(setRows(jump, changed))
  await tick()
  assert.equal(setEntries(jump, writer.overlay([]))[1].reps, '')
  assert.equal(writer.status(), 'failed')
  offline = false
  const finishing = writer.finish(complete)
  await tick()
  assert.equal(finished, 0)
  assert.equal(writer.status(), 'failed', 'retry is still in flight')
  assert.equal(attempts.at(-1).reps, null, 'the latest edit supersedes the failed payload')
  assert.ok(statuses.slice(statuses.indexOf('failed')).every(s => s === 'failed'))
  retry.release()
  await finishing
  assert.equal(finished, 1)
  assert.equal(writer.status(), 'saved')
  assert.ok(attempts.every(r => !('entry' in r)))
  writer.save(setRows(jump, [sets[0]], 'updated note'))
  await writer.drain()
  assert.equal(attempts.at(-1).notes, 'updated note')
  assert.equal(attempts.at(-1).set_number, 1)
  unsubscribe()
}

// Shrink while an old save is in flight. A queued edit to a removed row
// is discarded. The old response must arrive BEFORE either delete.
{
  const slow = gate()
  const calls = []
  let db = [row(1, 100), row(3, 220, 'other'), row(3, 90, null)]
  const writer = sessionWriter(base, async r => {
    await slow.wait
    calls.push(['save', r.set_number])
    db.push(r)
    return ok
  }, async cut => {
    calls.push(['delete', cut.slot])
    assert.equal(cut.generated_workout_id, 'day')
    assert.equal(cut.user_id, 'u')
    db = db.filter(r => r.slot !== cut.slot || r.block_name !== cut.block_name || r.set_number <= cut.above)
    return ok
  })
  writer.save([row(2, 120), row(3, 125)])
  await tick()
  writer.resize(lift, 1)
  assert.deepEqual(writer.overlay(db).map(r => r.weight_lbs), [100, 220])
  await tick()
  assert.deepEqual(calls, [])
  slow.release()
  await writer.drain()
  assert.deepEqual(calls, [['save', 2], ['delete', 'top'], ['delete', null]])
  assert.deepEqual(db.map(r => r.weight_lbs), [100, 220])
  writer.resize({ ...lift, sets: 1 }, 3)
  assert.deepEqual(setEntries(lift, writer.overlay(db)).map(s => s.weight), ['100', '', ''])
}

// A failed delete is still a barrier for an immediate regrowth, including
// when just the second (legacy) delete failed.
{
  let offline = true
  const operations = []
  const writer = sessionWriter(base, async r => {
    operations.push(r.weight_lbs)
    return ok
  }, async cut => {
    operations.push(cut.slot)
    if (offline && cut.slot == null) throw Error('offline')
    return ok
  })
  writer.resize(lift, 2)
  await tick()
  writer.resize({ ...lift, sets: 2 }, 3)
  writer.save([row(3, 160)])
  await assert.rejects(writer.finish(async () => assert.fail('finished with a failed delete')), /unsaved/)
  assert.equal(writer.status(), 'failed')
  assert.ok(!operations.includes(160))
  assert.equal(setEntries(lift, writer.overlay([row(3, 99)]))[2].weight, '160')
  offline = false
  await writer.drain()
  assert.deepEqual(operations.slice(-3), ['top', null, 160])
  assert.equal(writer.status(), 'saved')
}

// Finish starts before the failure is known. It must wait for the failed
// request AND a retry. A newer value typed during the wait must win.
{
  const slow = gate()
  const attempts = []
  const writer = sessionWriter(base, async r => {
    attempts.push(r.weight_lbs)
    if (attempts.length === 1) await slow.wait
    return attempts.length < 3 ? fail : ok
  })
  writer.save([row(1, 90)])
  await tick()
  const finishing = writer.finish(async () => {
    assert.deepEqual(attempts, [90, 95, 95])
  })
  writer.save([row(1, 95)])
  slow.release()
  await finishing
  assert.equal(writer.status(), 'saved')
  assert.notEqual(sessionWriter(base, async () => ok), writer, 'clean sessions can read fresh data')
}

// Navigation and swaps cannot retarget old operations. A new day can
// finish while an older day's request is still in flight.
{
  const identity = { ...base }
  const slow = gate()
  const landed = []
  const old = sessionWriter(identity, async r => {
    await slow.wait
    landed.push(r)
    return ok
  })
  old.save([row(1, 140)])
  await tick()
  const queued = row(1, 100, 'backoff')
  old.save([queued, { ...row(1, 80), block_name: 'Substitute' }])
  queued.slot = 'swapped'
  identity.generated_workout_id = 'rebuilt'
  identity.day_number = 2
  const next = sessionWriter(identity, async r => { landed.push(r); return ok })
  const metcon = { block_name: 'Bike', log_type: 'metcon', slot: null, set_number: null, completed: true }
  next.save([{ ...metcon, metcon_rounds: 3 }])
  next.save([{ ...metcon, metcon_rounds: 4 }])
  await next.drain()
  assert.equal(landed.length, 1)
  assert.equal(landed[0].metcon_rounds, 4)
  next.save([{ ...metcon, metcon_rounds: 4, completed_at: 'different' }])
  await next.drain()
  assert.equal(landed.length, 1, 'an unchanged result does not rewrite its timestamp')
  assert.equal(old.status(), 'saving')
  slow.release()
  await old.drain()
  assert.deepEqual(landed.map(r => [r.generated_workout_id, r.day_number, r.slot, r.block_name]), [
    ['rebuilt', 2, null, 'Bike'], ['day', 1, 'top', 'Clean'],
    ['day', 1, 'backoff', 'Clean'], ['day', 1, 'top', 'Substitute'],
  ])
}

// Exercise the actual card-to-database conversion, including changed rows
// only, prescribed waves, cascades, cleared inputs and a zero-light miss.
{
  const wave = { ...lift, name: 'Snatch', maxKey: 'snatch', setPlan: [
    { reps: 3, targetWeightLbs: 100 }, { reps: 2, targetWeightLbs: 110 }, { reps: 1, targetWeightLbs: 120 },
  ] }
  const sets = setEntries(wave, [])
  assert.deepEqual(sets.map(s => s.weight), ['100', '110', '120'])
  assert.equal(editSets(sets, 0, 'weight', '101', true).length, 1)
  assert.deepEqual(editSets(setEntries(lift, [row(2, 95)]), 0, 'weight', '101').map(s => s.setIndex), [0, 2])
  const sent = []
  const writer = sessionWriter(base, async r => { sent.push(r); return ok })
  writer.save(setRows(wave, [{ ...sets[1], done: true, lights: 0, weight: '' }]))
  writer.save(setRows({ ...lift, effort: 'rir' }, [{ ...sets[0], done: true, rpe: 8 }]))
  await writer.drain()
  assert.equal(sent.length, 2)
  assert.equal(sent[0].lights, 0)
  assert.equal(sent[0].weight_lbs, null)
  assert.equal(sent[1].rir_actual, 2)
  assert.equal(setEntries(wave, writer.overlay([]))[1].weight, '')
  await assert.rejects(writer.finish(async () => { throw Error('completion failed') }), /completion failed/)
  assert.equal(setEntries(wave, writer.overlay([]))[1].lights, 0)
}

console.log('set-logging: remounts, ordering, retries, shrink, identity and completion passed')
