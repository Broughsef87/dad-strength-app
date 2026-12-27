#!/usr/bin/env node
// The morning is three fixed blocks (FOR-463, Andrew 2026-12-16): prayer,
// meditation and gratitude, 5 to 10 minutes each, then the morning-slot habits
// as their own rows. No model writes it. Its own file, so a revert of the
// feature cannot take this check with it.
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { FIXED_MORNING, GRATITUDE_PILLAR, gratitudeDone } from '../../src/lib/morning.ts'
import { protocolCompleteDays } from '../../src/lib/adherence.ts'

let checks = 0
const fails = []
const ok = (cond, msg) => { checks++; if (!cond) fails.push(msg) }
const root = fileURLToPath(new URL('../../', import.meta.url))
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
ok(/writeMorning\(gi >= 0 \? \{ \[gi\]: gratitudeDone\(gratitude\) \} : \{\}, true, 'gratitude'\)/.test(mp), 'saving gratitude ticks its block by that rule, worked out from the lines it sends')

// ── each write names only its own block, and the row keeps the rest ─────────
// Codex r1 on PR #142: a stale tab's first tick replaced the whole morning, and
// a gratitude save put back flags another tab had changed. The row function
// makes the entry only when there is none and sets only the named flags.
const lib = read('src/lib/checkins.ts')
const sql = read('supabase/migrations/20261216_checkin_morning_set.sql')
ok(/rpc\('checkin_morning_set'/.test(lib) && !/patchCheckin|\.rpc\(|\.upsert\(/.test(mp), 'the morning writes only through checkin_morning_set')
ok((mp.match(/await setMorning\(/g) ?? []).length === 1, 'from one writer')
ok(/const flags: Record<number, boolean> = \{ \[i\]: !completed\[i\] \}/.test(mp) && /await writeMorning\(flags, gratitudeDirty\.current, 'tick'\)/.test(mp), 'a tick sends its own block\'s flag, and the lines only if typed here')
ok(/if \(gratitudeDirty\.current && gi >= 0 && gi !== i\) flags\[gi\] = gratitudeDone\(gratitude\)/.test(mp), 'lines a tick carries bring the Gratitude flag they earn (Codex r2)')
ok(/maxLength=\{GRATITUDE_MAX\}/.test(mp) && /Array\.from\(l\)\.slice\(0, GRATITUDE_MAX\)\.join\(''\)/.test(lib) && /length\(e\.v #>> '\{\}'\) > 500/.test(sql), 'a gratitude line cannot be longer than the row takes (Codex r2)')
ok(/IF m IS NULL[\s\S]{0,400}\(m ->> 'date'\) IS DISTINCT FROM p_day[\s\S]{0,300}m := jsonb_build_object\(/.test(sql), 'the row makes the entry only when it holds none for this day')
ok(/WHEN p_flags \? g::text THEN p_flags -> \(g::text\)\s*\n\s*WHEN jsonb_typeof\(m -> 'completed' -> g\) = 'boolean' THEN m -> 'completed' -> g/.test(sql), 'and keeps every flag the call did not name')
ok(/IF p_gratitude IS NOT NULL THEN/.test(sql), 'and the lines unless the call sends them')
ok(/setCompleted\(row\.completed\)/.test(mp) && !/setCompleted\(next\)/.test(mp), 'the screen paints the flags the row answered')
ok(/const retryGratitude = \(\) => \{[\s\S]{0,200}commitGratitude\(\)/.test(mp), 'a gratitude Retry works the flag out again from the lines on screen')
ok(/setEndAt\(/.test(mp) && /endAt - now/.test(mp) && !/s - 1\)/.test(mp), 'the timer reads the clock, it does not count callbacks')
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
