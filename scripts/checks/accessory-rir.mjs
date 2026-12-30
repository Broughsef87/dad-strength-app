// Accessories are rated in reps in reserve (FOR-408). Andrew 2026-12-12: "I
// think psychologically RIR works better for bodybuilding/accessory work."
//
// Runs the programs: every Power Dad accessory is an RIR item whose target is
// 10 − its RPE, so the 7→10 climb reads 3→0; no main lift or Olympic lift is;
// and the conversion the logger stores through round-trips, so the engine
// still reads the RPE it always did. Its own file, so reverting the feature
// does not take the check with it.
import { restAfterSet } from '../../src/lib/programs/rest.ts'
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
const climb = [1, 2, 3, 4].map((w) => targetRirOf(pd.buildDay(w, 5, MAXES, {}).items.find((i) => i.slot === 'acc_ham')))
ok(`Friday leg curl climbs 3, 2, 1, 0 RIR through the build block — got ${climb.join(', ')}`, climb.join() === '3,2,1,0')

// The hour-long day (FOR-559): paired accessories rest 60s once both have done
// the round, in either order; a main lift, or a card whose partner is hidden, rests 120.
const fri = pd.buildDay(5, 5, MAXES, {}).items
const [dip, ham] = ['acc_dip', 'acc_ham'].map((s) => fri.find((i) => i.slot === s))
const main = fri.find((i) => i.slot === 'front_squat')
ok('mid-round: no rest before the partner', restAfterSet(fri, dip, 1, () => false) === 0)
ok('round done: 60 seconds', restAfterSet(fri, ham, 1, (p, n) => p.slot === 'acc_dip' && n === 1) === 60)
ok('round done the other way round: 60 seconds', restAfterSet(fri, dip, 1, (p, n) => p.slot === 'acc_ham' && n === 1) === 60)
ok('a set the partner does not have rests 60', restAfterSet(fri, dip, ham.sets + 1, () => false) === 60)
ok('a main lift rests 120', restAfterSet(fri, main, 1, () => false) === 120)
ok('a hidden partner leaves 120', restAfterSet(fri.filter((i) => i !== ham), dip, 1, () => false) === 120)
const shortSat = pd.buildDay(5, 6, MAXES, {}, { timeConstrained: true }).items.find((i) => i.slot === 'sat_cable_row')
ok('short Saturday: the cable row stands alone and keeps its form cue', shortSat && !shortSat.superset && shortSat.restSeconds == null && /stretch/.test(shortSat.note ?? ''))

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
