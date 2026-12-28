// Drop-in pipeline (FOR-417; spec 2-4). Code runs every step and applies every
// change. The model is called twice at most (distill, merge judge) and only
// proposes: its output is schema-checked, validated, and anything it names
// that is not in the dad's library is ignored.
import type { SupabaseClient } from '@supabase/supabase-js'
import { canonicalUrl, contentHash, sourceTypeOf } from './canonical'
import { config, type PracticeConfig } from './config'
import { counts, creatorConcentration, decide, pairKey, rootOf, shinyObjectTrap, shortlist, type MergeJudgment } from './merge'
import type { UploadedFile } from './read/file'
import { pastedResult, truncate, type ReadResult } from './read/parse'
import { canTransition } from './status'
import { isRead, type PracticeItem, type ReadState, type SourceType, type Topic } from './types'
import { ideasProblems, textProblems } from './validate'
import {
  DISTILL_SYSTEM, DistillSchema, MERGE_SYSTEM, MergeSchema, distillPrompt, mergePrompt, type Distilled,
} from './prompts'
import type { Step } from './model'

// Notes about the item itself. Relations between items (merge, overlap,
// contradiction) live on practice_item_links only: one home per fact.
export type Flag =
  | { kind: 'weak_evidence'; note: string }
  | { kind: 'hype'; note: string }
  // `on`: the day it was said, which can be later than the day the item was added.
  | { kind: 'creator_concentration'; note: string; on: string }
  | { kind: 'shiny_object'; note: string; on: string }
  // `claimed`: a retry is saving its result now (an ISO time; see CLAIM_MS).
  | { kind: 'distill_failed'; claimed?: string }
  | { kind: 'truncated' }

export type DropIn = { url: string } | { text: string } | { file: UploadedFile }

export interface DropInResult {
  status: 'added' | 'duplicate'
  itemId: string
  /** Lines for the dad, in order: what was read, then the reply. */
  lines: string[]
  merged?: { into: string; reason: string }
  /** The model distilled it. A failed distill is not charged to the dad's quota. */
  distilled: boolean
}

/** What the pipeline needs from the outside world, injectable for checks. */
export interface Deps {
  db: SupabaseClient // the dad's own client: RLS scopes every read and write
  admin: SupabaseClient // service role: only for the stored source text
  userId: string
  read: (canonical: string, type: SourceType) => Promise<ReadResult>
  /** Reads an upload; null when reading failed and trying again may work. */
  readFile?: (file: UploadedFile) => Promise<ReadResult | null>
  model: <T>(o: { userId: string; step: Step; schema: import('zod').ZodType<T>; system: string; prompt: string; check?: (out: T) => string[] }) => Promise<T | null>
  cfg?: Partial<PracticeConfig>
}

export class DropInError extends Error {
  constructor(public code: 'not_a_url' | 'empty' | 'db', message: string) { super(message) }
}

interface ItemRow {
  id: string; source_id: string; title: string | null; creator: string | null; topic: Topic | null
  secondary_topics: Topic[]; core_ideas: string[]; practice_what: string | null; status: PracticeItem['status']
  merged_into: string | null; date_added: string; flags?: { kind?: string; on?: string }[]; practice_sources: { read_state: ReadState } | null
}

const toItem = (r: ItemRow): PracticeItem => ({
  id: r.id, sourceId: r.source_id, creator: r.creator, topic: r.topic, secondaryTopics: r.secondary_topics ?? [],
  coreIdeas: r.core_ideas ?? [], practiceWhat: r.practice_what, status: r.status, mergedInto: r.merged_into,
  readState: r.practice_sources?.read_state ?? 'unreadable', dateAdded: r.date_added,
})

const ITEM_COLS = 'id, source_id, title, creator, topic, secondary_topics, core_ideas, practice_what, status, merged_into, date_added, flags, practice_sources(read_state)'

/** Code checks on a distill (spec 8.12). An empty list means it may be shown. */
export function distillProblems(d: Distilled, cfg: PracticeConfig): string[] {
  const out = ideasProblems(d.core_ideas, cfg.maxIdeas, true)
  out.push(...textProblems(d.reply))
  if (d.practice) out.push(...textProblems(`${d.practice.what} ${d.practice.when} ${d.practice.how_long}`))
  if (d.secondary_topics.includes(d.topic)) out.push('secondary topic repeats the primary')
  return out
}

/** How long a retry's claim on an item holds, in case it died before letting go. */
const CLAIM_MS = 60_000
/** A source write gives up well before its claim runs out, so a stalled one cannot land on a newer retry's text. */
const SAVE_MS = 20_000
/** The claim request's own limit. Heard back later than this, there is no longer room for both source writes. */
const CLAIM_WAIT_MS = 15_000

export async function dropIn(input: DropIn, deps: Deps): Promise<DropInResult> {
  const cfg = config(deps.cfg)
  const { db, userId } = deps

  // 1. Identify the source and dedupe (spec 1.3).
  let canonical: string | null = null
  let hash: string | null = null
  let type: SourceType
  if ('url' in input) {
    canonical = canonicalUrl(input.url)
    if (!canonical) throw new DropInError('not_a_url', 'That doesn\'t look like a link.')
    type = sourceTypeOf(canonical)
  } else if ('file' in input) {
    hash = await contentHash(new Uint8Array(input.file.bytes).buffer)
    type = input.file.kind
  } else {
    const text = input.text.trim()
    if (!text) throw new DropInError('empty', 'Nothing to add.')
    // Typed habits are keyed on the hash of "habit:<words>" (actions.ts). The
    // same words pasted here get a key that is not a bare hash, so it can equal
    // no other text's key, nor one saved before this rule.
    const h = await contentHash(text)
    hash = text.startsWith('habit:') ? `pasted:${h}` : h
    type = 'text'
  }

  // A source with an item is a duplicate. A source with no item is an earlier
  // drop that failed before its item was saved: finish it instead of refusing
  // it forever. One item per source is enforced by a unique index, so two
  // drops racing on the same source still end with one item.
  let sourceId: string
  const existing = await findSource(db, canonical, hash)
  let retryItemId: string | null = null
  let priorFlags: unknown[] = []
  if (existing) {
    const prior = await db.from('practice_items').select('id, flags').eq('source_id', existing).limit(1)
    const row = Array.isArray(prior.data) ? prior.data[0] : prior.data
    const flagged = (Array.isArray(row?.flags) ? row.flags : []) as { kind?: string; claimed?: string }[]
    const failed = flagged.find(f => f?.kind === 'distill_failed')
    // Not failed, or another retry is saving its result right now.
    if (row?.id && (!failed || (failed.claimed && Date.now() - Date.parse(failed.claimed) < CLAIM_MS))) return duplicate(db, existing)
    if (row?.id) { retryItemId = row.id; priorFlags = flagged }
    sourceId = existing
  } else {
    const ins = await db.from('practice_sources')
      .insert({ user_id: userId, canonical_url: canonical, content_hash: hash, source_type: type })
      .select('id').single()
    if (ins.error) {
      // Two drops of the same link at once: the unique index refuses the second.
      const again = ins.error.code === '23505' ? await findSource(db, canonical, hash) : null
      if (!again) throw new DropInError('db', 'Couldn\'t save that. Try again.')
      const dup = await duplicate(db, again)
      if (dup.itemId) return dup
      sourceId = again
    } else {
      sourceId = ins.data.id
    }
  }

  // 2. Read it. A failure is a read state, never a guess (spec 2.2).
  // A retry reads before it writes. An unreadable retry must leave the
  // failed item and the stored read state alone, or the next healthy retry
  // looks like a duplicate and a slower failure can mark a good read unread.
  // An upload that could not be read this time saves no item, so sending the
  // same file again finishes it.
  const read = 'url' in input ? await deps.read(canonical!, type) : 'file' in input ? await deps.readFile?.(input.file) : pastedResult(input.text)
  if (!read) throw new DropInError('db', 'Couldn\'t read that this time. Try again.')
  const cut = truncate(read.text)
  const readState: ReadState = cut.cut && read.readState === 'full' ? 'partial' : read.readState
  const note = cut.cut && read.readState === 'full' ? 'It was long, so I read the first part.' : read.note
  if (retryItemId && !isRead(readState)) {
    throw new DropInError('db', 'Couldn\'t read that this time. Try again.')
  }
  const saveRead = async () => {
    const src = await db.from('practice_sources').update({
      read_state: readState, title: read.title, creator: read.creator, published_at: read.publishedAt,
    }).eq('id', sourceId).abortSignal(AbortSignal.timeout(SAVE_MS))
    const text = isRead(readState) ? await deps.admin.from('practice_source_text').upsert({
      source_id: sourceId, user_id: userId, body: cut.text, comments: read.comments ?? [], read_note: note, truncated: cut.cut,
    }, { onConflict: 'source_id' }).abortSignal(AbortSignal.timeout(SAVE_MS)) : null
    // Nothing is final yet, so dropping the same source again finishes it.
    if (src.error || text?.error) throw new DropInError('db', 'Couldn\'t save that. Try again.')
  }
  if (!retryItemId) await saveRead()

  // 3. Distill (model), checked by code. Unread sources skip the model entirely.
  const library = await loadLibrary(db)
  const libIds = new Set(library.map(i => i.id))
  const flags: Flag[] = []
  if (cut.cut) flags.push({ kind: 'truncated' })

  let d: Distilled | null = null
  if (isRead(readState)) {
    const stack = await loadStackTitles(db)
    d = await deps.model({
      userId, step: 'distill', schema: DistillSchema, system: DISTILL_SYSTEM,
      prompt: distillPrompt({
        title: read.title, creator: read.creator, type, readNote: note, text: cut.text, comments: read.comments,
        library: library.filter(i => i.status !== 'merged' && i.coreIdeas.length).slice(0, 60)
          .map(i => ({ id: i.id, title: titleOf(i), idea: i.coreIdeas[0] })),
        stack,
      }),
      check: out => distillProblems(out, cfg),
    })
    if (!d) flags.push({ kind: 'distill_failed' })
    // A retry that failed again writes nothing: the item is already flagged,
    // and another retry may have distilled it (and saved its read) meanwhile.
    // Only the retry that clears the flag may write the source.
    if (!d && retryItemId) return { status: 'added', itemId: retryItemId, lines: replyLines(readState, note, null), distilled: false }
  }

  if (d?.weak_evidence) flags.push({ kind: 'weak_evidence', note: d.weak_evidence })
  if (d?.hype_note) flags.push({ kind: 'hype', note: d.hype_note })

  const patterns = d ? await patternFlags(db, library.filter(i => i.id !== retryItemId), { creator: read.creator, topic: d.topic, readState }, cfg) : []
  flags.push(...patterns)

  // A retry keeps its failed flag until its source is saved too (below), and
  // claims the item with it: each write lands only on the flags it last saw, so
  // one retry at a time can write the item and its source text.
  const claimedAt = Date.now()
  const claim: Flag[] = [...flags, { kind: 'distill_failed', claimed: new Date(claimedAt).toISOString() }]
  const itemRow = {
    user_id: userId, source_id: sourceId, title: read.title, creator: read.creator,
    topic: d?.topic ?? null, secondary_topics: d?.secondary_topics ?? [], core_ideas: d?.core_ideas ?? [],
    practice_what: d?.practice?.what ?? null, practice_when: d?.practice?.when ?? null, practice_how_long: d?.practice?.how_long ?? null,
    flags: retryItemId ? claim : flags,
  }
  const ifFlags = (seen: unknown[], patch: Record<string, unknown>, ms = SAVE_MS) => db.from('practice_items').update(patch)
    .eq('id', retryItemId!).eq('flags', JSON.stringify(seen)).select(ITEM_COLS).abortSignal(AbortSignal.timeout(ms)).maybeSingle()
  // Let go of the claim, so the next drop can finish it straight away. Finds nothing when a newer retry has the item.
  const letGo = () => ifFlags(claim, { flags: [...flags, { kind: 'distill_failed' }] })
  const itemIns = retryItemId
    ? await ifFlags(priorFlags, itemRow, CLAIM_WAIT_MS)
    : await db.from('practice_items').insert(itemRow).select(ITEM_COLS).single()
  if (itemIns.error) {
    // The other drop of this source saved its item first.
    if (itemIns.error.code === '23505') return duplicate(db, sourceId)
    // The claim may have landed with only its answer lost.
    if (retryItemId) await letGo()
    throw new DropInError('db', 'Couldn\'t save that. Try again.')
  }
  // Another retry claimed or finished it during the model call: it owns the source.
  if (retryItemId && !itemIns.data) return duplicate(db, sourceId)
  // The source is updated only after this retry owns the item, so a losing
  // retry cannot overwrite a successful read with unreadable.
  let saved = itemIns.data
  if (retryItemId) {
    // The answer took so long that the claim could run out during the source
    // writes, and a newer retry may already have written its own.
    if (Date.now() - claimedAt > CLAIM_WAIT_MS) {
      const free = await letGo()
      if (!free.error && !free.data) return duplicate(db, sourceId)
      throw new DropInError('db', 'Couldn\'t save that. Try again.')
    }
    try { await saveRead() } catch (e) {
      await letGo()
      throw e
    }
    const done = await ifFlags(claim, { flags })
    if (done.error) throw new DropInError('db', 'Couldn\'t save that. Try again.')
    // This claim ran out and another retry took over.
    if (!done.data) return duplicate(db, sourceId)
    saved = done.data
  }
  const item = toItem(saved as unknown as ItemRow)

  // 4. Merge (spec 4). Code shortlists, the model judges, code decides and applies.
  type Link = { other: string; kind: 'merged_into' | 'overlaps' | 'contradicts'; reason: string; confidence?: string }
  const links: Link[] = []
  if (d?.repeats_item_id && libIds.has(d.repeats_item_id)) links.push({ other: d.repeats_item_id, kind: 'overlaps', reason: 'Repeats this item; nothing new to try.' })
  let merged: DropInResult['merged']
  let ask = false
  const candidates = shortlist(item, library, cfg)
  if (candidates.length) {
    const byId = new Map(candidates.map(c => [c.id, c]))
    const out = await deps.model({
      userId, step: 'merge_judge', schema: MergeSchema, system: MERGE_SYSTEM,
      prompt: mergePrompt({ title: titleOf(item), ideas: item.coreIdeas },
        candidates.map(c => ({ id: c.id, title: titleOf(c), ideas: c.coreIdeas, practice: c.practiceWhat }))),
      check: o => o.judgments.flatMap(j => textProblems(j.reason)),
    })
    // Only judgments about a shortlisted candidate count; anything else is ignored.
    const judgments: MergeJudgment[] = (out?.judgments ?? [])
      .filter(j => byId.has(j.candidate_id))
      .map(j => ({ candidateId: j.candidate_id, verdict: j.verdict, confidence: j.confidence, reason: j.reason }))
    const outcome = decide(item, judgments, await answeredPairs(db))
    const conf = (id: string) => judgments.find(j => j.candidateId === id)?.confidence
    for (const c of outcome.contradictions) links.push({ other: c.otherId, kind: 'contradicts', reason: c.reason, confidence: conf(c.otherId) })

    const dec = outcome.decision
    if (dec.action === 'merge' && canTransition(item.status, 'merged', 'system', readState).ok) {
      // Only while it still has the status judged above: the dad may have
      // dropped or started it during the model call.
      const { data: filed, error } = await db.from('practice_items').update({ status: 'merged', merged_into: dec.into })
        .eq('id', item.id).eq('status', item.status).select('id').maybeSingle()
      if (!error && filed) {
        merged = { into: dec.into, reason: dec.reason }
        links.push({ other: dec.into, kind: 'merged_into', reason: dec.reason, confidence: 'high' })
      }
    } else if (dec.action === 'ask') {
      ask = true
      links.push({ other: dec.into, kind: 'overlaps', reason: dec.reason, confidence: conf(dec.into) })
    }
  }
  // One link per pair (unique index); the strongest relation wins: merge, contradiction, overlap.
  const order = { merged_into: 0, contradicts: 1, overlaps: 2 } as const
  const seen = new Set<string>()
  const rows = links.sort((a, b) => order[a.kind] - order[b.kind]).filter(l => !seen.has(l.other) && seen.add(l.other))
    .map(l => ({ user_id: userId, item_id: item.id, other_item_id: l.other, kind: l.kind, reason: l.reason, confidence: l.confidence ?? null }))
  if (rows.length) await db.from('practice_item_links').insert(rows)

  // Counted from the merge links each time, never stored: one home per fact.
  const now = merged ? [...library.filter(i => i.id !== item.id), { ...item, status: 'merged' as const, mergedInto: merged.into }] : []
  const sources = merged ? counts(rootOf(item.id, new Map(now.map(i => [i.id, i]))), now).sources : undefined
  return { status: 'added', itemId: item.id, lines: replyLines(readState, note, d, { merged, ask, contradicts: rows.some(r => r.kind === 'contradicts'), sources, notes: patterns.map(f => f.note) }), merged, distilled: !!d }
}

/** What the dad reads after a drop-in. Code-built where the model failed or was not called. */
export function replyLines(rs: ReadState, note: string, d: Distilled | null, rel: { merged?: DropInResult['merged']; ask?: boolean; contradicts?: boolean; sources?: number; notes?: string[] } = {}): string[] {
  const lines: string[] = []
  if (rs !== 'full') lines.push(note)
  if (!isRead(rs)) {
    lines.push('Saved to your library. I won\'t summarize what I couldn\'t read.')
    return lines
  }
  if (!d) {
    lines.push('Saved to your library. I couldn\'t summarize it right now.')
    return lines
  }
  lines.push(d.reply)
  if (rel.merged) lines.push(`This is close to something already in your library, so I filed it there.${(rel.sources ?? 0) > 1 ? ` That idea now has ${rel.sources} sources.` : ''}`)
  else if (rel.ask) lines.push('It looks similar to something in your library. Check it to merge or keep it separate.')
  if (rel.contradicts) lines.push('It disagrees with something in your library. Below, say which one you keep.')
  lines.push(...(rel.notes ?? []))
  return lines
}

const titleOf = (i: PracticeItem & { title?: string | null }): string => (i as { title?: string | null }).title ?? i.coreIdeas[0] ?? 'Untitled'

async function findSource(db: SupabaseClient, canonical: string | null, hash: string | null): Promise<string | null> {
  const q = db.from('practice_sources').select('id').limit(1)
  const { data } = canonical ? await q.eq('canonical_url', canonical) : await q.eq('content_hash', hash!)
  return data?.[0]?.id ?? null
}

async function duplicate(db: SupabaseClient, sourceId: string): Promise<DropInResult> {
  const { data } = await db.from('practice_items').select('id').eq('source_id', sourceId).limit(1)
  return { status: 'duplicate', itemId: data?.[0]?.id ?? '', lines: ['That one is already in your library.'], distilled: false }
}

type LibraryItem = PracticeItem & { title: string | null; flags: { kind?: string; on?: string }[] }

/**
 * Patterns across his library that this source is part of (spec 4.6): most of
 * it from one creator, or collecting more than practicing. Each is said once a
 * week, on the item that showed it.
 */
async function patternFlags(
  db: SupabaseClient, library: LibraryItem[], src: { creator: string | null; topic: Topic; readState: ReadState }, cfg: PracticeConfig, now = new Date(),
): Promise<Extract<Flag, { kind: 'creator_concentration' | 'shiny_object' }>[]> {
  const week = new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10)
  const said = (kind: Flag['kind']) => library.some(i => i.flags.some(f => f.kind === kind && (f.on ?? i.dateAdded) > week))
  const on = now.toISOString().slice(0, 10)
  const all: PracticeItem[] = [...library, {
    id: 'new', sourceId: 'new', creator: src.creator, topic: src.topic, secondaryTopics: [], coreIdeas: [], practiceWhat: null,
    status: 'inbox', mergedInto: null, readState: src.readState, dateAdded: now.toISOString().slice(0, 10),
  }]
  const out: Extract<Flag, { kind: 'creator_concentration' | 'shiny_object' }>[] = []
  if (src.creator && !said('creator_concentration')) {
    const c = creatorConcentration(all, cfg, src.creator)
    if (c) out.push({ kind: 'creator_concentration', on, note: `${c.why} come from ${src.creator}. That's one voice. Look for one that disagrees.` })
  }
  if (!said('shiny_object')) {
    const { data, error } = await db.from('practice_checkins').select('kind, created_at').in('kind', ['habit_done', 'status_change'])
      .gte('created_at', new Date(now.getTime() - cfg.shinyWindowDays * 86_400_000).toISOString()).limit(1)
    const acts = ((data ?? []) as { kind: string; created_at: string }[]).map(r => ({ kind: r.kind, createdAt: r.created_at }))
    if (!error && shinyObjectTrap(all, acts, now, cfg)) out.push({ kind: 'shiny_object', on, note: 'You\'re collecting more than you\'re practicing. Try one idea you already have before adding another source.' })
  }
  return out
}

async function loadLibrary(db: SupabaseClient): Promise<LibraryItem[]> {
  const { data } = await db.from('practice_items').select(ITEM_COLS).order('created_at', { ascending: false }).limit(300)
  return ((data ?? []) as unknown as ItemRow[]).map(r => ({ ...toItem(r), title: r.title, flags: r.flags ?? [] }))
}

async function loadStackTitles(db: SupabaseClient): Promise<string[]> {
  const { data } = await db.from('practice_stack').select('practice_practices(title)').is('removed_at', null)
  return ((data ?? []) as unknown as { practice_practices: { title: string } | null }[])
    .map(r => r.practice_practices?.title).filter((t): t is string => !!t)
}

/** Contradictions the dad already answered (spec 4.4): never flagged again. */
async function answeredPairs(db: SupabaseClient): Promise<Set<string>> {
  const { data } = await db.from('practice_item_links').select('item_id, other_item_id')
    .eq('kind', 'contradicts').not('dad_resolution', 'is', null)
  return new Set((data ?? []).map((r: { item_id: string; other_item_id: string }) => pairKey(r.item_id, r.other_item_id)))
}
