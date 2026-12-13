// Fetching sources (FOR-417; spec 2.1). Plain code, server only. Each fetch has
// a timeout and a size cap; a failure becomes a read state, never a guess.

import type { SourceType } from '../types'
import {
  articleResult, extractArticle, parseCaptions, parseReddit, parseWatchPage, parseX,
  pickTrack, unreadable, youtubeResult, type ReadResult,
} from './parse'
import { assertPublicUrl } from './net'

const UA = 'Mozilla/5.0 (compatible; DadStrengthReader/1.0; +https://www.dadstrength.tech)'
const MAX_BYTES = 3_000_000
const MAX_REDIRECTS = 5

async function get(url: string, accept = 'text/html,application/json;q=0.9,*/*;q=0.8'): Promise<{ ok: boolean; status: number; text: string; type: string }> {
  const fail = { ok: false, status: 0, text: '', type: '' }
  try {
    let next = url
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const target = await assertPublicUrl(next)
      const r = await fetch(target, {
        headers: { 'user-agent': UA, accept, 'accept-language': 'en-US,en;q=0.9' },
        redirect: 'manual',
        signal: AbortSignal.timeout(12_000),
      })
      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get('location')
        if (!loc) return fail
        next = new URL(loc, target).toString()
        continue
      }
      return { ok: r.ok, status: r.status, text: await readCapped(r), type: r.headers.get('content-type') ?? '' }
    }
    return fail
  } catch {
    return fail
  }
}

/** Reads at most MAX_BYTES of the body, then stops downloading. */
async function readCapped(r: Response): Promise<string> {
  if (!r.body) return ''
  const reader = r.body.getReader()
  const chunks: Uint8Array[] = []
  let n = 0
  while (n < MAX_BYTES) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    n += value.byteLength
  }
  await reader.cancel().catch(() => {})
  const all = new Uint8Array(Math.min(n, MAX_BYTES))
  let off = 0
  for (const c of chunks) {
    const take = Math.min(c.byteLength, all.byteLength - off)
    all.set(c.subarray(0, take), off)
    off += take
    if (off >= all.byteLength) break
  }
  return new TextDecoder().decode(all)
}

async function readYouTube(canonical: string): Promise<ReadResult> {
  const page = await get(canonical)
  if (!page.ok) return unreadable('I couldn\'t open this video. Paste the transcript instead.')
  const parsed = parseWatchPage(page.text)
  const track = pickTrack(parsed.tracks)
  let captions: string | null = null
  if (track) {
    const json3 = await get(`${track.baseUrl}&fmt=json3`, 'application/json')
    captions = json3.ok ? parseCaptions(json3.text) : null
    if (!captions) {
      const xml = await get(track.baseUrl, 'text/xml')
      captions = xml.ok ? parseCaptions(xml.text) : null
    }
  }
  const seconds = Number(page.text.match(/"lengthSeconds":"(\d+)"/)?.[1] ?? 0)
  // Roughly two spoken words a second; a transcript well under that is partial.
  return youtubeResult(parsed, captions, seconds ? seconds * 1.2 : undefined)
}

async function readReddit(canonical: string): Promise<ReadResult> {
  const r = await get(`${canonical}.json?raw_json=1`, 'application/json')
  if (!r.ok) return unreadable('I couldn\'t open this Reddit post. Paste the text instead.')
  try { return parseReddit(JSON.parse(r.text)) } catch { return unreadable('I couldn\'t read this Reddit post.') }
}

async function readX(canonical: string): Promise<ReadResult> {
  const id = canonical.match(/status\/(\d+)/)?.[1]
  const token = process.env.X_BEARER_TOKEN
  if (!id || !token) return unreadable('I can\'t read posts on X yet. Paste the text instead.')
  const fields = 'tweet.fields=created_at,author_id,conversation_id,note_tweet&expansions=author_id&user.fields=username'
  const head = { authorization: `Bearer ${token}` }
  try {
    const r = await fetch(`https://api.x.com/2/tweets/${id}?${fields}`, { headers: head, signal: AbortSignal.timeout(10_000) })
    if (!r.ok) return unreadable('I couldn\'t read this post on X. Paste the text instead.')
    const main = await r.json()
    let thread: Parameters<typeof parseX>[1] = []
    const conv = main?.data?.conversation_id
    if (conv) {
      const q = encodeURIComponent(`conversation_id:${conv} from:${main.includes?.users?.[0]?.username ?? ''}`)
      const s = await fetch(`https://api.x.com/2/tweets/search/recent?query=${q}&max_results=50&${fields}`, { headers: head, signal: AbortSignal.timeout(10_000) })
      if (s.ok) thread = (await s.json())?.data ?? []
    }
    return parseX(main, thread)
  } catch {
    return unreadable('I couldn\'t read this post on X. Paste the text instead.')
  }
}

async function readArticle(canonical: string): Promise<ReadResult> {
  const r = await get(canonical)
  if (!r.ok) return unreadable('I couldn\'t open this page. Paste the text instead.')
  if (r.type.includes('pdf')) return unreadable('This link is a PDF. Upload the file instead.')
  return articleResult(extractArticle(r.text))
}

/** Read a URL source. PDFs, images and pasted text arrive as uploads, not here. */
export async function readUrl(canonical: string, type: SourceType): Promise<ReadResult> {
  switch (type) {
    case 'youtube': return readYouTube(canonical)
    case 'reddit': return readReddit(canonical)
    case 'x': return readX(canonical)
    case 'podcast':
    case 'book': {
      const r = await get(canonical)
      const a = r.ok ? extractArticle(r.text) : null
      return a?.title
        ? { readState: 'title_only', title: a.title, creator: a.creator, publishedAt: a.publishedAt, text: '', note: 'I only have the title and description. Paste a transcript if you want it read.' }
        : unreadable('I couldn\'t open this. Paste the text instead.')
    }
    default: return readArticle(canonical)
  }
}
