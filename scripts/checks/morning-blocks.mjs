#!/usr/bin/env node
// The morning is three fixed blocks (FOR-463, Andrew 2026-12-16): prayer,
// meditation and gratitude, 5 to 10 minutes each, then the morning-slot habits
// as their own rows. No model writes it. Its own file, so a revert of the
// feature cannot take this check with it.
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { FIXED_MORNING, GRATITUDE_PILLAR, gratitudeDone } from '../../src/lib/morning.ts'
import { protocolCompleteDays } from '../../src/lib/adherence.ts'

let checks = 0
const fails = []
const ok = (cond, msg) => { checks++; if (!cond) fails.push(msg) }
const root = new URL('../../', import.meta.url).pathname
const read = (p) => readFileSync(join(root, p), 'utf8')

// ── no model call is left in the morning ────────────────────────────────────
ok(!existsSync(join(root, 'src/app/api/ai/morning-protocol')), 'the morning-protocol AI route is gone')
ok(!existsSync(join(root, 'src/lib/ai/morningProtocolPrompt.ts')), 'and so is its prompt')
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p] })
const callers = walk(join(root, 'src')).filter((f) => /\.(tsx?|jsx?)$/.test(f) && /ai\/morning-protocol|morningProtocolPrompt/.test(readFileSync(f, 'utf8')))
ok(callers.length === 0, `no code calls the morning-protocol route or imports its prompt (found: ${callers.join(', ')})`)
ok(!/'morning-protocol'/.test(read('src/lib/entitlements.ts')), 'the morning is no longer a metered AI route')
ok(!/AI Morning Protocol/.test(read('src/components/UpgradeModal.tsx')), 'Pro no longer advertises an AI morning')
const mp = read('src/components/MorningProtocol.tsx')
ok(!/fetch\(/.test(mp) && !/sleepQuality|ENERGY_LEVELS|TIME_OPTIONS/.test(mp), 'the morning fetches nothing and asks no sleep, energy or time questions')

// ── the blocks ──────────────────────────────────────────────────────────────
ok(FIXED_MORNING.steps.map((s) => s.pillar).join() === `Prayer,Meditation,${GRATITUDE_PILLAR}`, 'the blocks are prayer, meditation and gratitude, in that order')
ok(FIXED_MORNING.steps.every((s) => s.minutes >= 5 && s.minutes <= 10 && /5–10 min/.test(s.minutesLabel ?? '')), 'each block is 5 to 10 minutes')
ok(gratitudeDone(['', ' family ', '']) && !gratitudeDone(['', '  ', '']), 'gratitude is done once one line has words in it')
ok(/next\[gi\] = gratitudeDone\(gratitude\)/.test(mp), 'saving gratitude ticks its block by that rule')
const card = read('src/components/TodayCard.tsx')
const blocksAt = card.indexOf("slot === 'morning' && <MorningProtocol ")
ok(blocksAt > 0 && blocksAt < card.indexOf('{g.habits.map(habitRow)}'), 'the Morning group renders the blocks, then the morning-slot habits')
ok(!/data-check="protocol-row"/.test(card), 'the single "Morning protocol" row is gone')

// ── adherence: a day counts when every block is ticked, old days still count ─
const entry = (date, steps, completed) => ({ row: date, morning: { date, protocol: { steps }, completed } })
const days = protocolCompleteDays([
  entry('2026-12-17', FIXED_MORNING.steps, [true, true, true]),
  entry('2026-12-18', FIXED_MORNING.steps, [true, true, false]),
  entry('2026-12-10', [{}, {}, {}, {}], [true, true, true, true]),
])
ok(days.includes('2026-12-17'), 'a day with all three blocks ticked counts')
ok(!days.includes('2026-12-18'), 'a day with a block left does not')
ok(days.includes('2026-12-10'), 'a completed AI-routine day from before the switch still counts')

if (fails.length) {
  console.log(`\nmorning blocks: ${fails.length} of ${checks} checks FAILED`)
  for (const f of fails) console.log('  ✗ ' + f)
  process.exit(1)
}
console.log(`morning blocks: ${checks} checks passed — three fixed blocks, no model, old days still count`)
