// Drop-in: canonical URLs and source types (FOR-416, FOR-417; spec 1).
// Plain code. The dedupe key is (user, canonical_url) or (user, content hash),
// so the same video under any URL form is one source.

import type { SourceType } from './types'

const TRACKING = /^(utm_.*|is|si|fbclid|gclid|feature|ref|ref_src|igshid|mc_cid|mc_eid|s|t)$/i
// `t` (a timestamp) and `s` are tracking on YouTube and X; keep them elsewhere.
const TRACKING_ONLY_ON = /^(s|t)$/i

function hostOf(u: URL): string {
  return u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '')
}

/** One canonical form per source, or null when the text is not a URL. */
export function canonicalUrl(raw: string): string | null {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  const host = hostOf(u)

  // YouTube: youtu.be/ID, /shorts/ID, /live/ID and watch?v=ID are one video.
  let ytId: string | null = null
  if (host === 'youtu.be') ytId = u.pathname.split('/')[1] || null
  else if (host === 'youtube.com' || host === 'music.youtube.com') {
    const m = u.pathname.match(/^\/(shorts|live|embed)\/([^/]+)/)
    ytId = m ? m[2] : u.searchParams.get('v')
  }
  if (ytId) return `https://youtube.com/watch?v=${ytId}`

  const isX = host === 'x.com' || host === 'twitter.com'
  if (host === 'twitter.com') u.hostname = 'x.com'
  else u.hostname = host

  const keep = new URLSearchParams()
  const keys = [...new Set([...u.searchParams.keys()])].sort()
  for (const k of keys) {
    if (TRACKING.test(k) && (!TRACKING_ONLY_ON.test(k) || isX)) continue
    for (const v of u.searchParams.getAll(k)) keep.append(k, v)
  }
  const qs = keep.toString()
  let path = u.pathname
  if (host === 'reddit.com' || host === 'old.reddit.com') {
    u.hostname = 'reddit.com'
    path = path.replace(/\.json$/, '')
  }
  path = path.replace(/\/+$/, '') || '/'
  return `https://${u.hostname}${path === '/' ? '' : path}${qs ? `?${qs}` : ''}`
}

/** The source type a canonical URL reads as. Uploads pass their own type. */
export function sourceTypeOf(canonical: string): SourceType {
  const u = new URL(canonical)
  const host = u.hostname
  if (host === 'youtube.com') return 'youtube'
  if (host === 'reddit.com') return 'reddit'
  if (host === 'x.com') return 'x'
  if (/\.pdf$/i.test(u.pathname)) return 'pdf'
  if (/\.(png|jpe?g|webp|gif|heic)$/i.test(u.pathname)) return 'image'
  if (/(podcasts\.apple\.com|open\.spotify\.com\/(episode|show))/.test(host + u.pathname)) return 'podcast'
  return 'article'
}

/** The dedupe key for pasted text or an uploaded file: sha-256, hex. */
export async function contentHash(data: string | ArrayBuffer): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data.trim()) : new Uint8Array(data)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}
