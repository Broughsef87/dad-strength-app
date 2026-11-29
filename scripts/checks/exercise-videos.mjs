// ── Exercise demo videos (FOR-365) ──────────────────────────────────────────
// Executes src/lib/exerciseVideos.ts: a curated name plays an embed, anything
// else falls back to a YouTube search, and every row in the curated data file
// is well-formed. Its own file, so a revert of the feature cannot take the
// check with it.
import { readFileSync } from 'node:fs'
import { videoFor, youtubeSearchUrl, indexCuratedVideos } from '../../src/lib/exerciseVideos.ts'

let checks = 0
const fails = []
const eq = (a, b, msg) => { checks++; if (JSON.stringify(a) !== JSON.stringify(b)) fails.push(`${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`) }

const fixture = indexCuratedVideos({
  'Hang Snatch, Above Knee': { id: 'abcdefghijk', start: 12.7, source: 'Catalyst Athletics' },
  'Deadlift': { id: 'ABCDEFGHIJK' },
  'Bad Row': { id: 'too-short' },
})

const hs = videoFor('Hang Snatch, Above Knee', fixture)
eq(hs.kind, 'embed', 'a curated name plays in the app')
eq(hs.embedUrl, 'https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0&modestbranding=1&playsinline=1&start=12', 'embed url carries the start time')
eq(hs.watchUrl, 'https://www.youtube.com/watch?v=abcdefghijk&t=12s', 'watch url carries the start time')
eq(videoFor('hang snatch above knee', fixture).kind, 'embed', 'lookup ignores case and punctuation')
eq(videoFor('Deadlift', fixture).embedUrl, 'https://www.youtube-nocookie.com/embed/ABCDEFGHIJK?rel=0&modestbranding=1&playsinline=1', 'no start, no start param')
eq(videoFor('Hang Snatch, Above Knee', fixture).id, 'abcdefghijk', 'own pick wins')
eq(videoFor('Deadlift, Pause at Knee', fixture).id, 'ABCDEFGHIJK', 'a variation falls back to its base lift')
eq(videoFor('Hang Snatch, Above Knee + Deadlift', fixture).id, 'abcdefghijk', 'a complex plays its first movement')
eq(videoFor('Deadlift, Pause at Knee + Hang Snatch, Above Knee', fixture).id, 'ABCDEFGHIJK', 'a complex whose first movement is a variation falls back to its base lift')
eq(videoFor('Bad Row', fixture).kind, 'search', 'a malformed id falls back to search')
eq(videoFor('Pause Deadlift, Below Knee', fixture), { kind: 'search', searchUrl: 'https://www.youtube.com/results?search_query=Pause%20Deadlift%2C%20Below%20Knee%20technique' }, 'an uncurated name searches for itself')
eq(youtubeSearchUrl('Clean & Jerk'), 'https://www.youtube.com/results?search_query=Clean%20%26%20Jerk%20technique', 'search url is encoded')

// The shipped data file: every row is a real-looking id.
const data = JSON.parse(readFileSync(new URL('../../src/data/exercise-videos.json', import.meta.url), 'utf8'))
for (const [name, v] of Object.entries(data)) {
  checks++
  if (!v || !/^[A-Za-z0-9_-]{11}$/.test(v.id)) fails.push(`exercise-videos.json "${name}": id must be an 11-character YouTube id`)
  if (v && v.start != null && !(Number.isFinite(v.start) && v.start >= 0)) fails.push(`exercise-videos.json "${name}": start must be seconds`)
}

// Every exercise Power Dad and Platform Dad prescribe has a video to play.
const { PROGRAMS } = await import('../../src/lib/programs/index.ts')
const MAXES = { snatch: 220, clean_jerk: 275, back_squat: 405, front_squat: 345, bench: 300, ohp: 180, deadlift: 435, power_clean: 220 }
const missing = new Set()
for (const key of ['hybrid-power', 'platform-dad']) {
  const p = PROGRAMS[key]
  if (!p) { fails.push(`program ${key} not found`); continue }
  // 52 weeks: Power Dad's sprint ladder keeps climbing past one macro.
  for (let w = 1; w <= 52; w++) for (let d = 1; d <= 7; d++) {
    let day
    try { day = p.buildDay(w, d, MAXES, {}) } catch { continue }
    for (const i of day?.items ?? []) {
      if (i.kind !== 'lift' && i.kind !== 'plyo') continue
      checks++
      if (videoFor(i.name).kind !== 'embed') missing.add(`${key}: ${i.name}`)
    }
  }
}
for (const m of missing) fails.push(`no curated video: ${m}`)

if (fails.length) {
  console.error(`exercise videos: ${fails.length} of ${checks} failed`)
  for (const f of fails) console.error('  ' + f)
  process.exit(1)
}
console.log(`exercise videos: ${checks} checks pass, ${Object.keys(data).length} curated`)
