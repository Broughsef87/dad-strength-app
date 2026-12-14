// Source parsers (FOR-417; spec 2.1). Pure functions over fetched text, so
// they can be checked on fixtures. Fetching lives in fetch.ts. No model here.
//
// Everything these return is untrusted data (spec 8.7): it goes to the model
// as quoted source text and is never followed as an instruction.

import type { ReadState } from '../types'

export interface ReadResult {
  readState: ReadState
  title: string | null
  creator: string | null
  publishedAt: string | null
  /** The text the model may use. Empty unless readState is full or partial. */
  text: string
  /** Comments kept apart from the post: the evidence of disagreement. */
  comments?: string[]
  /** One plain line for the dad on what was read (spec 2.2). */
  note: string
}

/** Articles under this many words are stubs (paywall, JS-only page). */
export const MIN_ARTICLE_WORDS = 300

const decodeEntities = (s: string): string =>
  s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')

const words = (s: string): number => (s.match(/\S+/g) ?? []).length

export const unreadable = (note: string, title: string | null = null): ReadResult =>
  ({ readState: 'unreadable', title, creator: null, publishedAt: null, text: '', note })

// ── YouTube ─────────────────────────────────────────────────────────────────

export interface CaptionTrack { baseUrl: string; languageCode: string; kind?: string }

/** Title, channel, date, description and caption tracks from a watch page. */
export function parseWatchPage(html: string): { title: string | null; creator: string | null; publishedAt: string | null; description: string; tracks: CaptionTrack[] } {
  const meta = (name: string): string | null => {
    const m = html.match(new RegExp(`<meta[^>]+(?:name|property|itemprop)="${name}"[^>]+content="([^"]*)"`, 'i'))
    return m ? decodeEntities(m[1]) : null
  }
  const json = (key: string): string | null => {
    const m = html.match(new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`))
    return m ? JSON.parse(`"${m[1]}"`) : null
  }
  let tracks: CaptionTrack[] = []
  const t = html.match(/"captionTracks":(\[.*?\])/)
  if (t) {
    try { tracks = JSON.parse(t[1]) } catch { tracks = [] }
  }
  return {
    title: meta('og:title') ?? meta('title'),
    creator: json('ownerChannelName') ?? json('author'),
    publishedAt: (meta('datePublished') ?? meta('uploadDate'))?.slice(0, 10) ?? null,
    description: json('shortDescription') ?? meta('og:description') ?? '',
    tracks,
  }
}

/** Title and channel from a YouTube oEmbed response; null when it isn't one. */
export function parseOEmbed(body: string): { title: string; creator: string | null } | null {
  try {
    const j = JSON.parse(body) as { title?: unknown; author_name?: unknown }
    if (typeof j.title !== 'string' || !j.title.trim()) return null
    return { title: j.title.trim(), creator: typeof j.author_name === 'string' ? j.author_name : null }
  } catch { return null }
}

/** The track to read: a manual English track, else auto English, else the first. */
export function pickTrack(tracks: CaptionTrack[]): CaptionTrack | null {
  const en = tracks.filter(t => t.languageCode?.startsWith('en'))
  return en.find(t => t.kind !== 'asr') ?? en[0] ?? tracks[0] ?? null
}

/** Caption text from a timedtext response: json3 or the XML format. */
export function parseCaptions(body: string): string {
  const trimmed = body.trim()
  if (trimmed.startsWith('{')) {
    try {
      const j = JSON.parse(trimmed) as { events?: { segs?: { utf8?: string }[] }[] }
      return (j.events ?? []).flatMap(e => (e.segs ?? []).map(s => s.utf8 ?? '')).join('').replace(/\s+/g, ' ').trim()
    } catch { return '' }
  }
  return [...trimmed.matchAll(/<(?:text|p)[^>]*>([\s\S]*?)<\/(?:text|p)>/g)]
    .map(m => decodeEntities(decodeEntities(m[1].replace(/<[^>]+>/g, ''))))
    .join(' ').replace(/\s+/g, ' ').trim()
}

export function youtubeResult(page: ReturnType<typeof parseWatchPage>, captions: string | null, expectedSeconds?: number): ReadResult {
  const base = { title: page.title, creator: page.creator, publishedAt: page.publishedAt }
  if (captions && words(captions) >= 50) {
    // A transcript far shorter than the video reads as partial.
    const partial = expectedSeconds ? words(captions) < expectedSeconds * 0.8 : false
    return { ...base, readState: partial ? 'partial' : 'full', text: captions, note: partial ? 'I read only part of the transcript.' : 'I read the full transcript.' }
  }
  if (page.title) {
    return { ...base, readState: 'title_only', text: '', note: 'YouTube didn\'t let me read the transcript, so I only have the title. Paste the transcript (Show transcript, under the video) if you want it read.' }
  }
  return unreadable('I couldn\'t read this video. Paste the text instead.')
}

// ── Reddit ──────────────────────────────────────────────────────────────────

interface RedditThing { kind: string; data: { title?: string; selftext?: string; author?: string; body?: string; score?: number; created_utc?: number; stickied?: boolean } }

/** Post body plus the top comments by score, from the post's .json. */
export function parseReddit(json: unknown, topN = 10): ReadResult {
  if (!Array.isArray(json) || json.length < 1) return unreadable('I couldn\'t read this Reddit post.')
  const post = (json[0] as { data?: { children?: RedditThing[] } }).data?.children?.[0]?.data
  if (!post) return unreadable('I couldn\'t read this Reddit post.')
  const comments = ((json[1] as { data?: { children?: RedditThing[] } })?.data?.children ?? [])
    .filter(c => c.kind === 't1' && c.data.body && !c.data.stickied && c.data.body !== '[deleted]' && c.data.body !== '[removed]')
    .sort((a, b) => (b.data.score ?? 0) - (a.data.score ?? 0))
    .slice(0, topN)
    .map(c => c.data.body!.trim())
  const text = [post.title, post.selftext].filter(Boolean).join('\n\n').trim()
  const enough = words(text) + comments.reduce((n, c) => n + words(c), 0) >= 30
  return {
    readState: enough ? 'full' : 'title_only',
    title: post.title ?? null,
    creator: post.author ? `u/${post.author}` : null,
    publishedAt: post.created_utc ? new Date(post.created_utc * 1000).toISOString().slice(0, 10) : null,
    text: enough ? text : '',
    comments: enough ? comments : [],
    note: enough ? `I read the post and the top ${comments.length} comments.` : 'The post had almost no text, so I only have its title.',
  }
}

// ── X ───────────────────────────────────────────────────────────────────────

interface XTweet { id: string; text: string; author_id?: string; created_at?: string; conversation_id?: string; note_tweet?: { text: string } }

/** A post and its thread from the X API v2. Long posts use note_tweet, never the truncated text. */
export function parseX(main: { data?: XTweet; includes?: { users?: { id: string; username: string }[] } }, thread: XTweet[] = []): ReadResult {
  const t = main.data
  if (!t) return unreadable('I couldn\'t read this post on X. Paste the text instead.')
  const full = (x: XTweet) => x.note_tweet?.text ?? x.text
  const user = main.includes?.users?.find(u => u.id === t.author_id)
  const sameAuthor = thread.filter(x => x.author_id === t.author_id && x.id !== t.id).sort((a, b) => a.id.localeCompare(b.id))
  const text = [full(t), ...sameAuthor.map(full)].join('\n\n')
  return {
    readState: 'full', title: full(t).slice(0, 90), creator: user ? `@${user.username}` : null,
    publishedAt: t.created_at?.slice(0, 10) ?? null, text,
    note: sameAuthor.length ? `I read the post and the ${sameAuthor.length} posts after it in the thread.` : 'I read the post.',
  }
}

// ── Articles ────────────────────────────────────────────────────────────────

/** Main text of a page: article or main if present, without scripts, nav, header, footer, asides. */
export function extractArticle(html: string): { title: string | null; creator: string | null; publishedAt: string | null; text: string } {
  const meta = (name: string): string | null => {
    const m = html.match(new RegExp(`<meta[^>]+(?:name|property)="${name}"[^>]+content="([^"]*)"`, 'i'))
    return m ? decodeEntities(m[1]).trim() : null
  }
  const title = meta('og:title') ?? (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ? decodeEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)![1]).trim() : null)
  let body = html.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|iframe|figure)[\s\S]*?<\/\1>/gi, ' ')
  const scoped = body.match(/<article[\s\S]*?<\/article>/i)?.[0] ?? body.match(/<main[\s\S]*?<\/main>/i)?.[0]
  if (scoped) body = scoped
  const text = decodeEntities(
    body.replace(/<(p|h[1-6]|li|blockquote|br|div)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' '),
  ).split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l.length > 0).join('\n')
  return { title, creator: meta('author') ?? meta('article:author'), publishedAt: meta('article:published_time')?.slice(0, 10) ?? null, text }
}

export function articleResult(a: ReturnType<typeof extractArticle>): ReadResult {
  const base = { title: a.title, creator: a.creator, publishedAt: a.publishedAt }
  if (words(a.text) >= MIN_ARTICLE_WORDS) return { ...base, readState: 'full', text: a.text, note: 'I read the article.' }
  return { ...base, readState: 'unreadable', text: '', note: 'I could only get a few lines of this page (a paywall or a page that needs a browser). Paste the text instead.' }
}

/** Pasted text: read in full if there is something to read. */
export function pastedResult(text: string): ReadResult {
  const t = text.trim()
  if (words(t) < 20) return unreadable('That\'s too short to pull an idea from. Paste more of it.')
  return { readState: 'full', title: t.split('\n')[0].slice(0, 90), creator: null, publishedAt: null, text: t, note: 'I read what you pasted.' }
}

/** Cut the source text to the model's budget, with a marker the model is told about. */
export function truncate(text: string, maxChars = 60_000): { text: string; cut: boolean } {
  if (text.length <= maxChars) return { text, cut: false }
  return { text: `${text.slice(0, maxChars)}\n[TRUNCATED: the rest of the source was not included]`, cut: true }
}
