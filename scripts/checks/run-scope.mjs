// ═══════════════════════════════════════════════════════════════════════════
// RUN SCOPE — "how far along am I" must mean THIS attempt at the program.
//
// user_programs holds one row per user, so switching programs overwrites it:
// current_week returns to 1 and started_at becomes now. That is already a
// restart. What was never scoped is the EVIDENCE — completion was derived from
// generated_workouts filtered on user + slug alone, and those rows outlive the
// switch. Come back to a program you had partly done and the app read the old
// sentinels and dropped you back where you left off, while current_week
// insisted you were on week 1.
//
// Measured on the reporting account when this was found:
//   current_week 1 · workouts_this_run 0 · workouts_all_time 81 · max_week 9
//
// So: any READ of generated_workouts that filters by program_slug must also
// carry .gte('created_at', <run start>). Writes are exempt. A couple of reads
// are exempt for stated reasons and are listed below, in code, not in a JSON
// file — there are two of them and the reason matters more than the path.
// ═══════════════════════════════════════════════════════════════════════════
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC = new URL('../../src', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

const EXEMPT = [
  {
    file: 'app/history/page.tsx',
    why: 'the history screen is meant to show every session ever, across runs and programs',
  },
]

const walk = (d, out = []) => {
  for (const e of readdirSync(d)) {
    const p = join(d, e)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(tsx|ts)$/.test(e)) out.push(p)
  }
  return out
}

const unscoped = []
let reads = 0
for (const p of walk(SRC)) {
  const rel = p.slice(p.indexOf('src') + 4).replace(/\\/g, '/')
  const lines = readFileSync(p, 'utf8').split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes("from('generated_workouts')")) continue
    const window = lines.slice(Math.max(0, i - 14), i + 10).join('\n')
    if (/\.(insert|update|delete|upsert)\(/.test(window)) continue      // writes are exempt
    if (!/program_slug/.test(window)) continue                          // not a per-program read
    reads++
    if (/gte\('created_at'/.test(window)) continue
    const ex = EXEMPT.find((x) => x.file === rel && (!x.needs || window.includes(x.needs)))
    if (ex) continue
    unscoped.push(rel + ':' + (i + 1))
  }
}

// The double-progression history is a read of ares_session_logs, not of
// generated_workouts, so the rule above never saw it — and it went unscoped:
// after a restart, a previous run's higher week numbers won "last time" and
// the accessories were prescribed from the abandoned run. Any read that feeds
// progression by slot carries the same run bound.
for (const p of walk(SRC)) {
  const rel = p.slice(p.indexOf('src') + 4).replace(/\\/g, '/')
  const lines = readFileSync(p, 'utf8').split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes("from('ares_session_logs')")) continue
    const window = lines.slice(i, i + 12).join('\n')
    if (!/\.in\('slot'/.test(window)) continue
    reads++
    if (!/gte\('created_at'/.test(window)) unscoped.push(rel + ':' + (i + 1) + ' (progression history by slot)')
  }
}

// The weekly load card buckets sets by week_number. Week numbers restart at 1
// on every run, so an unscoped read mixed every program ever done and showed
// Andrew "week 8" from October while he was in week 2 of Power Dad
// (2026-11-30). Any read of ares_session_logs that pulls week_number for a
// weekly or progress view carries the run bound. TrainingData is the one
// remaining exception, tracked in FOR-368.
const WEEK_EXEMPT = ['components/TrainingData.tsx']
for (const p of walk(SRC)) {
  const rel = p.slice(p.indexOf('src') + 4).replace(/\\/g, '/')
  if (WEEK_EXEMPT.includes(rel)) continue
  const lines = readFileSync(p, 'utf8').split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes("from('ares_session_logs')")) continue
    const window = lines.slice(i, i + 8).join('\n')
    if (!/\.select\([^)]*week_number/.test(window)) continue
    if (/\.(insert|update|delete|upsert)\(/.test(window)) continue
    reads++
    if (!/gte\('created_at'/.test(window)) unscoped.push(rel + ':' + (i + 1) + ' (weekly read by week_number)')
  }
}

console.log('')
console.log('  ── run scope ' + '─'.repeat(48))
console.log('    per-program reads of generated_workouts   ' + reads)
console.log('    documented exemptions                     ' + EXEMPT.length)
console.log('    unscoped                                  ' + unscoped.length)
console.log('')

if (unscoped.length) {
  console.log('  ✗ ' + unscoped.length + " read(s) count a previous attempt's sessions as this run's progress:")
  for (const u of unscoped) console.log('    - ' + u)
  console.log('')
  console.log("    Add .gte('created_at', <run start>) — runStartedAt() in")
  console.log('    src/lib/programs/run.ts, or started_at from a user_programs row.')
  process.exit(1)
}
console.log('  ✓ every per-program read is scoped to the current run')
