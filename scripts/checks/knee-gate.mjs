// The knee gate on Power Dad's Thursday sprint ladder (FOR-359). A standing
// check in its own file, so a revert of the feature cannot take this with it.
// It drives the real buildDay, not just the helper: the ladder a Thursday
// prescribes is the thing that has to move.
import { gatedSprintState, parseKneeScores, SPRINT_LEVELS } from '../../src/lib/programs/kneeGate.ts'
import { hybridPower } from '../../src/lib/programs/hybridPower.ts'

let fails = 0, checks = 0
const ok = (label, cond, got) => {
  checks++
  if (!cond) { fails++; console.log(`FAIL  ${label}  → got ${JSON.stringify(got)}`) }
  else console.log(`PASS  ${label}`)
}
const thursdayLevel = (week, knee, from = 1) => {
  const plan = hybridPower.buildDay(week, 4, {}, undefined, { jumpRampFromWeek: from, kneeScores: knee })
  const t = plan.items.map((i) => i.title ?? i.name ?? '').join(' | ')
  const m = t.match(/Level (\d)/)
  return m ? Number(m[1]) : null
}
// Non-deload, non-test weeks of the 13-week macro: 12 and 13 are deload/test.
const trainWeek = (w) => ((w - 1) % 13) + 1 < 12

// 1. No scores: the gate is the plain exposure ladder, every week.
{
  let same = true, got = null
  for (let w = 1; w <= 40; w++) {
    const exposure = w
    let want = 1
    for (const s of SPRINT_LEVELS) if (exposure >= s.from) want = s.level
    const g = gatedSprintState(w, 1, {}).level
    if (g !== want) { same = false; got = { w, g, want } }
  }
  ok('no knee scores → the ladder climbs on exposure alone (1, 9, 18, 27)', same, got)
  ok('and Thursday of week 9 prescribes level 2', thursdayLevel(9, {}) === 2, thursdayLevel(9, {}))
}

// 2. Two scores above 3 on level 1 hold it at level 1 past week 9.
{
  const knee = { 3: { thu: 4 }, 5: { fri: 5 } }
  ok('two scores above 3 on a level → held there at week 9', thursdayLevel(9, knee) === 1, thursdayLevel(9, knee))
  ok('the state says held', gatedSprintState(9, 1, knee).held === true, gatedSprintState(9, 1, knee))
  ok('week label says why', /held here/.test(hybridPower.rampLabel(9, 1, knee)), hybridPower.rampLabel(9, 1, knee))
}

// 3. One score above 3 is not a hold.
{
  const knee = { 4: { thu: 4, fri: 3 } }
  ok('one score above 3 → no hold, level 2 at week 9', thursdayLevel(9, knee) === 2, thursdayLevel(9, knee))
}

// 4. A hold lifts after two clean weeks in a row with a score logged.
{
  const knee = { 3: { thu: 4 }, 5: { fri: 4 }, 9: { thu: 2 }, 10: { thu: 1, fri: 2 } }
  ok('held at week 10 after one clean week', gatedSprintState(10, 1, knee).level === 1, gatedSprintState(10, 1, knee))
  ok('two clean weeks → hold lifts, level 2 at week 11', gatedSprintState(11, 1, knee).level === 2, gatedSprintState(11, 1, knee))
  const unlogged = { 3: { thu: 4 }, 5: { fri: 4 } }
  ok('weeks with no score do not count as clean', gatedSprintState(15, 1, unlogged).level === 1, gatedSprintState(15, 1, unlogged))
  // Codex PR #121 r1: clean weeks 9 and 11 with week 10 unlogged are not "in a row".
  const gap = { 3: { thu: 4 }, 5: { thu: 4 }, 9: { thu: 1 }, 11: { thu: 1 } }
  ok('clean weeks with an unlogged week between them do not lift a hold', gatedSprintState(14, 1, gap).level === 1, gatedSprintState(14, 1, gap))
  ok('and Thursday of week 14 still prescribes level 1', thursdayLevel(14, gap) === 1, thursdayLevel(14, gap))
}

// 5. A score above 5 drops one level, from the next week, never below 1.
{
  const knee = { 10: { fri: 6 } }
  ok('on level 2, a 6 in week 10 → week 10 itself unchanged (no re-prescribing)', gatedSprintState(10, 1, knee).level === 2, gatedSprintState(10, 1, knee))
  ok('→ level 1 from week 11', thursdayLevel(11, knee) === 1, thursdayLevel(11, knee))
  ok('week label says it dropped', /dropped a level/.test(hybridPower.rampLabel(11, 1, knee)), hybridPower.rampLabel(11, 1, knee))
  ok('level 1 has nowhere to drop', gatedSprintState(4, 1, { 2: { thu: 9 } }).level === 1, gatedSprintState(4, 1, { 2: { thu: 9 } }))
  // After a drop the level runs its full length again before climbing.
  ok('dropped back to 1 at week 11 → level 2 again only at week 19', gatedSprintState(18, 1, knee).level === 1 && gatedSprintState(19, 1, knee).level === 2, [gatedSprintState(18, 1, knee), gatedSprintState(19, 1, knee)])
}

// 6. A ramp restart ignores scores from before it.
{
  const knee = { 2: { thu: 9 }, 3: { thu: 4 }, 4: { thu: 4 } }
  ok('restart at week 5 → old scores ignored, level 2 at week 13', gatedSprintState(13, 5, knee).level === 2, gatedSprintState(13, 5, knee))
}

// 7. Stored preferences are read defensively.
{
  const p = parseKneeScores({ '3': { thu: 4, fri: 'x' }, '0': { thu: 2 }, 'a': { thu: 1 }, '7': { thu: 11 }, '8': null })
  ok('parse keeps valid 0-10 scores on positive weeks only', JSON.stringify(p) === JSON.stringify({ 3: { thu: 4 } }), p)
  ok('parse of junk is empty', Object.keys(parseKneeScores([1, 2])).length === 0 && Object.keys(parseKneeScores(null)).length === 0, null)
}

// 8. Deload and test weeks still run the easy spin, gate or no gate.
{
  const plan = hybridPower.buildDay(12, 4, {}, undefined, { kneeScores: { 3: { thu: 4 }, 5: { thu: 4 } } })
  ok('week 12 Thursday is still the easy spin', plan.dayName === 'Easy Spin', plan.dayName)
  ok('(sanity) week 12 is a deload week', !trainWeek(12), 12)
}

console.log(`\nknee-gate: ${checks - fails}/${checks} checks passed — two knee scores above 3 hold the sprint ladder, one above 5 drops it, and none changes nothing`)
if (fails) process.exit(1)
