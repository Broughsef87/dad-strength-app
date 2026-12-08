// No screen writes user_programs.preferences as a whole object (FOR-378).
// A whole-object write from a screen's own copy erased a knee score saved in
// between, and with it the sprint ladder's hold or drop (Codex PR #121 r2).
// List keys change through program_pref_list, knee scores through
// set_knee_score. The one allowed whole-object write is the build page's
// program start, which begins a NEW run with empty preferences.
//
// Its own file, so a revert of the RPCs cannot take the check with it. It reads
// source because the write is a Supabase call that only runs in a browser; the
// RPCs themselves were run against the database (see the PR).
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '../..')
const ALLOWED = new Set(['src/app/build/page.tsx'])
let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }

const files = []
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : /\.(t|j)sx?$/.test(n) && files.push(p) } }
walk(join(root, 'src'))

// An .update( or .upsert( whose argument object names preferences: on its own.
const WHOLE = /\.(update|upsert)\(\s*\{[^)]*?\bpreferences\s*:/s
const detect = (src) => WHOLE.test(src)
ok('the detector catches a whole-object update', detect(".update({ preferences: prefsRef.current })"))
ok('the detector catches a multi-line upsert', detect(".upsert({\n  user_id: id,\n  preferences: {},\n})"))
ok('the detector passes an rpc call', !detect(".rpc('program_pref_list', { p_key: 'deload_weeks' })"))
ok('the detector passes a select of preferences', !detect(".select('preferences, started_at')"))

let scanned = 0
for (const f of files) {
  const rel = relative(root, f).replaceAll('\\', '/')
  const src = readFileSync(f, 'utf8')
  if (!/user_programs/.test(src)) continue
  scanned++
  if (ALLOWED.has(rel)) continue
  ok(`${rel} writes preferences as a whole object; use program_pref_list or set_knee_score`, !detect(src))
}
ok('the scan found the files that touch user_programs', scanned >= 5)

console.log(`preferences-writes: ${checks - fails}/${checks} checks passed — no screen writes program preferences as a whole object`)
process.exit(fails ? 1 : 0)
