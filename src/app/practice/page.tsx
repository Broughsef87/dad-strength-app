'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import NextLink from 'next/link'
import BottomNav from '../../components/BottomNav'
import AddHabit from '../../components/AddHabit'
import PremiumGate from '../../components/PremiumGate'
import { createClient } from '../../utils/supabase/client'
import { SLOTS, SLOT_LABEL, STATUSES, TOPICS, type Slot, type Status, type Topic } from '../../lib/practice/types'
import { localDate } from '../../lib/practice/schedule'
import { nowSlot } from '../../lib/today'
import { PRACTICE_DEFAULTS } from '../../lib/practice/config'

const { stackCap: CAP, trialDays: TRIAL } = PRACTICE_DEFAULTS

// DAILY PRACTICE (FOR-418 library, FOR-420 stack, FOR-421 plan and review).
// The page reads with the dad's own session (RLS) and changes things only
// through /api/practice/*, where the plain-code rules run. No model here.

interface Item {
  id: string; title: string | null; creator: string | null; topic: Topic | null; secondary_topics: Topic[]
  core_ideas: string[]; practice_what: string | null; practice_when: string | null; practice_how_long: string | null
  status: Status; merged_into: string | null; flags: { kind: string; note?: string }[]; date_added: string
  practice_sources: { read_state: string; canonical_url: string | null; source_type: string } | null
}
interface Link { item_id: string; other_item_id: string; kind: 'merged_into' | 'overlaps' | 'contradicts'; reason: string | null; dad_resolution: string | null }
interface Habit { id: string; practice_id: string; slot: Slot; practice_practices: { title: string; what: string; when: string | null; how_long: string | null; status: string } | null }
interface Plan { local_date: string; lines: string[] }
interface Review { id: string; week_start: string; added: unknown; question: string | null; answer: string | null }

// practice_reviews.added is jsonb: the review line as a string, or a list of lines.
const addedText = (a: unknown): string | null =>
  typeof a === 'string' ? a : Array.isArray(a) ? a.filter(x => typeof x === 'string').join(' ') || null : null

type Filter<T> = T | 'all'

async function post(path: string, body: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) }
  } catch {
    return { ok: false, status: 0, data: { error: 'No connection. Nothing was changed.' } }
  }
}

// Topic colour is grouping, never status (design rule 08): eight topics share
// the six quiet category axes, each a word on its own 10% tint.
const TOPIC_CHIP: Record<string, string> = {
  training: 'text-category-condition bg-category-condition/10',
  learning: 'text-category-pull bg-category-pull/10',
  reading: 'text-category-pull bg-category-pull/10',
  mindset: 'text-category-pull bg-category-pull/10',
  faith: 'text-category-legs bg-category-legs/10',
  family: 'text-category-push bg-category-push/10',
  discipline: 'text-category-core bg-category-core/10',
  business: 'text-category-general bg-category-general/10',
}

export default function PracticePage() {
  const [loading, setLoading] = useState(true)
  const [readFailed, setReadFailed] = useState(false)
  const [items, setItems] = useState<Item[]>([])
  const [links, setLinks] = useState<Link[]>([])
  const [stack, setStack] = useState<Habit[]>([])
  const [plan, setPlan] = useState<Plan | null>(null)
  const [review, setReview] = useState<Review | null>(null)

  const [status, setStatus] = useState<Filter<Status>>('inbox')
  const [topic, setTopic] = useState<Filter<Topic>>('all')

  const [drop, setDrop] = useState('')
  const [adding, setAdding] = useState(false)
  const [dropLines, setDropLines] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ id: string; text: string; danger?: boolean } | null>(null)
  const [swap, setSwap] = useState<{ itemId: string; slot: Slot; out: { practiceId: string; title: string } } | null>(null)
  // The card whose "when" picker is open: the slot only matters once he tries it.
  const [picking, setPicking] = useState<string | null>(null)
  // Page-level toast, so a dropped card that leaves the list can still be undone.
  const [toast, setToast] = useState<{ text: string; undoId?: string } | null>(null)
  const [answer, setAnswer] = useState('')
  // FOR-455: new ideas by default, everything else behind "all ideas"; one
  // card's ··· menu and one card's full notes open at a time.
  const [showAll, setShowAll] = useState(false)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [notesOpen, setNotesOpen] = useState<string | null>(null)
  const [reviewing, setReviewing] = useState(false)

  const load = useCallback(async () => {
    setReadFailed(false)
    try {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      const { data: profile } = await supabase.from('practice_profile').select('tz').maybeSingle()
      const tz = (profile as { tz?: string } | null)?.tz || Intl.DateTimeFormat().resolvedOptions().timeZone
      const [it, ln, st, pl, rv] = await Promise.all([
        supabase.from('practice_items').select('id, title, creator, topic, secondary_topics, core_ideas, practice_what, practice_when, practice_how_long, status, merged_into, flags, date_added, practice_sources(read_state, canonical_url, source_type)').order('created_at', { ascending: false }).limit(500),
        supabase.from('practice_item_links').select('item_id, other_item_id, kind, reason, dad_resolution'),
        supabase.from('practice_stack').select('id, practice_id, slot, practice_practices(title, what, when, how_long, status)').is('removed_at', null).order('position'),
        supabase.from('practice_plans').select('local_date, lines').eq('local_date', localDate(new Date(), tz)).maybeSingle(),
        supabase.from('practice_reviews').select('id, week_start, added, question, answer').order('week_start', { ascending: false }).limit(1).maybeSingle(),
      ])
      if (it.error || st.error) { setReadFailed(true); return }
      setItems((it.data ?? []) as unknown as Item[])
      setLinks((ln.data ?? []) as Link[])
      setStack((st.data ?? []) as unknown as Habit[])
      setPlan((pl.data as Plan | null) ?? null)
      setReview((rv.data as Review | null) ?? null)
    } catch {
      setReadFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const byId = useMemo(() => new Map(items.map(i => [i.id, i])), [items])
  const shown = items.filter(i => (status === 'all' || i.status === status) && (topic === 'all' || i.topic === topic || i.secondary_topics?.includes(topic)))
  const counts = useMemo(() => Object.fromEntries(STATUSES.map(s => [s, items.filter(i => i.status === s).length])) as Record<Status, number>, [items])

  const addSource = async () => {
    const v = drop.trim()
    if (!v || adding) return
    setAdding(true)
    setDropLines([])
    const isUrl = /^https?:\/\/\S+$/i.test(v)
    const r = await post('/api/practice/drop-in', isUrl ? { url: v } : { text: v })
    setAdding(false)
    if (!r.ok) { setDropLines([String(r.data.error ?? 'Couldn\'t add that. Try again.')]); return }
    setDrop('')
    setDropLines((r.data.lines as string[]) ?? [])
    setStatus('inbox')
    await load()
  }

  const act = async (key: string, body: Record<string, unknown>) => {
    setBusy(key)
    setNotice(null)
    const r = await post('/api/practice/action', body)
    setBusy(null)
    if (r.data.code === 'swap_required' && body.action === 'try') {
      setSwap({ itemId: String(body.id), slot: body.slot as Slot, out: r.data.suggestOut as { practiceId: string; title: string } })
      return false
    }
    setNotice({ id: key, text: String(r.data.message ?? r.data.error ?? 'Saved.'), danger: !r.ok })
    if (r.ok) { setSwap(null); setPicking(null); await load() }
    return r.ok
  }

  // Undo only for an inbox card: undoing a habit's drop could not put back its
  // stack slot and schedule, so a habit's drop says where to find it instead.
  const dropItem = async (key: string, id: string, from: Status) => {
    if (!(await act(key, { action: 'status', id, to: 'dropped' }))) return
    setToast(from === 'inbox'
      ? { text: 'Dropped.', undoId: id }
      : { text: 'Dropped and taken out of your stack. It stays under dropped if you want it back.' })
  }
  const undoDrop = async (id: string) => {
    // A stale toast must not pull back a card he has since restored or started.
    if (items.find(x => x.id === id)?.status !== 'dropped') { setToast(null); return }
    if (await act(`item:${id}`, { action: 'status', id, to: 'inbox' })) setToast(null)
    else setToast({ text: 'Undo didn\'t go through. Try again.', undoId: id })
  }
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 8000)
    return () => clearTimeout(t)
  }, [toast])

  const linkFor = (id: string, kind: Link['kind']) => links.find(l => l.kind === kind && (l.item_id === id || l.other_item_id === id) && !l.dad_resolution)
  const otherOf = (l: Link, id: string) => byId.get(l.item_id === id ? l.other_item_id : l.item_id)
  const nameOf = (i: Item | undefined) => i?.title ?? i?.core_ideas[0] ?? 'an item'

  // Similar pairs waiting on him (FOR-455, Loupe H1): one prompt for all of
  // them instead of a box on every card. The newer card is the one filed first.
  const similar = links.filter(l => l.kind === 'overlaps' && !l.dad_resolution && byId.get(l.item_id)?.status === 'inbox' && byId.get(l.other_item_id))
  const tryLabel = `Try for ${TRIAL} days · ${stack.length} of ${CAP}`
  const startTry = async (key: string, id: string, slot: Slot, swapOut?: string) => {
    if (await act(key, swapOut ? { action: 'try', id, slot, swapOut } : { action: 'try', id, slot })) {
      setToast({ text: `In your stack. We'll ask on day ${TRIAL} whether to keep it.` })
    }
  }

  return (
    <div className="min-h-screen bg-background pb-nav">
      <div className="max-w-md mx-auto px-4 pt-6 space-y-4">
        <header>
          <p className="eyebrow-mono">daily practice</p>
          <h1 className="text-2xl lowercase mt-1">manage habits</h1>
          <p className="text-[12px] text-muted-foreground">Drop in what you read or watch. Try one idea at a time. Tick your habits on the Today list at home.</p>
        </header>

        <PremiumGate feature="Daily Practice: learning library and habit stack">
          {loading && <div className="tile h-24" aria-busy="true" />}
          {!loading && readFailed && (
            <div className="status-msg danger text-[12px]">Could not load your practice. Nothing has been changed.</div>
          )}
          {!loading && !readFailed && (
            <div className="space-y-4">
              {/* The note the server wrote at 6:30 (FOR-421). Ticking lives on
                  the home Today list now (FOR-455): nothing here is a checkbox. */}
              {(plan || review?.question) && (
                <section className="tile p-5" aria-label="this morning's note">
                  {plan && <>
                    <p className="eyebrow-mono">this morning&apos;s note</p>
                    <ol className="mt-3 space-y-2">
                      {plan.lines.map((l, n) => <li key={n} className="text-sm leading-relaxed">{l}</li>)}
                    </ol>
                  </>}
                  {review?.question && (
                    <div className={`row-recessed p-3 ${plan ? 'mt-4' : ''}`}>
                      <p className="eyebrow-mono-sm eyebrow-mono">sunday review</p>
                      {addedText(review.added) && <p className="text-sm mt-1">{addedText(review.added)}</p>}
                      <p className="text-sm mt-1">{review.question}</p>
                      {review.answer ? <p className="text-[12px] text-muted-foreground mt-1">You answered: {review.answer}</p> : <>
                      <label htmlFor="review-answer" className="sr-only">your answer</label>
                      <textarea id="review-answer" value={answer} onChange={e => setAnswer(e.target.value)} rows={2} maxLength={1000}
                        className="w-full mt-2 row-recessed p-3 text-sm resize-y focus:outline-none" />
                      <button type="button" className="pill-quiet text-xs px-4 min-h-12 mt-2 disabled:text-muted-foreground" disabled={busy !== null || !answer.trim()}
                        onClick={async () => { await act('review', { action: 'answer', reviewId: review.id, answer }); setAnswer('') }}>answer</button>
                      </>}
                      {notice?.id === 'review' && <p className={`text-xs mt-2 ${notice.danger ? 'text-status-danger-ink' : 'text-muted-foreground'}`}>{notice.text}</p>}
                    </div>
                  )}
                </section>
              )}

              {/* The stack: at most 5 (FOR-420). */}
              <section className="tile p-5" aria-label="habit stack">
                <div className="flex items-baseline justify-between">
                  <p className="eyebrow-mono">your stack</p>
                  <p className="data-mono"><b>{stack.length}</b> of {CAP}</p>
                </div>
                <div className="led-bar mt-3" role="img" aria-label={`${stack.length} of ${CAP} habits`}>
                  {Array.from({ length: CAP }, (_, n) => n).map(n => <span key={n} className={`led-cell${n < stack.length ? ' lit' : ''}`} />)}
                </div>
                <NextLink href="/month" className="mt-2 min-h-12 inline-flex items-center text-sm lowercase text-foreground">see the month ›</NextLink>
                {stack.length === 0 && <p className="text-sm text-muted-foreground mt-2">Empty. Add a habit, or pick a new idea below and press try.</p>}
                <ul className="mt-3 space-y-2">
                  {stack.map(h => (
                    <li key={h.id} className="row-recessed p-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="eyebrow-mono-sm eyebrow-mono">{SLOT_LABEL[h.slot]}</p>
                        {(h.practice_practices?.status ?? 'trying') === 'trying' ? <span className="chip-live chip-live-sm">trying</span> : <span className="eyebrow-mono-sm eyebrow-mono">{h.practice_practices?.status}</span>}
                      </div>
                      <p className="text-sm font-medium mt-0.5">{h.practice_practices?.title}</p>
                      <p className="text-[12px] text-muted-foreground">
                        {[h.practice_practices?.what === h.practice_practices?.title ? null : h.practice_practices?.what, h.practice_practices?.when, h.practice_practices?.how_long].filter(Boolean).join(' · ')}
                      </p>
                      <div className="flex gap-2 mt-2">
                        <button type="button" className="pill-quiet text-xs px-4 min-h-12" disabled={busy !== null}
                          onClick={() => act(`out:${h.practice_id}`, { action: 'remove', practiceId: h.practice_id, drop: false })}>put back in ideas</button>
                        <button type="button" className="pill-quiet text-xs px-4 min-h-12" disabled={busy !== null}
                          onClick={() => act(`out:${h.practice_id}`, { action: 'remove', practiceId: h.practice_id, drop: true })}>stop this habit</button>
                      </div>
                      {notice?.id === `out:${h.practice_id}` && <p className={`text-xs mt-2 ${notice.danger ? 'text-status-danger-ink' : 'text-muted-foreground'}`}>{notice.text}</p>}
                    </li>
                  ))}
                </ul>
                <AddHabit now={nowSlot(new Date().getHours())} onAdded={load}
                  stack={stack.map(h => ({ practiceId: h.practice_id, title: h.practice_practices?.title ?? 'habit' }))} />
              </section>

              {/* Drop-in (FOR-417). */}
              <section className="tile p-5" aria-label="add to library">
                <label htmlFor="drop" className="eyebrow-mono">add a link or paste text</label>
                <textarea id="drop" value={drop} onChange={e => setDrop(e.target.value)} rows={2} maxLength={200_000}
                  placeholder="youtube, reddit, x, an article, or the text itself"
                  className="w-full mt-2 row-recessed p-3 text-sm resize-y focus:outline-none" />
                {/* Adding a source is what this page exists for (Andrew 12-14:
                    "it needs some volt"). Full volt even while the box is empty. */}
                <button type="button" onClick={addSource} disabled={adding || !drop.trim()}
                  className="pill-volt w-full mt-3 min-h-12 text-sm lowercase">
                  {adding ? 'reading it…' : 'add'}
                </button>
                {dropLines.length > 0 && (
                  <div className="mt-3 space-y-1" aria-live="polite">
                    {dropLines.map((l, n) => <p key={n} className="text-sm leading-relaxed">{l}</p>)}
                  </div>
                )}
              </section>

              {/* The library (FOR-418). New ideas by default; every status and
                  topic one tap away under "all ideas" (FOR-455). */}
              <section aria-label="library" className="space-y-3">
                <div className="flex items-center justify-between px-1">
                  <h2 className="eyebrow-mono">{showAll ? 'all ideas' : `new ideas (${counts.inbox})`}</h2>
                  <button type="button" className="pill-quiet text-xs px-4 min-h-12" aria-expanded={showAll}
                    onClick={() => { setShowAll(v => !v); setStatus(showAll ? 'inbox' : 'all'); setTopic('all') }}>
                    {showAll ? 'new ideas only' : 'all ideas'}
                  </button>
                </div>

                {/* Andrew 12-15: the card buttons did not explain themselves (FOR-418). */}
                {!showAll && counts.inbox > 0 && (
                  <p className="text-[12px] text-muted-foreground px-1 leading-relaxed" data-check="inbox-explainer">
                    Each card is an idea from something you dropped in. Try it for {TRIAL} days, or open ··· to combine it, drop it, or read the full notes.
                  </p>
                )}
                {showAll && <>
                  <div className="flex flex-wrap gap-2" role="group" aria-label="status">
                    {(['all', ...STATUSES] as const).map(s => (
                      <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)}
                        className={`pill text-xs px-3 min-h-12 ${status === s ? 'bg-brand text-brand-ink' : 'pill-quiet'}`}>
                        {s}{s !== 'all' ? ` · ${counts[s]}` : ''}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-2" role="group" aria-label="topic">
                    {(['all', ...TOPICS] as const).map(t => (
                      <button key={t} type="button" aria-pressed={topic === t} onClick={() => setTopic(t)}
                        className={`pill text-[11px] px-3 min-h-11 ${topic === t ? 'bg-brand text-brand-ink' : (t === 'all' ? 'pill-quiet' : `chip-cat ${TOPIC_CHIP[t]}`)}`}>
                        {t}
                      </button>
                    ))}
                  </div>
                </>}

                {!showAll && similar.length > 0 && (
                  <div className="tile p-4" data-check="similar-review">
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-sm">{similar.length === 1 ? '1 idea looks like one you have' : `${similar.length} ideas look like ones you have`}</p>
                      <button type="button" className="pill-quiet text-xs px-4 min-h-12 shrink-0" aria-expanded={reviewing}
                        onClick={() => setReviewing(v => !v)}>{reviewing ? 'Done' : 'Review'}</button>
                    </div>
                    {reviewing && (
                      <ul className="mt-3 space-y-2">
                        {similar.map(l => {
                          const a = byId.get(l.item_id)!, b = byId.get(l.other_item_id)!
                          const key = `item:${a.id}`
                          return (
                            <li key={`${l.item_id}:${l.other_item_id}`} className="row-recessed p-3">
                              <p className="text-sm"><b className="font-medium">{nameOf(a)}</b> and <b className="font-medium">{nameOf(b)}</b></p>
                              {l.reason && <p className="text-[12px] text-muted-foreground mt-0.5">{l.reason}</p>}
                              <div className="flex flex-wrap gap-2 mt-2">
                                <button type="button" className="pill-quiet text-xs px-4 min-h-12" disabled={busy !== null}
                                  onClick={() => act(key, { action: 'status', id: a.id, to: 'merged', into: b.id })}>Combine</button>
                                <button type="button" className="pill-quiet text-xs px-4 min-h-12" disabled={busy !== null}
                                  onClick={() => act(key, { action: 'keep_both', id: a.id, other: b.id })}>They&apos;re different</button>
                              </div>
                              {notice?.id === key && <p className={`text-xs mt-2 ${notice.danger ? 'text-status-danger-ink' : 'text-muted-foreground'}`}>{notice.text}</p>}
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </div>
                )}

                {shown.length === 0 && <p className="text-sm text-muted-foreground px-1">{showAll ? 'Nothing here.' : 'No new ideas. Add a link above.'}</p>}
                {shown.map(i => {
                  const read = i.practice_sources?.read_state === 'full' || i.practice_sources?.read_state === 'partial'
                  const pair = i.status === 'inbox' ? linkFor(i.id, 'overlaps') : undefined
                  const pairOther = pair && pair.item_id === i.id ? otherOf(pair, i.id) : undefined
                  const contra = linkFor(i.id, 'contradicts')
                  const key = `item:${i.id}`
                  // Try only where there is something to try (Loupe H1): not on
                  // a merged card, not on one with no practice or not read.
                  const canTry = i.status === 'inbox' && !!i.practice_what && read
                  const canDrop = i.status === 'inbox' || i.status === 'trying' || i.status === 'kept'
                  const notes = notesOpen === i.id
                  return (
                    <article key={i.id} className="tile p-4" data-check="idea-card">
                      <div className="flex flex-wrap items-center gap-2">
                        {i.topic && <span className={`chip-cat ${TOPIC_CHIP[i.topic] ?? TOPIC_CHIP.business}`}>{i.topic}</span>}
                        {i.status === 'trying' && <span className="chip-live chip-live-sm">trying</span>}
                        {i.status !== 'inbox' && i.status !== 'trying' && <p className="eyebrow-mono-sm eyebrow-mono">{i.status}</p>}
                      </div>
                      <h3 className="text-[15px] font-medium mt-1 leading-snug">{i.title ?? 'pasted text'}</h3>
                      {i.core_ideas[0] && <p className="text-sm leading-relaxed mt-1 line-clamp-2">{i.core_ideas[0]}</p>}
                      {!read && <p className="text-[12px] text-muted-foreground mt-1">Not read, so not summarized.</p>}
                      {read && i.core_ideas.length === 0 && !i.practice_what && <p className="text-[12px] text-muted-foreground mt-1">Not summarized yet.</p>}
                      {i.practice_what && i.practice_what !== i.title && <p className="text-[12px] text-muted-foreground mt-1 line-clamp-2"><span className="text-foreground">Practice:</span> {i.practice_what}</p>}

                      <div className="flex items-center gap-2 mt-3">
                        {canTry && picking !== i.id && (
                          <button type="button" className="pill-volt flex-1 min-h-12 text-sm" disabled={busy !== null}
                            aria-label={`Try for ${TRIAL} days. ${stack.length} of ${CAP} habits in your stack.`}
                            onClick={() => { setSwap(null); setMenuFor(null); setPicking(i.id) }}>{tryLabel}</button>
                        )}
                        {i.status === 'trying' && (
                          <button type="button" className="pill-quiet flex-1 min-h-12 text-xs" disabled={busy !== null}
                            onClick={() => act(key, { action: 'status', id: i.id, to: 'kept' })}>keep it</button>
                        )}
                        {i.status === 'dropped' && (
                          <button type="button" className="pill-quiet flex-1 min-h-12 text-xs" disabled={busy !== null}
                            onClick={() => act(key, { action: 'status', id: i.id, to: 'inbox' })}>restore</button>
                        )}
                        {i.status === 'merged' && (
                          <button type="button" className="pill-quiet flex-1 min-h-12 text-xs" disabled={busy !== null}
                            onClick={() => act(key, { action: 'status', id: i.id, to: 'inbox' })}>undo combine</button>
                        )}
                        <button type="button" className="pill-quiet h-12 w-12 shrink-0 text-base ml-auto" aria-label="More" aria-expanded={menuFor === i.id}
                          onClick={() => setMenuFor(m => m === i.id ? null : i.id)}>···</button>
                      </div>

                      {menuFor === i.id && (
                        <div className="row-recessed p-2 mt-2 flex flex-col" role="menu">
                          {pairOther && (
                            <button type="button" role="menuitem" className="min-h-12 px-3 text-left text-sm" disabled={busy !== null}
                              onClick={() => { setMenuFor(null); void act(key, { action: 'status', id: i.id, to: 'merged', into: pairOther.id }) }}>Combine with {nameOf(pairOther)}</button>
                          )}
                          {canDrop && (
                            <button type="button" role="menuitem" className="min-h-12 px-3 text-left text-sm" disabled={busy !== null}
                              onClick={() => { setMenuFor(null); void dropItem(key, i.id, i.status) }}>Drop</button>
                          )}
                          <button type="button" role="menuitem" className="min-h-12 px-3 text-left text-sm"
                            onClick={() => { setMenuFor(null); setNotesOpen(n => n === i.id ? null : i.id) }}>{notes ? 'Hide notes' : 'Full notes'}</button>
                        </div>
                      )}

                      {notes && (
                        <div className="mt-3 space-y-2" data-check="full-notes">
                          {i.creator && <p className="text-[12px] text-muted-foreground">{i.creator}</p>}
                          {i.practice_what && <p className="text-sm leading-relaxed"><span className="font-medium">Practice:</span> {i.practice_what}</p>}
                          {i.core_ideas.length > 0 && (
                            <ul className="space-y-1.5">{i.core_ideas.map((idea, n) => <li key={n} className="text-sm leading-relaxed">{idea}</li>)}</ul>
                          )}
                          {(i.practice_when || i.practice_how_long) && <p className="data-mono">{[i.practice_when, i.practice_how_long].filter(Boolean).join(' · ')}</p>}
                          {i.flags?.filter(f => f.note).map((f, n) => <p key={n} className="text-[12px] text-muted-foreground">{f.note}</p>)}
                          {i.status === 'merged' && <p className="text-[12px] text-muted-foreground">Combined into {nameOf(byId.get(i.merged_into ?? ''))}.</p>}
                          {contra && <p className="text-[12px] text-muted-foreground">Disagrees with {nameOf(otherOf(contra, i.id))}. {contra.reason}</p>}
                          <p className="eyebrow-mono-sm eyebrow-mono">
                            {[i.practice_sources?.source_type, i.practice_sources?.read_state !== 'full' ? i.practice_sources?.read_state?.replace('_', ' ') : null].filter(Boolean).join(' · ')}
                          </p>
                          {i.practice_sources?.canonical_url && (
                            <a href={i.practice_sources.canonical_url} target="_blank" rel="noreferrer noopener" className="text-sm underline underline-offset-2 inline-flex min-h-12 items-center">open the source</a>
                          )}
                        </div>
                      )}

                      {picking === i.id && swap?.itemId !== i.id && (
                        <div className="row-recessed p-3 mt-3">
                          <p className="text-sm">When will you do it?</p>
                          <div className="flex flex-wrap gap-2 mt-2">
                            {SLOTS.map(sl => (
                              <button key={sl} type="button" className="pill-quiet text-xs px-4 min-h-12 capitalize" disabled={busy !== null}
                                onClick={() => startTry(key, i.id, sl)}>{SLOT_LABEL[sl]}</button>
                            ))}
                          </div>
                          <p className="text-[12px] text-muted-foreground mt-2">
                            {stack.length < CAP
                              ? `Your stack has room: ${stack.length} of ${CAP} in use.`
                              : `Your stack is full (${CAP} of ${CAP}). You'll see which habit comes out before anything changes.`}
                          </p>
                          <button type="button" className="pill-quiet text-xs px-4 min-h-12 mt-2" onClick={() => setPicking(null)}>Cancel</button>
                        </div>
                      )}
                      {swap?.itemId === i.id && (
                        <div className="row-recessed p-3 mt-3" data-check="swap-prompt">
                          <p className="text-sm">Your stack is full. Trying this takes out <b className="font-medium">{swap.out.title}</b>.</p>
                          <div className="flex gap-2 mt-2">
                            <button type="button" className="pill-volt text-xs px-4 min-h-12" disabled={busy !== null}
                              onClick={() => startTry(key, i.id, swap.slot, swap.out.practiceId)}>Swap them</button>
                            <button type="button" className="pill-quiet text-xs px-4 min-h-12" onClick={() => { setSwap(null); setPicking(null) }}>Not now</button>
                          </div>
                        </div>
                      )}
                      {notice?.id === key && <p className={`text-xs mt-2 ${notice.danger ? 'text-status-danger-ink' : 'text-muted-foreground'}`}>{notice.text}</p>}
                    </article>
                  )
                })}
              </section>
            </div>
          )}
        </PremiumGate>
      </div>
      {toast && (
        <div role="status" style={{ bottom: 'calc(5rem + 16px + env(safe-area-inset-bottom))' }}
          className="fixed inset-x-0 mx-auto w-fit max-w-[calc(100%-2rem)] tile px-4 py-2 flex items-center gap-3 text-sm shadow-lg z-40">
          <span>{toast.text}</span>
          {toast.undoId && (
            <button type="button" className="pill-quiet text-xs px-4 min-h-12" disabled={busy !== null}
              onClick={() => undoDrop(toast.undoId!)}>Undo</button>
          )}
        </div>
      )}
      <BottomNav />
    </div>
  )
}
