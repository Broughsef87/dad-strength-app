// ── Andrew's banned exercises ────────────────────────────────────────────────
// Andrew 2026-11-29: "I hate floor press... there are about 20 things I think
// produce better results." A banned movement never appears in any program,
// any week, any day, and is never offered from the exercise library.
// A new ban is one line in src/lib/programs/banned.ts.
import { PROGRAMS } from '../../src/lib/programs/index.ts'
import { searchLibrary } from '../../src/lib/programs/exerciseLibrary.ts'
import { BANNED_EXERCISES } from '../../src/lib/programs/banned.ts'

// The list itself is src/lib/programs/banned.ts (one source of truth). The
// floor of bans below is pinned here, so dropping one from the list fails.
const PINNED = ['floor press', 'Y-raise', 'band pull-apart', 'paused overhead press', 'band exercises']
const BANNED = BANNED_EXERCISES

const MAXES = {
  snatch: 185, clean_jerk: 225, back_squat: 315, front_squat: 265, bench: 225, deadlift: 405,
  ohp: 135, overhead_press: 135, push_press: 165, row_2k: 8, run_5k: 25, run_mile: 8,
}

const fails = []
let seen = 0
const test = (where, name) => {
  seen++
  for (const b of BANNED) if (b.re.test(name)) fails.push(`${where}: "${name}" is banned (${b.name}, ${b.since})`)
}

for (const [slug, p] of Object.entries(PROGRAMS)) {
  for (let wk = 1; wk <= 13; wk++) {
    for (let d = 1; d <= 7; d++) {
      let day
      try { day = p.buildDay(wk, d, MAXES) } catch { continue }
      for (const it of day?.items ?? []) if (it?.name) test(`${slug} W${wk} D${d}`, it.name)
    }
  }
}
for (const ex of searchLibrary('', null, 1e6).items) test('exercise library (offered)', ex.name)
for (const n of PINNED) if (!BANNED.some((b) => b.name === n)) fails.push(`"${n}" was dropped from the banned list`)
// The offered library really filters: a banned name typed in finds nothing.
for (const q of ['floor press', 'y raise', 'pull apart', 'band']) {
  const hits = searchLibrary(q, null, 1e6).items.filter((e) => BANNED.some((b) => b.re.test(e.name)))
  if (hits.length) fails.push(`searching "${q}" still offers ${hits.map((e) => e.name).join(', ')}`)
}

if (seen < 1000) fails.push(`only ${seen} names checked: the sweep is not reaching the programs`)
if (fails.length) {
  console.error(`banned exercises: ${fails.length} failed`)
  for (const f of fails.slice(0, 20)) console.error('  ' + f)
  process.exit(1)
}
console.log(`banned exercises: ${seen} names checked across ${Object.keys(PROGRAMS).length} programs and the library, none banned`)
