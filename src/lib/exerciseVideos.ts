// Exercise demo videos. One curated YouTube video per exercise name, played in
// the app with YouTube's own embed player; anything not curated falls back to a
// YouTube search for the name. The curated list is data, approved by Andrew,
// and lives in src/data/exercise-videos.json, keyed by the exercise name as the
// program prints it.
import curated from '../data/exercise-videos.json'
import { normalizeExerciseName } from './programs/exerciseLibrary'

export interface CuratedVideo { id: string; start?: number; source?: string }

export type ExerciseVideo =
  | { kind: 'embed'; id: string; start?: number; source?: string; embedUrl: string; watchUrl: string }
  | { kind: 'search'; searchUrl: string }

const YT_ID = /^[A-Za-z0-9_-]{11}$/

function index(table: Record<string, CuratedVideo>): Map<string, CuratedVideo> {
  const out = new Map<string, CuratedVideo>()
  for (const [name, v] of Object.entries(table)) {
    if (!v || !YT_ID.test(v.id)) continue
    out.set(normalizeExerciseName(name), v)
  }
  return out
}

const CURATED = index(curated as Record<string, CuratedVideo>)

export function youtubeSearchUrl(name: string): string {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(`${name} technique`)}`
}

export function videoFor(name: string, table: Map<string, CuratedVideo> = CURATED): ExerciseVideo {
  // A complex ("Power Snatch + Hang Snatch, Below Knee") plays its first
  // movement's video. A variation with no pick of its own ("Hang Power Clean,
  // Below Knee", "Snatch — Openers") plays its base lift's video: the part
  // before the comma or the dash.
  const head = name.split(' + ')[0]
  const base = head.split(/,| — /)[0]
  const v = table.get(normalizeExerciseName(name))
    ?? (head !== name ? table.get(normalizeExerciseName(head)) : undefined)
    ?? (base !== head ? table.get(normalizeExerciseName(base)) : undefined)
  if (!v) return { kind: 'search', searchUrl: youtubeSearchUrl(name) }
  const start = v.start && v.start > 0 ? Math.floor(v.start) : undefined
  const q = new URLSearchParams({ rel: '0', modestbranding: '1', playsinline: '1' })
  if (start) q.set('start', String(start))
  return {
    kind: 'embed', id: v.id, start, source: v.source,
    embedUrl: `https://www.youtube-nocookie.com/embed/${v.id}?${q}`,
    watchUrl: `https://www.youtube.com/watch?v=${v.id}${start ? `&t=${start}s` : ''}`,
  }
}

export { index as indexCuratedVideos }
