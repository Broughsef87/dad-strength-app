// Power Dad's rules — the knees-first rebuild (FOR-358, Andrew 2026-11-23).
// Run: npx tsx scripts/checks/sweep.mjs
//
// The old sweep pinned the six-day program (three squat days, Monday broad
// jumps, Wednesday depth jumps, M2 waves). That program is gone at Andrew's
// ask; these are the rules of the one that replaced it. Every rule here is
// executed against buildDay, not read out of the source.
import { hybridPower, sprintLevel } from '../../src/lib/programs/hybridPower.ts'
// The registry wraps the raw config (modes, and the FOR-244 prep). Where an
// assertion is about the day the APP renders, it reads this.
import { PROGRAMS } from '../../src/lib/programs/index.ts'
import { blockCount, scheduledDayNumbers } from '../../src/lib/programs/schedule.ts'
import { MAX_ADJ } from '../../src/lib/programs/autoreg.ts'
import { targetRpeFor } from '../../src/lib/programs/rpeChart.ts'

const MAXES = { snatch: 220, clean_jerk: 275, back_squat: 435, front_squat: 355, bench: 255, deadlift: 435, ohp: 185, barbell_row: 255 }
const app = PROGRAMS['hybrid-power']
const GYM = [1, 3, 5, 6]

let checks = 0
const fails = []
const assert = (cond, msg) => { checks++; if (!cond) fails.push(msg) }
const lifts = (plan) => plan.items.filter((i) => i.kind === 'lift')
const pctsOf = (it) => (it.setPlan?.length ? it.setPlan.map((s) => s.percent) : it.percent != null ? [it.percent] : [])

// ── 1. The week is five days: Mon, Wed, Thu, Fri, Sat ─────────────────────
assert(hybridPower.daysPerWeek === 5, `daysPerWeek is 5 — got ${hybridPower.daysPerWeek}`)
assert(JSON.stringify(hybridPower.gymDayNumbers) === JSON.stringify(GYM), `gym days are Mon/Wed/Fri/Sat — got ${hybridPower.gymDayNumbers}`)
for (let wk = 1; wk <= 26; wk++) {
  const days = scheduledDayNumbers(hybridPower, wk)
  assert(JSON.stringify(days) === '[1,3,4,5,6]', `W${wk} schedules Mon/Wed/Thu/Fri/Sat — got ${days}`)
}

// ── 2. Every day builds, deterministically, with real numbers ────────────
for (let wk = 1; wk <= 26; wk++) {
  for (let d = 1; d <= 7; d++) {
    const a = app.buildDay(wk, d, MAXES, {}, {})
    const b = app.buildDay(wk, d, MAXES, {}, {})
    assert(JSON.stringify(a) === JSON.stringify(b), `W${wk} D${d} is deterministic`)
    for (const it of lifts(a)) {
      if (it.percent != null) {
        assert(Number.isFinite(it.percent) && it.percent > 0, `W${wk} D${d} ${it.name}: percent ${it.percent}`)
        assert(Number.isFinite(it.targetWeightLbs) && it.targetWeightLbs > 0, `W${wk} D${d} ${it.name}: weight ${it.targetWeightLbs}`)
      }
      if (it.setPlan) assert(it.setPlan.length === it.sets, `W${wk} D${d} ${it.name}: ${it.sets} sets but ${it.setPlan.length} in the plan`)
    }
    if (a.dayType === 'gym') assert(blockCount(a) <= 6, `W${wk} D${d}: ${blockCount(a)} blocks, budget 6`)
  }
}

// ── 3. No jumping on the gym days; the jumps live on Thursday ───────────
// Andrew: "the heavy squatting and the plyo frequency has really torn my
// knees up." Gym days carry no plyo card and so no prep sequence either.
for (let wk = 1; wk <= 26; wk++) {
  for (const d of GYM) {
    const plan = app.buildDay(wk, d, MAXES, {}, {})
    assert(!plan.items.some((i) => i.kind === 'plyo'), `W${wk} D${d}: a jump on a gym day`)
    assert(!plan.items.some((i) => i.kind === 'prep'), `W${wk} D${d}: the jump prep on a gym day`)
  }
}

// ── 4. Movements that are out ─────────────────────────────────────────────
// No jerks, no split squats or lunges, no speed squats. Power snatches and
// clean pulls came back on 2026-11-29 (Andrew).
const OUT = /jerk|split squat|bulgarian|lunge|speed box|depth jump|trap.?bar jump/i
for (let wk = 1; wk <= 13; wk++) {
  for (const d of GYM) {
    for (const it of lifts(app.buildDay(wk, d, MAXES, {}, {}))) {
      assert(!OUT.test(it.name), `W${wk} D${d}: "${it.name}" is out of the program`)
    }
  }
}

// ── 5. One back squat day and one front squat day, both moderate ───────
// The ceilings hold AFTER autoreg: eight points of easy feedback cannot walk
// a squat back into the range that hurt him. Back squat 81% (Andrew
// 2026-11-29, +5 points), front squat 76%.
for (let wk = 1; wk <= 11; wk++) {
  const squats = GYM.flatMap((d) => lifts(app.buildDay(wk, d, MAXES, {}, {})).filter((i) => i.maxKey === 'back_squat' || i.maxKey === 'front_squat').map((i) => ({ d, ...i })))
  assert(squats.length === 2 && squats.some((s) => s.maxKey === 'back_squat' && s.d === 1) && squats.some((s) => s.maxKey === 'front_squat' && s.d === 5),
    `W${wk}: one back squat on Monday and one front squat on Friday — got ${squats.map((s) => `D${s.d} ${s.name}`).join(', ')}`)
  for (const [d, slot, ceil] of [[1, 'back_squat_heavy', 81], [5, 'front_squat', 76]]) {
    const hot = app.buildDay(wk, d, MAXES, { [slot]: MAX_ADJ }, {}).items.find((i) => i.slot === slot)
    assert(Math.max(...pctsOf(hot)) <= ceil, `W${wk} ${hot.name} at +${MAX_ADJ}: ${Math.max(...pctsOf(hot))}% is over the ${ceil}% ceiling`)
    if (wk >= 9) assert(Math.max(...pctsOf(hot)) === ceil, `W${wk} ${hot.name} at +${MAX_ADJ}: the ceiling is what stops it (${Math.max(...pctsOf(hot))}%)`)
    const shown = app.buildDay(wk, d, MAXES, {}, {}).items.find((i) => i.slot === slot)
    assert(Math.min(...pctsOf(shown)) >= 50, `W${wk} ${shown.name}: ${Math.min(...pctsOf(shown))}% is too light to train anything`)
  }
}

// ── 6. The classic lifts: snatch off the snatch, cleans off the clean ──
// Andrew: "those clean and snatch weights look so low that they won't truly
// provide stimulus." The floors hold even at the full −8.
for (let wk = 1; wk <= 11; wk++) {
  const sn = app.buildDay(wk, 1, MAXES, { sn_top: -MAX_ADJ }, {}).items.find((i) => i.slot === 'sn_top')
  const cl = app.buildDay(wk, 5, MAXES, { cl_top: -MAX_ADJ }, {}).items.find((i) => i.slot === 'cl_top')
  assert(sn?.maxKey === 'snatch' && /snatch/i.test(sn.name), `W${wk} Monday opens with a snatch off the snatch max — got ${sn?.name} (${sn?.maxKey})`)
  assert(cl?.maxKey === 'clean_jerk' && /clean/i.test(cl.name) && /power/i.test(cl.name), `W${wk} Friday opens with a power clean off the clean max — got ${cl?.name} (${cl?.maxKey})`)
  if (wk === 12) continue
  for (const it of [sn, cl]) {
    const n = it.name.trim().toLowerCase()
    const full = n === 'snatch' || n === 'clean'
    const want = n.includes(' + ') ? 65 : it.reps <= 2 ? (full ? 80 : 75) : 65
    assert(Math.min(...pctsOf(it)) >= want, `W${wk} ${it.name} ${it.sets}×${it.reps} at −${MAX_ADJ}: ${Math.min(...pctsOf(it))}% under its ${want}% floor`)
  }
}

// ── 6b. Andrew's set ceiling and single floor (2026-08-27, FOR-335) ────
// Never more than 4 sets of anything; no single on a full classic lift
// below 85%, even at the full −8. Deload and test-week ramps are not working
// sets (set-ceiling.mjs makes the same exemption).
for (let wk = 1; wk <= 11; wk++) {
  for (const d of GYM) {
    for (const it of lifts(app.buildDay(wk, d, MAXES, {}, {}))) assert(it.sets <= 4, `W${wk} D${d} ${it.name}: ${it.sets} sets, ceiling 4`)
    for (const it of lifts(app.buildDay(wk, d, MAXES, { sn_top: -MAX_ADJ, cl_top: -MAX_ADJ }, {}))) {
      const n = it.name.trim().toLowerCase()
      if ((n === 'snatch' || n === 'clean') && it.maxKey) {
        const singles = (it.setPlan ?? [{ reps: it.reps, percent: it.percent }]).filter((x) => x.reps === 1)
        for (const x of singles) assert(x.percent >= 85, `W${wk} D${d} ${it.name}: a single at ${x.percent}%, floor 85`)
      }
    }
  }
}

// ── 7. One variation per block (Andrew 2026-11-29) ────────────────────
// "Maintain the same variation per micro." Inside every block each slot runs
// one movement. The main lifts and Monday's accessories change between
// blocks. Andrew 2026-11-29: every accessory changes between blocks too.
const whole = new Map()
for (const meso of [1, 2, 3]) {
  const weeks = meso === 3 ? [9, 10, 11] : [1, 2, 3, 4].map((w) => (meso - 1) * 4 + w)
  for (const d of GYM) {
    const bySlot = new Map()
    for (const wk of weeks) {
      for (const it of lifts(app.buildDay(wk, d, MAXES, {}, {}))) {
        if (!bySlot.has(it.slot)) bySlot.set(it.slot, new Set())
        bySlot.get(it.slot).add(it.name)
        if (!whole.has(it.slot)) whole.set(it.slot, new Set())
        whole.get(it.slot).add(it.name)
      }
    }
    for (const [slot, names] of bySlot) assert(names.size === 1, `M${meso} D${d} ${slot}: one movement per block — got ${[...names].join(' / ')}`)
  }
}
for (const [slot, names] of whole) {
  assert(names.size >= 2, `${slot}: changes between blocks — only ${[...names].join(' / ')}`)
}
// Accessory RPE (Andrew 2026-11-29): 7, 8, 9, 10 across a block; the
// three-week peak runs 8, 9, 10; the deload sits at 7. Throws carry no RPE.
const WANT_RPE = { 1: 7, 2: 8, 3: 9, 4: 10, 5: 7, 6: 8, 7: 9, 8: 10, 9: 8, 10: 9, 11: 10, 12: 7 }
for (const [wk, want] of Object.entries(WANT_RPE)) {
  for (const d of GYM) {
    for (const it of lifts(app.buildDay(Number(wk), d, MAXES, {}, {}))) {
      if (it.percent != null || it.setPlan || it.slot === 'acc_medball') continue
      assert(it.rpe === want, `W${wk} D${d} ${it.slot} ${it.name}: accessory RPE ${want} — got ${it.rpe}`)
    }
  }
}
// Wednesday's barbell row is a percent main lift off the barbell_row max.
{
  const ROWS = { 1: 'Pause Barbell Row (1s at chest)', 5: 'Pendlay Row', 9: 'Barbell Row' }
  for (let wk = 1; wk <= 11; wk++) {
    const row = lifts(app.buildDay(wk, 3, MAXES, {}, {})).find((i) => i.slot === 'bb_row')
    assert(row && row.percent != null && row.targetWeightLbs > 0, `W${wk} bb_row: percent main lift with a weight — got ${JSON.stringify(row && { p: row.percent, w: row.targetWeightLbs })}`)
    const blockStart = wk <= 4 ? 1 : wk <= 8 ? 5 : 9
    assert(row?.name === ROWS[blockStart], `W${wk} bb_row: ${ROWS[blockStart]} — got ${row?.name}`)
  }
  const wts = [1, 2, 3, 4].map((wk) => lifts(app.buildDay(wk, 3, MAXES, {}, {})).find((i) => i.slot === 'bb_row').targetWeightLbs)
  assert(wts.every((w, i) => i === 0 || w > wts[i - 1]), `bb_row climbs week to week — got ${wts.join(', ')}`)
  const req = app.requiredMaxes?.some?.((m) => m.key === 'barbell_row')
  assert(req, 'barbell_row is a required max')
}
// The classic lifts as Andrew wrote them.
const OLY = { sn_top: [1, 'Hang Snatch', 3, 'Power Snatch', 2], cl_top: [5, 'Clean Pull + Hang Power Clean + Power Clean', 1, 'Clean Pull + 2 Power Cleans', 1] }
for (const [slot, [d, b1, r1, b2, r2]] of Object.entries(OLY)) {
  for (let wk = 1; wk <= 11; wk++) {
    const it = lifts(app.buildDay(wk, d, MAXES, {}, {})).find((i) => i.slot === slot)
    if (wk <= 4) assert(it.name === b1 && it.reps === r1, `W${wk} ${slot}: ${b1} ×${r1} — got ${it.name} ×${it.reps}`)
    else if (wk <= 8) assert(it.name === b2 && it.reps === r2, `W${wk} ${slot}: ${b2} ×${r2} — got ${it.name} ×${it.reps}`)
    else assert(it.setPlan?.every((x) => x.reps === 1), `W${wk} ${slot}: heavy singles — got ${it.name}`)
  }
}

// Andrew 2026-12-06: no timed slow lowering on every rep in Power Dad — no
// tempo lifts, no "3s down/lower", no "slow lower". Saturday has no
// deadlift at all since FOR-407 (Andrew 2026-12-12). Same night he clarified: "lower under control" is fine, and a
// 3-5 second lower on the FIRST rep only is fine too. Neither is flagged.
{
  for (let wk = 1; wk <= 12; wk++) {
    const dl = lifts(app.buildDay(wk, 6, MAXES, {}, {})).filter((i) => /deadlift/i.test(i.name))
    assert(dl.length === 0, `W${wk} Saturday has no deadlift (FOR-407) — got ${dl.map((i) => i.name).join(', ')}`)
  }
  const SLOW = /tempo (back|front|deadlift|squat)|tempo deadlift|\b\d+(-\d+)?\s?s(ec(ond)?s?)? (down|lower)|slow(ly)? lower|seconds down/gi
  // Every string in a plan, checked one by one, so a real newline inside a
  // string is still a clause boundary (JSON.stringify would escape it).
  const strings = (v, out = []) => {
    if (typeof v === 'string') out.push(v)
    else if (Array.isArray(v)) v.forEach((x) => strings(x, out))
    else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out))
    return out
  }
  const CLAUSE = /[;.\n]/
  // FAIL CLOSED. A timed lower passes only when its clause is plainly scoped to
  // the first rep, and every other reading is caught (FOR-379, after three
  // Codex rounds of wording gaps):
  //   * it is the ONE timed lower in its clause;
  //   * the words before it name the first rep and no other reps
  //     (no every / each / all / remaining / rest / other);
  //   * the words after it name no other reps, except the one plain-lift
  //     phrase "then all remaining reps at normal speed" and its short forms.
  const OTHERS = /\b(every|each|all|remaining|rest|other)\b/i
  const PLAIN_REST = /^\s*,?\s*(then\s+)?(all\s+)?(the\s+)?(remaining|other)\s+reps\s+at\s+(normal|regular)\s+(speed|pace)\s*$/i
  const slowEveryRep = (text) => {
    for (const clause of text.split(CLAUSE)) {
      const hits = [...clause.matchAll(SLOW)]
      if (hits.length === 0) continue
      if (hits.length > 1) return hits[1][0]
      const before = clause.slice(0, hits[0].index)
      const after = clause.slice(hits[0].index + hits[0][0].length)
      const scoped = /first rep/i.test(before) && !OTHERS.test(before)
      const restIsPlain = !OTHERS.test(after) || PLAIN_REST.test(after)
      if (!scoped || !restIsPlain) return hits[0][0]
    }
    return null
  }
  assert(slowEveryRep('first rep: 3s down, then normal') === null, 'a first-rep-only slow lower is allowed')
  assert(slowEveryRep('lower under control') === null, '"lower under control" is allowed')
  assert(slowEveryRep('Three sets, 3s down every rep') !== null, 'a slow lower on every rep is still caught')
  assert(slowEveryRep('Brace on the first rep; 3s down every rep') !== null, 'a first-rep cue in another clause does not excuse a slow lower')
  assert(slowEveryRep('First rep: 3s down; remaining reps: 3s down') !== null, 'a second slow lower after the first-rep one is caught')
  assert(slowEveryRep('first rep 3s down, then every rep after') !== null, 'a first-rep slow lower that carries on to every rep is caught')
  assert(slowEveryRep('Every rep, including the first rep: 3s down') !== null, 'every rep named before the first-rep cue is caught')
  assert(slowEveryRep('First rep: 3s down\nRemaining reps: 3s down') !== null, 'a newline ends the first-rep clause')
  assert(slowEveryRep('First rep: 3s down, then 3s down for the rest of the set') !== null, 'a second timed lower in the first-rep clause is caught')
  assert(slowEveryRep('First rep: 3s down, then all remaining reps at normal speed') === null, 'saying the other reps go at normal speed is allowed')
  assert(slowEveryRep('First rep and all remaining reps: 3s down') !== null, 'other reps named alongside the first rep are caught')
  assert(slowEveryRep('First rep: 3s down on every rep, lift at normal speed') !== null, 'a later "normal" does not excuse every rep')
  for (let wk = 1; wk <= 13; wk++) for (let d = 1; d <= 7; d++) {
    const hit = strings(app.buildDay(wk, d, MAXES, {}, {})).map(slowEveryRep).find(Boolean) ?? null
    assert(!hit, `W${wk} D${d}: slow lowering on every rep — "${hit}"`)
  }
}

// ── 8. A variation is the same lift to autoreg; a block is a new one ──
for (const d of GYM) {
  for (let wk = 1; wk <= 11; wk++) {
    for (const it of lifts(app.buildDay(wk, d, MAXES, {}, {})).filter((i) => i.percent != null)) {
      assert(it.family === `${it.slot}:m${Math.ceil(wk / 4)}`, `W${wk} D${d} ${it.name}: family ${it.family}`)
    }
  }
}

// ── 9. Thursday: the sprint-return ladder, by weeks of exposure ────────
// "I really want to take 6-9 months to condition my body to do it regularly."
const thu = (wk, from) => app.buildDay(wk, 4, MAXES, {}, from ? { jumpRampFromWeek: from } : {})
const LADDER = [[1, 1], [8, 1], [9, 2], [17, 2], [18, 3], [26, 3], [27, 4], [40, 4]]
for (const [wk, level] of LADDER) {
  assert(sprintLevel(wk) === level, `exposure ${wk} is level ${level} — got ${sprintLevel(wk)}`)
}
for (let wk = 1; wk <= 40; wk++) {
  const plan = thu(wk)
  const pos = ((wk - 1) % 13) + 1
  if (pos >= 12) {
    assert(plan.dayName === 'Easy Spin' && plan.items.length === 1, `W${wk} Thursday in a deload or test week is an easy spin — got ${plan.dayName}`)
    continue
  }
  const level = sprintLevel(wk)
  const plyo = plan.items.filter((i) => i.kind === 'plyo')
  const sprint = plan.items.some((i) => i.kind === 'outside' && i.slot === 'sprint')
  assert(plan.dayType === 'outside', `W${wk} Thursday is an outside day`)
  assert(plan.items.some((i) => i.slot === 'cond_engine'), `W${wk} Thursday ends with the engine`)
  if (level === 1) assert(plyo.length === 0 && !sprint, `W${wk} level 1 has no jumps and no sprinting`)
  if (level === 2) assert(plyo.length > 0 && !sprint, `W${wk} level 2 has low jumps and no sprinting`)
  if (level >= 3) assert(sprint, `W${wk} level ${level} sprints`)
  if (plyo.length || sprint) assert(plan.items.some((i) => i.kind === 'prep'), `W${wk} Thursday jumps or sprints without the prep`)
}
// The existing "restart jump ramp" control is the knee drop-back: restarting
// at week 30 puts week 30 back at level 1.
assert(!thu(30, 30).items.some((i) => i.kind === 'plyo' || i.slot === 'sprint'), 'a ramp restart at W30 drops Thursday back to level 1')
assert(thu(30).items.some((i) => i.slot === 'sprint'), 'and without it W30 is a sprint week')

// The week screen shows the ladder every week, jumps or not, so the restart
// is reachable in level 1 and the copy is the ladder's, not the old ramp's
// (Codex r1, PR #95).
assert(typeof app.rampLabel === 'function', 'Power Dad describes its own ramp, so the week screen shows the restart every week')
assert(/level 1 of 4/.test(app.rampLabel(8, 1)) && /level 2 of 4/.test(app.rampLabel(9, 1)), `the ramp copy follows the ladder — got "${app.rampLabel?.(9, 1)}"`)
assert(/level 1 of 4/.test(app.rampLabel(30, 30)), 'and a restart reads as level 1')

// ── 10b. Target RPE matches the load, as on Platform Dad (FOR-344) ──────
// Andrew, 2026-11-23: "It should copy from platform." Every strength slot
// reads its target off the %-by-reps chart, with the press calibration
// (FOR-351) and the push press read against ~90% of the clean & jerk. The
// lights lifts keep the block number. Computed from the chart, not pinned, so
// a table edit cannot leave a flat 7 behind.
{
  const CHART = { back_squat_heavy: [1], bench_heavy: [1], front_squat: [1], cg_bench: [1], sat_dl: [1], ohp_press: [1, 0.85], push_press: [0.9], bb_row: [1] }
  for (let wk = 1; wk <= 11; wk++) {
    for (const d of GYM) {
      for (const i of lifts(app.buildDay(wk, d, MAXES, {}, {}))) {
        if (i.percent == null) continue
        const c = CHART[i.slot]
        if (c) {
          // Andrew 2026-11-29: a harder variation sits above the chart —
          // tempo, 1¼ and Z-press +2; pauses, Spoto and Pendlay +1.
          const n = i.name.toLowerCase()
          const bump = /tempo|3s (down|lower)/.test(n) || n.includes('1¼') || n.includes('z-press') ? 2 : /pause|spoto|pendlay/.test(n) ? 1 : 0
          const want = Math.min(10, targetRpeFor(i.percent / c[0], i.reps, c[1]) + bump)
          assert(i.targetRpe === want, `W${wk} ${i.slot} ${i.sets}x${i.reps} @${i.percent}%: target RPE ${want} off the chart, got ${i.targetRpe}`)
        } else {
          assert(i.slot === 'sn_top' || i.slot === 'cl_top', `W${wk} ${i.slot}: a percent slot with no chart rule`)
        }
      }
    }
  }
  const bs = lifts(app.buildDay(1, 1, MAXES, {}, {})).find((i) => i.slot === 'back_squat_heavy')
  // The plain back squat since 2026-12-06: the chart's 5, no tempo bump.
  assert(bs?.name === 'Back Squat' && bs?.targetRpe === 5, `W1 back squat is the plain lift at the chart's 5, got ${bs?.name} RPE ${bs?.targetRpe}`)
  // Andrew 2026-11-23: no RPE-10 push press triple in week 8.
  const pp8 = lifts(app.buildDay(8, 3, MAXES, {}, {})).find((i) => i.slot === 'push_press')
  assert(pp8?.percent === 81 && pp8.targetRpe <= 9, `W8 push press 4x3 @81%, RPE 9 or less, got ${pp8?.percent}% RPE ${pp8?.targetRpe}`)
  const sn = lifts(app.buildDay(1, 1, MAXES, {}, {})).find((i) => i.slot === 'sn_top')
  assert(sn?.targetRpe === 7, `W1 snatch keeps the block target (lights rate it), got ${sn?.targetRpe}`)
}

// ── 10. Deload week 12 and test week 13 ─────────────────────────────────
for (const d of GYM) {
  for (const it of lifts(app.buildDay(12, d, MAXES, {}, {}))) {
    assert(it.sets === 2, `W12 D${d} ${it.name}: deload is 2 sets — got ${it.sets}`)
    if (it.percent != null) assert(it.percent <= 65, `W12 D${d} ${it.name}: deload at ${it.percent}%`)
  }
}
const test = [1, 3, 5].flatMap((d) => app.buildDay(13, d, MAXES, {}, {}).items.map((i) => i.name ?? i.title))
assert(test.some((n) => /power clean.*1rm/i.test(n)), `test week tests the power clean — got ${test.join(', ')}`)
assert(test.some((n) => /bench.*1rm/i.test(n)), 'test week tests the bench')
assert(!test.some((n) => /snatch/i.test(n)), 'test week does not test the snatch')
assert(!test.some((n) => /deadlift/i.test(n)), 'test week does not test the deadlift')

// ── Report ───────────────────────────────────────────────────────────────
const line = (wk, d) => {
  const plan = hybridPower.buildDay(wk, d, MAXES)
  return `  D${d} ${plan.dayName}: ` + plan.items.map((i) => i.kind === 'lift'
    ? `${i.name}${i.percent != null ? ` ${i.sets}×${i.reps} @${i.percent}% ${i.targetWeightLbs}` : ''}`
    : (i.name ?? i.title)).join(' · ')
}
for (const wk of [1, 6, 10]) {
  console.log(`\n── Week ${wk} ──`)
  for (const d of [1, 3, 4, 5, 6]) console.log(line(wk, d))
}

console.log('\n' + '═'.repeat(60))
if (fails.length) {
  console.log(`✗ ${fails.length} FAILURES of ${checks} checks:`)
  for (const f of fails.slice(0, 40)) console.log('  -', f)
  process.exit(1)
} else {
  console.log(`✓ ALL RULES HOLD — ${checks} checks`)
}
