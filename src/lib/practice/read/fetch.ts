// Fetching sources (FOR-417; spec 2.1). Plain code, server only. Each fetch has
// a timeout and a size cap; a failure becomes a read state, never a guess.

import type { SourceType } from '../types'
import {
  articleResult, extractArticle, parseCaptions, parseReddit, parseWatchPage, parseX,
  parseOEmbed, pickTrack, unreadable, youtubeResult, type ReadResult,
} from './parse'
import http from 'node:http'
import https from 'node:https'
import zlib from 'node:zlib'
import { assertPublicUrl, publicLookup } from './net'

const UA = 'Mozilla/5.0 (compatible; DadStrengthReader/1.0; +https://www.dadstrength.tech)'
const MAX_BYTES = 3_000_000
const MAX_REDIRECTS = 5

type Got = { ok: boolean; status: number; text: string; type: string }

/**
 * GET with the outbound guard. Every hop is checked (assertPublicUrl), and the
 * connection itself resolves through publicLookup, so the address that was
 * checked is the address dialled (no DNS rebinding between check and fetch).
 */
async function get(url: string, accept = 'text/html,application/json;q=0.9,*/*;q=0.8'): Promise<Got> {
  const fail: Got = { ok: false, status: 0, text: '', type: '' }
  try {
    let next = url
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const target = await assertPublicUrl(next)
      const r = await getOnce(target, accept)
      if (r.status >= 300 && r.status < 400) {
        if (!r.location) return fail
        next = new URL(r.location, target).toString()
        continue
      }
      return { ok: r.status >= 200 && r.status < 300, status: r.status, text: r.text, type: r.type }
    }
    return fail
  } catch {
    return fail
  }
}

const lookupPublic = publicLookup()

/** One request, no redirects followed, body read to at most MAX_BYTES. Exported for the checks. */
export function getOnce(target: URL, accept: string, lookupFn: ReturnType<typeof publicLookup> = lookupPublic): Promise<{ status: number; location: string | null; text: string; type: string }> {
  return new Promise((resolve, reject) => {
    const mod = target.protocol === 'https:' ? https : http
    const req = mod.get(target, {
      headers: { 'user-agent': UA, accept, 'accept-language': 'en-US,en;q=0.9', 'accept-encoding': 'gzip, deflate, br' },
      lookup: lookupFn as never,
      timeout: 12_000,
    }, res => {
      const status = res.statusCode ?? 0
      const location = typeof res.headers.location === 'string' ? res.headers.location : null
      const type = String(res.headers['content-type'] ?? '')
      if (status >= 300 && status < 400) { res.resume(); return resolve({ status, location, text: '', type }) }
      const enc = String(res.headers['content-encoding'] ?? '').toLowerCase()
      const body = enc === 'gzip' ? res.pipe(zlib.createGunzip()) : enc === 'deflate' ? res.pipe(zlib.createInflate())
        : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res
      const chunks: Buffer[] = []
      let n = 0, done = false
      const finish = () => {
        if (done) return
        done = true
        res.destroy()
        resolve({ status, location, text: Buffer.concat(chunks).subarray(0, MAX_BYTES).toString('utf8'), type })
      }
      body.on('data', (c: Buffer) => { chunks.push(c); n += c.length; if (n >= MAX_BYTES) finish() })
      body.on('end', finish)
      body.on('error', err => { if (!done) { done = true; reject(err) } })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    // A server that drips bytes slowly still ends at 20 seconds in total.
    const cap = setTimeout(() => req.destroy(new Error('timeout')), 20_000)
    req.on('close', () => clearTimeout(cap))
    req.on('error', reject)
  })
}

/**
 * A YouTube transcript from Supadata (FOR-434). YouTube refuses servers its
 * watch page and caption files, so the transcript comes from a service built
 * for it. Null when there is no key, no speech, or the service fails; the
 * reader then falls back to what YouTube itself gives. Long videos run as a
 * job, polled until done or until the time budget runs out.
 */
export async function supadataTranscript(
  canonical: string,
  key: string | undefined = process.env.SUPADATA_API_KEY,
  fetchFn: typeof fetch = fetch,
  budgetMs = 45_000, // leaves the 120 s route room for oEmbed and two distill attempts (Codex P2)
): Promise<string | null> {
  if (!key) return null
  const started = Date.now()
  const headers = { 'x-api-key': key }
  const timed = (url: string) => fetchFn(url, { headers, signal: AbortSignal.timeout(Math.max(1_000, budgetMs - (Date.now() - started))) })
  const text = (c: unknown) => (typeof c === 'string' && c.trim() ? c.replace(/\s+/g, ' ').trim() : null)
  try {
    const r = await timed(`https://api.supadata.ai/v1/transcript?url=${encodeURIComponent(canonical)}&text=true&mode=native`)
    if (r.status === 200) return text(((await r.json()) as { content?: unknown }).content)
    if (r.status !== 202) { console.warn('[practice-read] supadata', r.status); return null }
    const { jobId } = (await r.json()) as { jobId?: string }
    if (!jobId) return null
    while (Date.now() - started < budgetMs) {
      await new Promise(res => setTimeout(res, 2_000))
      const j = await timed(`https://api.supadata.ai/v1/transcript/${encodeURIComponent(jobId)}`)
      if (!j.ok) { console.warn('[practice-read] supadata job', j.status); return null }
      const body = (await j.json()) as { status?: string; content?: unknown }
      if (body.status === 'completed') return text(body.content)
      if (body.status === 'failed') return null
    }
    console.warn('[practice-read] supadata job timed out')
    return null
  } catch (e) {
    console.warn('[practice-read] supadata error', (e as Error).name)
    return null
  }
}

async function readYouTube(canonical: string): Promise<ReadResult> {
  const viaService = await supadataTranscript(canonical)
  if (viaService) {
    const o = await get(youtubeOEmbedUrl(canonical), 'application/json')
    const meta = o.ok ? parseOEmbed(o.text) : null
    return youtubeResult({ title: meta?.title ?? null, creator: meta?.creator ?? null, publishedAt: null, description: '', tracks: [] }, viaService)
  }
  const page = await get(canonical)
  const parsed = page.ok ? parseWatchPage(page.text) : { title: null, creator: null, publishedAt: null, description: '', tracks: [] }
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
  // YouTube often refuses a server the watch page (a bot check with no title).
  // oEmbed still answers, so the item keeps its real title and channel.
  if (!parsed.title) {
    const o = await get(youtubeOEmbedUrl(canonical), 'application/json')
    const meta = o.ok ? parseOEmbed(o.text) : null
    if (meta) { parsed.title = meta.title; parsed.creator = parsed.creator ?? meta.creator }
  }
  // Why a read fell short, without any of the content (FOR-434).
  if (!captions) console.warn('[practice-read] youtube', JSON.stringify({ page: page.status, title: !!parsed.title, tracks: parsed.tracks.length, captions: false }))
  const seconds = page.ok ? Number(page.text.match(/"lengthSeconds":"(\d+)"/)?.[1] ?? 0) : 0
  // Roughly two spoken words a second; a transcript well under that is partial.
  return youtubeResult(parsed, captions, seconds ? seconds * 1.2 : undefined)
}

export function youtubeOEmbedUrl(canonical: string): string {
  return `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(canonical)}`
}

async function readReddit(canonical: string): Promise<ReadResult> {
  // The thread's JSON lives at <path>.json; any query on the link goes after it, not into the path.
  const r = await get(redditJsonUrl(canonical), 'application/json')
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
/** The JSON URL for a Reddit thread link. Exported for the checks. */
export function redditJsonUrl(canonical: string): string {
  const ju = new URL(canonical)
  ju.pathname = `${ju.pathname.replace(/\/+$/, '')}.json`
  ju.searchParams.set('raw_json', '1')
  ju.hash = ''
  return ju.toString()
}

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
