// Does an adjustment survive a week where the athlete did exactly as told?
// Week 6 back squat showed +3%, he lifted every set as shown at RPE 6-8, and
// week 7 dropped back to the bare table: lighter than the week he had beaten.
// The weight-follow and RPE read are CHANGES to what was shown, so the shown
// adjustment has to carry.
import { hybridPower } from '../../src/lib/programs/hybridPower.ts'
import { computeAdjustments, MAX_ADJ } from '../../src/lib/programs/autoreg.ts'
// RUN_EPOCH: these fixtures are built by hand and are not exercising run
// scoping, so they ask for every row.
import { RUN_EPOCH } from '../../src/lib/programs/run.ts'

const MAXES = { snatch: 205, clean_jerk: 265, back_squat: 415, front_squat: 330, bench: 255, deadlift: 405, ohp: 175 }
const db = (logs, storedAdj = {}, plan) => ({
  from: () => {
    const o = {
      select: () => o, eq: () => o, gte: () => o, order: () => o,
      limit: () => Promise.resolve({ data: [{ id: 'w', workout_data: { adjustments: storedAdj, ...(plan ? { plan } : {}) } }] }),
      not: () => Promise.resolve({ data: logs }),
    }
    return o
  },
})

let fails = 0
const check = (label, ok, got) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}  → ${JSON.stringify(got)}`)
  if (!ok) fails++
}
// Bench, not the squat: the squat sits under a 76% ceiling (FOR-358) that
// would eat a +3 and test the ceiling instead of the carry.
const SLOT = 'bench_heavy'
const cardOf = (wk, adj) => hybridPower.buildDay(wk, 1, MAXES, adj).items.find(i => i.slot === SLOT)
const loads = (wk, adj) => {
  const c = cardOf(wk, adj)
  return c.setPlan?.length ? c.setPlan.map(s => s.targetWeightLbs) : Array.from({ length: c.sets }, () => c.targetWeightLbs)
}
// Weeks 9 to 10: Peak, the base lift both weeks, so the step is the table's.
const [A, B] = [9, 10]

// 1. Followed the card exactly, RPE inside ±1 of target → keeps the +3.
{
  const shown = loads(A, { [SLOT]: 3 })
  // Around the card's own target: bench reads its target off the chart (FOR-344).
  const t = cardOf(A, { [SLOT]: 3 }).targetRpe
  const rpes = [t - 1, t, t, t + 1]
  const logs = shown.map((lbs, i) => ({ slot: SLOT, set_number: i + 1, weight_lbs: lbs, rpe: rpes[i] }))
  const adj = await computeAdjustments(db(logs, { [SLOT]: 3 }), 'u', hybridPower, B, 1, RUN_EPOCH, MAXES)
  check('obeyed +3 card at target RPE → still +3', adj[SLOT] === 3, adj)
  const w7 = loads(B, adj), w6 = shown
  check('next week\'s top set is above this week\'s', w7.at(-1) > w6.at(-1), { was: w6.at(-1), now: w7.at(-1) })
}

// 2. Skipped the slot last week → the adjustment waits, it is not erased.
{
  const adj = await computeAdjustments(db([{ slot: 'back_squat_heavy', set_number: 1, weight_lbs: 300, rpe: 8 }], { [SLOT]: 3 }),
    'u', hybridPower, B, 1, RUN_EPOCH, MAXES)
  check('no bench logs → +3 carried', adj[SLOT] === 3, adj)
}

// 3. Carry plus a light RPE never banks past the clamp.
{
  const shown = loads(A, { [SLOT]: MAX_ADJ })
  const logs = shown.map((lbs, i) => ({ slot: SLOT, set_number: i + 1, weight_lbs: lbs, rpe: 5 }))
  const adj = await computeAdjustments(db(logs, { [SLOT]: MAX_ADJ }), 'u', hybridPower, B, 1, RUN_EPOCH, MAXES)
  check(`stored value clamps at ${MAX_ADJ}`, adj[SLOT] === MAX_ADJ, adj)
}

// 4. Heavy RPE on an obeyed +3 card still pulls it down.
{
  const shown = loads(A, { [SLOT]: 3 })
  const logs = shown.map((lbs, i) => ({ slot: SLOT, set_number: i + 1, weight_lbs: lbs, rpe: 10 }))
  const adj = await computeAdjustments(db(logs, { [SLOT]: 3 }), 'u', hybridPower, B, 1, RUN_EPOCH, MAXES)
  check('obeyed +3 at RPE 10 → comes down', (adj[SLOT] ?? 0) < 3, adj)
}

// 5. Nothing logged at all last session → still carries (Codex r1 P2-3).
{
  const adj = await computeAdjustments(db([], { [SLOT]: 3 }), 'u', hybridPower, B, 1, RUN_EPOCH, MAXES)
  check('empty session → +3 carried', adj[SLOT] === 3, adj)
}

// 6. A legacy stored value past the clamp carries as what was SHOWN (+8),
//    so a hard session pulls it down at once (Codex r1 P2-2).
{
  const shown = loads(A, { [SLOT]: 12 })
  // The card's target is chart-read (FOR-344); each point over it cuts 2.
  // The cut comes off the SHOWN +8, never the stored +12.
  const t = cardOf(A, { [SLOT]: 12 }).targetRpe
  const logs = shown.map((lbs, i) => ({ slot: SLOT, set_number: i + 1, weight_lbs: lbs, rpe: 10 }))
  const adj = await computeAdjustments(db(logs, { [SLOT]: 12 }), 'u', hybridPower, B, 1, RUN_EPOCH, MAXES)
  const want = 8 - 2 * (10 - t)
  check(`stored +12, shown +8, RPE 10 against ${t} → +${want}`, t < 10 && adj[SLOT] === want, { ...adj, target: t })
  const skip = await computeAdjustments(db([], { [SLOT]: 12 }), 'u', hybridPower, B, 1, RUN_EPOCH, MAXES)
  check('stored +12, skipped → carries the shown +8', skip[SLOT] === MAX_ADJ, skip)
}

// 7. Part of a stored adjustment hidden by a floor is not carried
//    (Codex r1 P2-1): the carry is what the card moved, not what was stored.
{
  let found = null
  for (let day = 1; day <= 7 && !found; day++) {
    const items = hybridPower.buildDay(6, day, MAXES).items
    for (const it of items) {
      if (it.kind !== 'lift' || it.percent == null || it.setPlan?.length) continue
      const low = hybridPower.buildDay(6, day, MAXES, { [it.slot]: -MAX_ADJ }).items.find(i => i.slot === it.slot)
      const moved = low.percent - it.percent
      if (moved > -MAX_ADJ) { found = { day, slot: it.slot, moved, lbs: low.targetWeightLbs }; break }
    }
  }
  check('a floored slot exists to test against', !!found, found)
  if (found) {
    const logs = [{ slot: found.slot, set_number: 1, weight_lbs: found.lbs, rpe: null }]
    const adj = await computeAdjustments(db(logs, { [found.slot]: -MAX_ADJ }), 'u', hybridPower, 7, found.day, RUN_EPOCH, MAXES)
    check(`stored -${MAX_ADJ}, card moved ${found.moved} → carries ${found.moved}`, (adj[found.slot] ?? 0) === found.moved, adj)
  }
}

// 8. A wave the floor caught on some sets only carries the move the
//    untouched sets showed, so the rebuilt wave matches (Codex r2 P2-1).
{
  let found = null
  for (let wk = 2; wk <= 10 && !found; wk++) for (let day = 1; day <= 7 && !found; day++) {
    for (const it of hybridPower.buildDay(wk, day, MAXES).items) {
      if (it.kind !== 'lift' || !(it.setPlan?.length > 1)) continue
      const low = hybridPower.buildDay(wk, day, MAXES, { [it.slot]: -MAX_ADJ }).items.find(i => i.slot === it.slot)
      const moves = low.setPlan.map((x, i) => x.percent - it.setPlan[i].percent)
      if (new Set(moves).size > 1) { found = { wk, day, slot: it.slot, moves, shown: low.setPlan.map(x => x.percent) }; break }
    }
  }
  check('a partly floored wave exists to test against', !!found, found && { wk: found.wk, slot: found.slot, moves: found.moves })
  if (found) {
    const adj = await computeAdjustments(db([], { [found.slot]: -MAX_ADJ }), 'u', hybridPower, found.wk + 1, found.day, RUN_EPOCH, MAXES)
    const furthest = found.moves.reduce((a, m) => (Math.abs(m) > Math.abs(a) ? m : a), 0)
    check(`carries the furthest move (${furthest}), not the mean`, adj[found.slot] === furthest, adj)
  }
}

// 9. Plate rounding is not a signal (Codex r2 P2-2): a light OHP whose
//    shown loads round under the percent, obeyed at target RPE, carries 0
//    for four straight weeks.
{
  const LIGHT = { ...MAXES, ohp: 100 }
  let worst = 0
  for (let day = 1; day <= 7; day++) {
    let adj = {}
    for (let wk = 1; wk <= 5; wk++) {
      const items = hybridPower.buildDay(wk, day, LIGHT, adj).items.filter(i => i.kind === 'lift' && i.maxKey === 'ohp' && i.targetWeightLbs)
      if (!items.length) break
      const logs = items.flatMap(it => (it.setPlan?.length ? it.setPlan : [{ targetWeightLbs: it.targetWeightLbs }])
        .map((x, i) => ({ slot: it.slot, set_number: i + 1, weight_lbs: x.targetWeightLbs, rpe: it.targetRpe ?? null })))
      adj = await computeAdjustments(db(logs, adj), 'u', hybridPower, wk + 1, day, RUN_EPOCH, LIGHT)
      for (const it of items) worst = Math.min(worst, adj[it.slot] ?? 0)
    }
  }
  check('100 lb OHP obeyed for weeks → no drift', worst === 0, { worst })
}

// 10. A WEEKLY VARIATION IS THE SAME LIFT (FOR-358). Since 2026-11-29 only
//     Monday's snatch complexes (and Friday's cleans) still change week to
//     week. Feedback has to follow the family across that change, or every
//     week resets to the bare table.
{
  const SN = 'sn_top'
  const snCard = (wk, adj) => hybridPower.buildDay(wk, 1, MAXES, adj).items.find(i => i.slot === SN)
  const w5 = snCard(5, { [SN]: 3 }), w6 = snCard(6, {})
  check('week 5 and week 6 snatch complexes are different movements', w5.name !== w6.name, { w5: w5.name, w6: w6.name })
  const snLogs = Array.from({ length: w5.sets }, (_, i) => ({ slot: SN, set_number: i + 1, weight_lbs: w5.targetWeightLbs, rpe: w5.targetRpe }))
  const adj = await computeAdjustments(db(snLogs, { [SN]: 3 }), 'u', hybridPower, 6, 1, RUN_EPOCH, MAXES)
  check('obeyed +3 on the week 5 complex carries into the week 6 complex', adj[SN] === 3, adj)
  // A block-long variation carries the same way: week 5 and 6 bench are
  // both the Spoto press.
  const b5 = cardOf(5, { [SLOT]: 3 })
  const logs = loads(5, { [SLOT]: 3 }).map((lbs, i) => ({ slot: SLOT, set_number: i + 1, weight_lbs: lbs, rpe: b5.targetRpe }))
  const badj = await computeAdjustments(db(logs, { [SLOT]: 3 }), 'u', hybridPower, 6, 1, RUN_EPOCH, MAXES)
  check('the bench holds one movement through the block', b5.name === cardOf(6, {}).name, { w5: b5.name, w6: cardOf(6, {}).name })
  check('obeyed +3 bench carries through the block', badj[SLOT] === 3, badj)
  // A family match never bridges a swap (Codex r1, PR #95). Swapped to another
  // exercise in week 5, or in week 6: either way the feedback is about
  // another exercise.
  const plan5 = hybridPower.buildDay(5, 1, MAXES, { [SN]: 3 }).items
  const swapped5 = { items: plan5.map(i => (i.slot === SN ? { ...i, name: 'Muscle Snatch', subbedFrom: i.name } : i)) }
  const sw5 = await computeAdjustments(db(snLogs, { [SN]: 3 }, swapped5), 'u', hybridPower, 6, 1, RUN_EPOCH, MAXES,
    { [`${SN}::${w5.name}`]: 'Muscle Snatch' })
  check('a swap on the week 5 complex does not carry into week 6', sw5[SN] === undefined, sw5)
  const sw6 = await computeAdjustments(db(snLogs, { [SN]: 3 }), 'u', hybridPower, 6, 1, RUN_EPOCH, MAXES,
    { [`${SN}::${w6.name}`]: 'Muscle Snatch' })
  check('a swap on the week 6 complex takes no carry from week 5', sw6[SN] === undefined, sw6)
  // A new block is a new table: the carry resets at the meso boundary.
  const w4 = cardOf(4, { [SLOT]: 3 })
  const l4 = loads(4, { [SLOT]: 3 }).map((lbs, i) => ({ slot: SLOT, set_number: i + 1, weight_lbs: lbs, rpe: w4.targetRpe }))
  const reset = await computeAdjustments(db(l4, { [SLOT]: 3 }), 'u', hybridPower, 5, 1, RUN_EPOCH, MAXES)
  check('the carry resets at the block boundary (week 4 to 5)', reset[SLOT] === undefined, reset)
}

if (fails) { console.error(`\n${fails} failing`); process.exit(1) }
