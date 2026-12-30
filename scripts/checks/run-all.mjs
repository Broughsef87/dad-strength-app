#!/usr/bin/env node
// ── Check suites ──────────────────────────────────────────────────────────────
// Every deterministic suite in one run. These used to live in a scratchpad and
// get quoted as numbers in commit messages, which makes them claims rather than
// artifacts — anyone reviewing had to take the count on faith. Now they run.
//
//   npm run checks
//
// Each suite is a standalone .mjs that exits non-zero on failure, so this is
// just a runner: spawn them, surface the tail, fail loudly on the first break.
//
// --no-install is deliberate: without tsx in devDependencies, npx quietly
// reaches for a global copy or downloads one, so the suites passed on the
// machine that happened to have it and failed 5-of-6 everywhere else. Now they
// resolve the local dep or fail honestly.

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))

const SUITES = [
  ['program rules — Power Dad', 'sweep.mjs'],
  ['program rules — Dad Built', 'dadbuilt-sweep.mjs'],
  ['Dad Built grouping', 'dadbuilt-grouping.mjs'],
  ['double progression', 'progression-check.mjs'],
  ['knee gate on the sprint ladder (FOR-359)', 'knee-gate.mjs'],
  // No screen writes program preferences as a whole object — its own suite, so
  // a revert of the RPCs cannot take the check with it (FOR-378).
  ['program preference writes (FOR-378)', 'preferences-writes.mjs'],
  ['accessory RIR (FOR-408)', 'accessory-rir.mjs'],
  // Daily Practice rules against Whetstone's spec cases (FOR-415..421).
  ['daily practice rules (FOR-415..421)', 'daily-practice.mjs'],
  ['daily practice drop-in (FOR-417, FOR-424)', 'practice-ingest.mjs'],
  ['daily practice actions (FOR-418, FOR-420)', 'practice-actions.mjs'],
  ['merge check, constraints and flags (FOR-419, FOR-420)', 'practice-rules.mjs'],
  ['pdf and picture uploads (FOR-417)', 'practice-uploads.mjs'],
  ['add a habit (FOR-532)', 'add-habit.mjs'],
  ['practice idea cards (FOR-418, FOR-455)', 'practice-card-labels.mjs'],
  ['home Today list (FOR-455)', 'today-checklist.mjs'],
  // The morning is three fixed blocks, no model (FOR-463).
  ['morning blocks (FOR-463)', 'morning-blocks.mjs'],
  ['daily practice pro gate (FOR-422)', 'practice-pro-gate.mjs'],
  ['fuel buyable amounts (FOR-439 H5)', 'fuel-buyable.mjs'],
  ['autoreg behaviour', 'autoreg-behaviour.mjs'],
  ['autoreg ratchet', 'autoreg-ratchet.mjs'],
  ['autoreg carry', 'autoreg-carry.mjs'],
  ['audible (FOR-493)', 'audible.mjs'],
  ['session lookup', 'session-lookup.mjs'],
  ['Quick Start sets (FOR-510)', 'quick-start-sets.mjs'],
  ['Late set saves (FOR-513)', 'late-set-saves.mjs'],
  ['training analytics', 'analytics-check.mjs'],
  ['onboarding reachability', 'onboarding-check.mjs'],
  ['the 4-set ceiling', 'set-ceiling.mjs'],
  ['orphaned components', 'orphans.mjs'],
  ['ink contrast', 'contrast.mjs'],
  ['raw palette', 'palette.mjs'],
  ['run scope', 'run-scope.mjs'],
  ['tonnage board (load card)', 'tonnage-board.mjs'],
  ['max trend', 'max-trend.mjs'],
  // The auth middleware is read off the BUILD, not the source: at the repo
  // root it was never compiled while every source-reading check passed.
  ['middleware wired', 'middleware-wired.mjs'],
  ['stripe webhook', 'stripe-webhook.mjs'],
  ['stripe checkout (FOR-298)', 'stripe-checkout.mjs'],
  ['week shape', 'week-shape.mjs'],
  ['design system', 'design-system.mjs'],
  ['adherence (FOR-228)', 'adherence.mjs'],
  ['protocol row key (FOR-228)', 'protocol-row-key.mjs'],
  // The row is the record and localStorage holds no check-in state — its own
  // suite, so a revert of the deletion cannot take the check with it (FOR-231).
  ['checkin record (FOR-231)', 'checkin-record.mjs'],
  ['program lineup (FOR-225)', 'program-lineup.mjs'],
  // Curated demo video or a search fallback — its own suite (FOR-365).
  ['exercise videos (FOR-365)', 'exercise-videos.mjs'],
  // The prep slot, the jump ramp and the ground-contact ceiling — its own suite,
  // so a revert of the prep cannot take the check that would catch it (FOR-244).
  ['ballistic load (FOR-244)', 'ballistic-load.mjs'],
  // A trained session shows what it was trained under, whatever buildDay now
  // returns — its own suite, so a revert of the rule cannot take its check (FOR-248).
  ['session plan (FOR-248)', 'session-plan.mjs'],
  ['set logging (FOR-508, FOR-509)', 'set-logging.mjs'],
  // A dead hook and an empty queue used to look identical — its own suite, so a
  // revert of the logging cannot take the check that would catch it (FOR-246).
  ['bus observability (FOR-246)', 'bus-observability.mjs'],
  // The hook RUN against a throwaway bus, not read — its own suite, so a
  // revert of the claim gate cannot take the check that would catch it (FOR-262).
  ['bus one at a time (FOR-262)', 'bus-one-at-a-time.mjs'],
  // A Codex review once ran for 8 hours having produced 39 bytes, blocked on
  // stdin. scripts/codex-review.sh cannot report success unless the run
  // started; this stubs codex and makes each failure happen. Its own file, so
  // deleting the launcher cannot delete the check that would catch it.
  ['codex launcher (2026-10-06)', 'codex-review-launcher.mjs'],
  // The per-set plan contract over every program, and obeying a plan is not
  // a signal — its own suite (FOR-263, kept through FOR-358).
  ['set-plan contract (FOR-263)', 'set-plan-contract.mjs'],
  // The morning eval's scorers, proven without a model call, and the route
  // sending the one shared prompt — its own suite, so a revert of the eval or
  // the route cannot take the check with it (FOR-326).
  // Platform Dad's rules (2026-10-31), its own suite.
  ['platform dad rules', 'platform-dad.mjs'],
  // Every source name resolves to one entry — its own suite, so a revert of the
  // import cannot take the check with it (FOR-350).
  ['exercise library (FOR-350)', 'exercise-library.mjs'],
  ['evening review + on awakening', 'evening.mjs'],
  ['lights on the classic lifts', 'lights.mjs'],
  ['banned exercises (Andrew)', 'banned-exercises.mjs'],
  ['fuel solve (FOR-177)', 'fuel-solve.mjs'],
  // Its own suite, not a section of fuel-solve: a revert of the rotations
  // feature must not take the check that would catch the revert with it.
  ['fuel rotations (FOR-238)', 'fuel-rotations.mjs'],
  // The picker's grouping against the whole library, its own suite (FOR-239).
  ['fuel vocabulary (FOR-239)', 'fuel-vocabulary.mjs'],
  ['fuel library slugs (FOR-257)', 'fuel-library-slugs.mjs'],
  // No custom key is ever a solver key, over generated libraries — its own suite (FOR-240).
  ['fuel custom keys (FOR-240)', 'fuel-custom-keys.mjs'],
  // An own meal's slug can never be a seeded slug, over generated names — its own suite (FOR-242).
  ['fuel own meals (FOR-242)', 'fuel-own-meals.mjs'],
  // A past night is counted on what it WAS, and only the database writes that down — its own suite (FOR-247).
  ['fuel history record (FOR-247)', 'fuel-history-record.mjs'],
  // Every seeded meal has a recipe written from its own ingredients, and the recipe's amounts are the list's — its own suite (FUEL-RECIPES).
  ['fuel recipes (FUEL-RECIPES)', 'fuel-steps.mjs'],
  // The three-step flow, the "have it" tick as a row on hand, and no fortnight, rotation or cycle on screen — its own suite (FOR-281).
  ['fuel flow (FOR-281)', 'fuel-flow.mjs'],
  ['fuel polish (FOR-439)', 'fuel-polish.mjs'],
  ['fuel have memory (FOR-440)', 'fuel-have-memory.mjs'],
  ['fuel have / need on the list (FOR-446)', 'fuel-have-list.mjs'],
  ['the week of dinners, tonight and the calendar file (FOR-441)', 'fuel-week.mjs'],
  ['the starter staples and Costco mode (FOR-442)', 'fuel-costco.mjs'],
  // One name and one unit per ingredient, so the list has one line for each — its own suite (FOR-280).
  ['fuel ingredient names (FOR-280)', 'fuel-ingredient-names.mjs'],
  // A plan reports the menu it was built from, whatever its nights say — its own suite (FOR-279).
  ['fuel plan rotation (FOR-279)', 'fuel-plan-rotation.mjs'],
  // The bullet-journal month: three records to the right cells, yesterday the only day that can be fixed — its own suite (FOR-529).
  ['month grid (FOR-529)', 'month-grid.mjs'],
  ['recovery by day (FOR-535)', 'recovery-day.mjs'],
  ['rest days and the weekly streak (FOR-564)', 'rest-days.mjs'],
  ['ticks at the edge of a day, and skipping a day (FOR-531, FOR-496)', 'day-edges.mjs'],
  // The database proof ran against exactly this SQL (npm run proof:db writes the lock) — its own suite (FOR-240).
  ['fuel db proof lock (FOR-240, FOR-242, FOR-243)', 'fuel-db-proof-lock.mjs'],
]

const run = (file) => new Promise((resolve) => {
  const p = spawn('npx', ['--no-install', 'tsx', join(here, file)], { shell: true })
  let out = ''
  p.stdout.on('data', d => { out += d })
  p.stderr.on('data', d => { out += d })
  p.on('close', code => resolve({ code, out }))
})

let failed = 0
for (const [label, file] of SUITES) {
  const { code, out } = await run(file)
  const lines = out.trimEnd().split('\n')
  const verdict = lines[lines.length - 1] ?? '(no output)'
  if (code === 0) {
    console.log(`  PASS  ${label.padEnd(28)} ${verdict.trim()}`)
  } else {
    failed++
    console.log(`  FAIL  ${label.padEnd(28)} exit ${code}`)
    console.log(lines.slice(-20).map(l => '        ' + l).join('\n'))
  }
}

console.log('\n' + '='.repeat(64))
if (failed) {
  console.log(`${failed} of ${SUITES.length} suites FAILED`)
  process.exit(1)
}
console.log(`all ${SUITES.length} suites green`)
