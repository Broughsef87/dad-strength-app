// Accessories are rated in reps in reserve (FOR-408). Andrew 2026-12-12: "I
// think psychologically RIR works better for bodybuilding/accessory work."
//
// Runs the programs: every Power Dad accessory is an RIR item whose target is
// 10 − its RPE, so the 7→10 climb reads 3→0; no main lift or Olympic lift is;
// and the conversion the logger stores through round-trips, so the engine
// still reads the RPE it always did. Its own file, so reverting the feature
// does not take the check with it.
import { PROGRAMS } from '../../src/lib/programs/index.ts'
import { usesRir, targetRirOf, rirToRpe, rpeToRir, RIR_MAX, addedEffort } from '../../src/lib/programs/effort.ts'

let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }

for (let r = 0; r <= RIR_MAX; r++) ok(`RIR ${r} round-trips through RPE`, rpeToRir(rirToRpe(r)) === r)
ok('RPE 7 reads 3 RIR', rpeToRir(7) === 3)
ok('RPE 10 reads 0 RIR', rpeToRir(10) === 0)

const MAXES = { snatch: 220, clean_jerk: 275, back_squat: 405, front_squat: 345, bench: 300, ohp: 180, barbell_row: 225, deadlift: 435, power_clean: 220 }
const pd = PROGRAMS['hybrid-power']
let accessories = 0, mains = 0
for (let w = 1; w <= 12; w++) for (let d = 1; d <= 7; d++) {
  let day
  try { day = pd.buildDay(w, d, MAXES, {}) } catch { continue }
  for (const i of day?.items ?? []) {
    if (i.kind !== 'lift') continue
    const tag = `Power Dad W${w} D${d} ${i.name}`
    if (i.percent != null || i.maxKey) {
      mains++
      ok(`${tag}: a main lift stays on RPE or lights`, !usesRir(i))
    } else if (i.rpe != null) {
      accessories++
      ok(`${tag}: an accessory is rated in RIR`, usesRir(i))
      ok(`${tag}: its target is 10 − RPE ${i.rpe}`, targetRirOf(i) === 10 - i.rpe)
    }
  }
}
ok('Power Dad has accessories to check', accessories > 50)
ok('Power Dad has main lifts to check', mains > 30)
// The block climb, read on one slot: weeks 1-4 of the build block.
const climb = [1, 2, 3, 4].map((w) => targetRirOf(pd.buildDay(w, 1, MAXES, {}).items.find((i) => i.slot === 'acc_ham')))
ok(`Monday leg curl climbs 3, 2, 1, 0 RIR through the build block — got ${climb.join(', ')}`, climb.join() === '3,2,1,0')

// Hybrid Dad: a hold and a carry have no reps to keep, so they stay on RPE.
const hd = PROGRAMS['hybrid-dad']
if (hd) {
  for (let w = 1; w <= 12; w++) for (let d = 1; d <= 7; d++) {
    let day
    try { day = hd.buildDay(w, d, MAXES, {}) } catch { continue }
    for (const i of day?.items ?? []) {
      if (i.kind !== 'lift') continue
      if (/plank|carry/i.test(i.name)) ok(`Hybrid Dad W${w} D${d} ${i.name}: stays on RPE`, !usesRir(i))
    }
  }
}

// An exercise added by hand: timed holds, carries and main barbell lifts stay on RPE.
for (const n of ['Plank', 'Farmer Carry', 'Back Squat', 'Romanian Deadlift', 'Bench Press', 'Dead Hang'])
  ok(`added ${n}: stays on RPE`, addedEffort(n) === undefined)
for (const n of ['Hammer Curl', 'Cable Lateral Raise', 'Leg Extension', 'Seated Cable Row'])
  ok(`added ${n}: reads in RIR`, addedEffort(n) === 'rir')

if (fails) { console.error(`accessory-rir: ${fails} of ${checks} checks FAILED`); process.exit(1) }
console.log(`accessory-rir: ${checks} checks passed — accessories read in RIR, main lifts keep RPE, and RIR = 10 − RPE both ways`)
