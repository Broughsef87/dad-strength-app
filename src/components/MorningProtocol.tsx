'use client'

import React, { useState, useEffect, useRef } from 'react'
import { Check, ChevronDown, ChevronUp } from 'lucide-react'
import AmbientAudioPlayer from './AmbientAudioPlayer'
import { createClient } from '../utils/supabase/client'
import { localDay, localDayBefore, localDayWithCutoff } from '../utils/day'
import { patchCheckin, usePaintGate, type CheckinPatch } from '../lib/checkins'
import { FIXED_MORNING, GRATITUDE_PILLAR, gratitudeDone, type MorningPlan } from '../lib/morning'

// THE MORNING IS THREE FIXED BLOCKS (FOR-463, Andrew 2026-12-16): prayer,
// meditation and gratitude, 5 to 10 minutes each. No model writes it any more
// and nothing asks how he slept first. The blocks are rows in the Today card's
// Morning group; his morning-slot habits follow them as their own rows.

// A tag names the path its writer owns.
type SpiritTag = 'protocol' | 'tick' | 'gratitude'

// What each failed write is called on screen. Record<> rather than a lookup
// with a fallback, so tsc refuses a tag with no label.
const UNSAVED_LABEL: Record<SpiritTag, string> = {
  protocol: 'Morning not saved',
  gratitude: 'Gratitude not saved',
  tick: 'That block did not save',
}
// The order they are shown in, so two failures do not swap places between renders.
const UNSAVED_ORDER: readonly SpiritTag[] = ['protocol', 'gratitude', 'tick']

type Protocol = MorningPlan

// THE RECORD IS THE ROW (FOR-231 v2). daily_checkins.spirit_state.morning is
// the morning: no cache, no mirror, no optimistic layer. A save lands, or it
// fails and says so, and Retry writes what is on the screen now.
//
// The morning's "day" runs 4am → 3:59am, so a late-night or pre-dawn tick
// doesn't land on the wrong morning.
const todayKey = () => localDayWithCutoff(4)

function Tick({ on }: { on: boolean }) {
  return on
    ? <span aria-hidden className="h-6 w-6 shrink-0 rounded-full bg-brand text-brand-ink flex items-center justify-center"><Check size={14} strokeWidth={3} /></span>
    : <span aria-hidden className="h-6 w-6 shrink-0 rounded-full border-[1.5px] border-muted-foreground" />
}

/** A countdown for a block. Local to the screen; it writes nothing. */
function BlockTimer() {
  const [left, setLeft] = useState<number | null>(null)
  useEffect(() => {
    if (left === null || left <= 0) return
    const t = setTimeout(() => setLeft((s) => (s === null ? null : s - 1)), 1000)
    return () => clearTimeout(t)
  }, [left])
  const mm = left === null ? '' : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
  return (
    <div className="flex items-center gap-2" data-check="block-timer">
      {left === null ? (
        <>
          <span className="text-[12px] text-muted-foreground">timer</span>
          {[5, 10].map((m) => (
            <button key={m} type="button" onClick={() => setLeft(m * 60)} className="btn-ghost text-xs min-h-10 px-3">{m} min</button>
          ))}
        </>
      ) : (
        <>
          <span className="stat-num text-2xl" role="timer" aria-live="off">{left > 0 ? mm : 'time'}</span>
          <button type="button" onClick={() => setLeft(null)} className="btn-ghost text-xs min-h-10 px-3">{left > 0 ? 'stop' : 'reset'}</button>
        </>
      )}
    </div>
  )
}

export default function MorningProtocol(
  { onSaved, onProgress }:
  {
    /**
     * FOR-455: the Today card counts the blocks in its tally. It reads them
     * from here, the one reader of the record. null while the record is unread
     * or failed.
     */
    onProgress?: (p: { done: number; total: number } | null) => void
    /** A write of the morning landed in the row. Siblings that read it re-read here. */
    onSaved?: () => void
  } = {},
) {
  // The blocks on screen. The fixed plan until today's entry says otherwise
  // (a day saved before the switch keeps the steps it was saved with).
  const [protocol, setProtocol] = useState<Protocol>(FIXED_MORNING)
  const [completed, setCompleted] = useState<boolean[]>(FIXED_MORNING.steps.map(() => false))
  const [expanded, setExpanded] = useState<number | null>(null)
  // Reading the record. Nothing is rendered from anywhere else.
  const [reading, setReading] = useState(true)
  /**
   * THE ROW COULD NOT BE READ. Not the same as "there is nothing in the row",
   * and it must never look the same: a write made from a screen that never
   * read the row would REPLACE an entry the row was holding (Codex v3 r2). So
   * a failed read shows that it failed, with a Retry, and takes no writes.
   */
  const [readFailed, setReadFailed] = useState(false)
  const [readNonce, setReadNonce] = useState(0)
  // ONE FAILURE SLOT PER WRITER (Codex r3 P1): each writer sets and clears
  // only its own tag, so a successful tick cannot take a failed save's Retry
  // off the screen.
  const [unsaved, setUnsaved] = useState<readonly SpiritTag[]>([])
  /**
   * A write of spirit_state is in flight. ONE AT A TIME (FOR-231 v3): while it
   * is set every writer refuses — never queues, never replays — so there are
   * never two writes of this row in flight. State for the render; a ref for
   * the handlers, because two taps inside one frame read the same stale state.
   */
  const [writing, setWritingState] = useState(false)
  const writingRef = useRef(false)
  const setWriting = (w: boolean) => { writingRef.current = w; setWritingState(w) }
  // Only the newest operation paints (FOR-231 v2, r3).
  const gate = usePaintGate()
  /**
   * THE DAY OF THE ENTRY IN THE ROW, as this screen knows it, and the row every
   * sub-path write goes to. null until the loader finds today's entry or the
   * first write makes it. Never todayKey() recomputed at write time: a block
   * loaded at 3:50 and ticked at 4:10 belongs to the day it was loaded on
   * (Codex r4). Whether the row really holds the entry is the database's
   * question: checkin_patch refuses a {morning,...} patch with no entry (CK001).
   */
  const [entryDay, setEntryDay] = useState<string | null>(null)
  // The day the screen is showing. Fixed at the read, so the first write of a
  // morning loaded at 3:50 still files under that morning.
  const [screenDay, setScreenDay] = useState<string>(() => todayKey())
  // Gratitude entries: 3 text inputs
  const [gratitude, setGratitude] = useState(['', '', ''])

  // The screen's own save failed: steps and gratitude take no sub-path writes
  // until the whole entry's Retry lands (Codex v3 r1).
  const protocolUnsaved = unsaved.includes('protocol')

  useEffect(() => {
    // The row decides what is on this screen. The 4am-cutoff day can span two
    // calendar rows, so read today and yesterday and take the entry stamped
    // with today's morning day.
    let cancelled = false
    void (async () => {
      try {
        const claim = gate.claim()
        const supabase = createClient()
        const { data: { user }, error: authError } = await supabase.auth.getUser()
        if (cancelled) return
        if (!user) { if (authError) setReadFailed(true); return }
        const { data: rows, error } = await supabase
          .from('daily_checkins')
          .select('date, spirit_state')
          .eq('user_id', user.id)
          .in('date', [localDay(), localDayBefore()])
        if (cancelled) return
        // supabase-js RETURNS a failed query rather than throwing it.
        if (error) { setReadFailed(true); return }
        if (cancelled || !gate.mayPaint(claim)) return
        const day = todayKey()
        setScreenDay(day)
        const ordered = [...(rows ?? [])].sort((a, b) => Number(b.date === day) - Number(a.date === day))
        for (const r of ordered) {
          const m = (r.spirit_state as { morning?: { date?: string; protocol?: Protocol; completed?: boolean[]; gratitude?: string[] } } | null)?.morning
          if (!m?.protocol?.steps?.length || m.date !== day) continue
          setProtocol(m.protocol)
          setCompleted(m.completed ?? new Array(m.protocol.steps.length).fill(false))
          setGratitude(m.gratitude ?? ['', '', ''])
          setEntryDay(m.date)
          break
        }
      } catch { if (!cancelled) setReadFailed(true) }
      finally { if (!cancelled) setReading(false) }
    })()
    return () => { cancelled = true }
  }, [readNonce])

  /**
   * The whole morning entry. `{morning}` is a path, so it replaces what lives
   * under it and nothing beside it. Only `generate` and the protocol's Retry
   * write it, and only when this screen has read the row and found no entry
   * for its day, or its own first write failed.
   */
  const morningEntry = (day: string, p: Protocol, c: boolean[], g: string[]) =>
    ({ date: day, protocol: p, completed: c, gratitude: g })

  /**
   * Write some fields of this day's spirit_state. They land or they do not,
   * and the screen says which. EACH CALLER NAMES THE PATHS IT OWNS, and the
   * merge happens in the database (20261003_checkin_set_path.sql).
   *
   * A REFUSAL FOR NO ENTRY IS THE PROTOCOL'S FAILURE, not this writer's: the
   * whole-entry Retry is the only write that can make one.
   */
  const patchSpirit = async (
    day: string,
    patches: CheckinPatch[],
    as: SpiritTag = 'protocol',
  ): Promise<boolean> => {
    if (writingRef.current) return false
    setUnsaved((u) => u.filter((t) => t !== as))
    setWriting(true)
    gate.claim()
    const result = await patchCheckin('spirit_state', day, patches)
    setWriting(false)
    if (result !== 'landed') {
      const tag: SpiritTag = result === 'no-entry' ? 'protocol' : as
      setUnsaved((u) => (u.includes(tag) ? u : [...u, tag]))
      return false
    }
    // Every write here carries the gratitude on screen, so a gratitude failure
    // still showing is no longer true once any of them lands (Codex v3 r4).
    setUnsaved((u) => u.filter((t) => t !== 'gratitude'))
    onSaved?.()
    return true
  }

  /**
   * THE DAY'S FIRST WRITE makes the entry: the fixed blocks, with whatever the
   * first tap or the first gratitude line set. No model, no quota, no setup
   * screen (FOR-463). It writes the whole entry because the database refuses a
   * sub-path with no entry under it. The row first: nothing on screen moves
   * until it lands.
   */
  const generate = async (c: boolean[], g: string[]) => {
    if (writingRef.current || readFailed) return
    const day = screenDay
    if (!await patchSpirit(day, [{ path: ['morning'], value: morningEntry(day, protocol, c, g) }])) return
    setEntryDay(day)
    setCompleted(c)
  }

  /**
   * THE ROW FIRST. A block that did not reach the record was never ticked on
   * the screen, so there is nothing to roll back (Blaine's ruling, 2026-10-01).
   * The tick carries the gratitude on screen too: tapping a button does not
   * blur a text field on a phone (Codex v3 r4).
   */
  const toggleStep = async (i: number) => {
    if (writingRef.current || protocolUnsaved) return
    const next = [...completed]
    next[i] = !next[i]
    if (!entryDay) return void generate(next, gratitude)
    if (!await patchSpirit(entryDay, [
      { path: ['morning', 'completed'], value: next },
      { path: ['morning', 'gratitude'], value: gratitude },
    ], 'tick')) return
    setCompleted(next)
  }

  const updateGratitude = (i: number, val: string) => {
    const next = [...gratitude]
    next[i] = val
    setGratitude(next)
  }
  /**
   * WRITTEN ONCE, WHEN THE FIELD IS LEFT. Gratitude ticks itself: the block is
   * done once at least one line is saved (FOR-463), so the write carries the
   * block's flag with the lines, in one statement.
   */
  const commitGratitude = () => {
    if (writingRef.current || protocolUnsaved) return
    const gi = protocol.steps.findIndex((s) => s.pillar === GRATITUDE_PILLAR)
    const next = [...completed]
    if (gi >= 0) next[gi] = gratitudeDone(gratitude)
    if (!entryDay) {
      // Nothing typed and nothing in the row: there is nothing to save.
      if (!gratitudeDone(gratitude)) return
      void generate(next, gratitude)
      return
    }
    void (async () => {
      if (await patchSpirit(entryDay, [
        { path: ['morning', 'completed'], value: next },
        { path: ['morning', 'gratitude'], value: gratitude },
      ], 'gratitude')) setCompleted(next)
    })()
  }

  const doneCount = completed.filter(Boolean).length
  const totalSteps = protocol.steps.length

  useEffect(() => {
    if (!onProgress) return
    onProgress(reading || readFailed ? null : { done: doneCount, total: totalSteps })
  }, [onProgress, reading, readFailed, doneCount, totalSteps])

  // RETRY WRITES THE SAME PATH THAT FAILED, read off the screen when pressed.
  const retryOf = (tag: SpiritTag) => () => {
    if (writingRef.current) return
    if (tag === 'gratitude') {
      if (protocolUnsaved) return
      commitGratitude()
      return
    }
    void (async () => {
      const day = entryDay ?? screenDay
      if (await patchSpirit(day, [{ path: ['morning'], value: morningEntry(day, protocol, completed, gratitude) }])) setEntryDay(day)
    })()
  }

  const unsavedRows = unsaved.length > 0 ? (
    UNSAVED_ORDER.filter((t) => unsaved.includes(t)).map((tag) => (
      <li key={`unsaved-${tag}`} className="my-1 rounded-kit border border-status-danger-line bg-status-danger-bg p-3 flex items-center justify-between gap-3">
        <p className="text-status-danger-ink text-xs">
          {tag === 'tick'
            ? `${UNSAVED_LABEL[tag]}. Tap it again.`
            : `${UNSAVED_LABEL[tag]}. The record did not take it. It is lost unless you retry.`}
        </p>
        {/* A failed tick has nothing to retry: the screen never moved, so
            tapping the block again IS the retry. */}
        {tag !== 'tick' && (
          <button type="button" onClick={retryOf(tag)} disabled={writing || (tag === 'gratitude' && protocolUnsaved)} className="btn-ghost text-xs shrink-0 disabled:saturate-[.15]">
            Retry
          </button>
        )}
      </li>
    ))
  ) : null

  if (reading) {
    return <li className="my-1 h-14 rounded-2xl bg-surface-2" aria-busy="true" />
  }

  // The read failed. Nothing that writes may render: a write from here would
  // replace an entry the row may hold.
  if (readFailed) {
    return (
      <li className="my-1 rounded-kit border border-status-danger-line bg-status-danger-bg p-3 flex items-center justify-between gap-3">
        <p className="text-status-danger-ink text-xs">Could not load your morning. Nothing has been changed.</p>
        <button
          type="button"
          onClick={() => { setReadFailed(false); setReading(true); setReadNonce((n) => n + 1) }}
          className="btn-ghost text-xs shrink-0"
        >
          Retry
        </button>
      </li>
    )
  }

  return (
    <>
      {unsavedRows}
      {protocol.steps.map((step, i) => {
        const isDone = !!completed[i]
        const isGratitude = step.pillar === GRATITUDE_PILLAR
        const open = expanded === i
        return (
          <li key={i} className="my-1 rounded-2xl bg-surface-2" data-check="morning-block">
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => { void toggleStep(i) }}
                disabled={writing || protocolUnsaved}
                aria-pressed={isDone}
                className="flex-1 min-w-0 min-h-12 pl-3 pr-2 py-2 flex items-center gap-3 text-left disabled:saturate-[.15]"
              >
                <Tick on={isDone} />
                <span className="flex-1 min-w-0">
                  <span className={`block text-sm leading-snug ${isDone ? 'line-through text-muted-foreground' : 'text-foreground'}`}>{step.title}</span>
                  <span className="block text-[12px] text-muted-foreground truncate">{step.minutesLabel ?? `${step.minutes} min`}</span>
                </span>
              </button>
              <button
                type="button"
                aria-expanded={open}
                aria-label={open ? `Hide ${step.title.toLowerCase()}` : `Open ${step.title.toLowerCase()}`}
                onClick={() => setExpanded(open ? null : i)}
                className="h-12 w-11 shrink-0 flex items-center justify-center text-muted-foreground"
              >
                {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>
            </div>
            {open && (
              <div className="px-3 pb-3 space-y-3">
                {step.guidance && <p className="text-[13px] text-muted-foreground leading-relaxed">{step.guidance}</p>}
                {isGratitude ? (
                  <div className="space-y-2">
                    {[0, 1, 2].map(j => (
                      <div key={j} className="flex items-center gap-2">
                        <span className="text-[12px] text-muted-foreground w-4">{j + 1}.</span>
                        <input
                          type="text"
                          value={gratitude[j]}
                          onChange={e => updateGratitude(j, e.target.value)}
                          onBlur={commitGratitude}
                          readOnly={writing || protocolUnsaved}
                          aria-label={`grateful for, line ${j + 1}`}
                          placeholder={j === 0 ? 'my family' : j === 1 ? 'my health' : 'this moment'}
                          className="flex-1 min-h-11 bg-background border border-border rounded-lg px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-brand transition-colors"
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <>
                    <BlockTimer />
                    {step.pillar === 'Meditation' && <AmbientAudioPlayer />}
                  </>
                )}
              </div>
            )}
          </li>
        )
      })}
    </>
  )
}
