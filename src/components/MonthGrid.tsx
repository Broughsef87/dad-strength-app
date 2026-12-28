'use client'

// The month grid (FOR-529, redrawn as a bullet journal page in FOR-544). It
// only draws what monthRows returns. Names run down the left on highlighter
// strips, a ruled line, then one column per day in ink. The paper is dotted, so
// a day with nothing on it is left blank. The days scroll under the names.

import { useLayoutEffect, useRef } from 'react'
import { SLOT_LABEL, SLOTS, type Slot } from '../lib/practice/types'
import type { Mark, MonthRow } from '../lib/month'

/** One square of the paper, in px: a day's width, and a line's height. */
export const SQUARE = 22

// The highlighter behind each name: time of day, never status.
const STRIP: Record<Slot, string> = {
  morning: 'bg-category-core/25',
  training: 'bg-category-condition/25',
  work: 'bg-category-general/20',
  evening: 'bg-category-push/25',
  night: 'bg-category-pull/25',
}
// The pen lifts a little differently each time.
const STRIP_EDGE = [
  'polygon(0 12%, 38% 5%, 100% 9%, 98.5% 50%, 100% 90%, 52% 95%, 1% 91%, 2% 48%)',
  'polygon(1.5% 7%, 60% 10%, 99% 5%, 100% 60%, 98% 94%, 40% 90%, 0 95%, 1% 55%)',
  'polygon(0 6%, 45% 11%, 98.5% 7%, 99.5% 45%, 99% 93%, 65% 96%, 2% 90%, 0 60%)',
]

// Each X is two slightly bowed strokes, so a row of them looks written.
const CROSS = [
  ['M4.2 4.6C7.6 7.9 11.9 12 15.9 15.7', 'M15.4 4C11.9 8.3 7.9 12.1 4.4 16.2'],
  ['M4.9 3.9C8 8.4 11.6 11.6 15.2 16.3', 'M16.1 4.9C12.3 7.8 8.1 12.7 3.9 15.4'],
  ['M3.8 5.2C8.3 8.1 12.2 12.5 16.2 15.1', 'M14.8 3.7C12.2 8 7.4 11.8 5 16.4'],
]
const TILT = [-5, 3, 0, 6, -2]

const WORD: Record<Mark, string> = { done: 'done', audible: 'audible', part: 'partly', open: 'not done', off: '' }

/** One mark in ink. `seed` picks which of the hand's X's it is. */
export function InkMark({ mark, seed = 0 }: { mark: Mark; seed?: number }) {
  if (mark === 'open' || mark === 'off') return <span aria-hidden data-mark={mark} className="block h-[22px] w-[22px] shrink-0" />
  const [down, up] = CROSS[seed % CROSS.length]
  return (
    <svg aria-hidden data-mark={mark} viewBox="0 0 20 20" className="block h-[22px] w-[22px] shrink-0 p-[2px] text-foreground" fill="none"
      stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      <g transform={`rotate(${TILT[seed % TILT.length]} 10 10)${mark === 'audible' ? ' translate(3.4 3.4) scale(0.66)' : ''}`}>
        <path d={up} />
        {mark !== 'part' && <path d={down} />}
      </g>
      {mark === 'audible' && <path strokeWidth={1.2} d="M11.6 1.5C6.4.6 1.6 4.4 1.5 9.8 1.4 15 5.3 18.7 10.3 18.6 15.4 18.5 18.8 14.6 18.5 9.6 18.2 4.6 14.3 1.4 9.2 1.9" />}
    </svg>
  )
}

function summary(row: MonthRow): string {
  const list = (m: Mark) => row.marks.map((x, i) => (x === m ? i + 1 : 0)).filter(Boolean).join(', ')
  const parts = (['done', 'audible', 'part'] as const).map(m => [WORD[m], list(m)]).filter(([, d]) => d).map(([w, d]) => `${w} on ${d}`)
  return `${row.label}: ${row.done} of ${row.of} days${parts.length ? `. ${parts.join('. ')}` : ''}`
}

// The names and the counts stay put while the days move, so they are paper too:
// every width here is a whole number of squares, which keeps the dots lined up.
const NAME = 'sticky left-0 z-10 w-[var(--name)] shrink-0 dot-paper border-r border-foreground/50'
const COUNT = 'sticky right-0 z-10 w-[44px] shrink-0 dot-paper'

export default function MonthGrid({ rows, dayCount, today }: {
  rows: MonthRow[]
  dayCount: number
  /** The day of the month it is now, or null when another month is showing. */
  today: number | null
}) {
  const scroller = useRef<HTMLDivElement>(null)
  // Open on this week, with today at the right edge.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const name = el.querySelector<HTMLElement>('[data-name]')?.offsetWidth ?? 0
    const shown = Math.floor((el.clientWidth - name - 2 * SQUARE) / SQUARE)
    el.scrollLeft = today === null ? 0 : Math.max(0, today - shown) * SQUARE
  }, [today, dayCount])

  let n = 0
  return (
    <div className="@container">
    <div ref={scroller} data-check="month-grid" tabIndex={0} role="region" aria-label="days of the month"
      className="paper-width overflow-x-auto overscroll-x-contain snap-x snap-proximity scroll-pl-[var(--name)] [--name:110px] @min-[280px]:[--name:132px] @min-[640px]:[--name:242px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden focus-visible:outline-2 focus-visible:outline-foreground">
      <div className="relative w-max">
        {today !== null && (
          // Today, run down the page with the highlighter.
          <span aria-hidden data-today className="absolute inset-y-0 w-[22px] rounded-[5px_3px_6px_4px] bg-brand/40"
            style={{ left: `calc(var(--name) + ${(today - 1) * SQUARE}px)` }} />
        )}
        <div className="flex h-[22px] text-[13px] leading-[22px]" aria-hidden>
          <span data-name className={NAME} />
          {Array.from({ length: dayCount }, (_, i) => i + 1).map(d => (
            <span key={d} data-day={d} className={`relative w-[22px] shrink-0 snap-start text-center ${d === today ? 'text-foreground' : 'text-muted-foreground'}`}>
              {d}
              {d === today && (
                <svg viewBox="0 0 22 22" className="absolute inset-0 h-[22px] w-[22px]" fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round">
                  <path d="M13.6 1.9C7.4.8 1.7 4.9 1.5 11 1.4 17 6.2 20.6 11.6 20.3 17.2 20 20.8 15.8 20.4 10.6 20 5.2 15.6 1.7 9.8 2.6" />
                </svg>
              )}
            </span>
          ))}
          <span className={COUNT} />
        </div>
        {SLOTS.map(slot => {
          const mine = rows.filter(r => r.slot === slot)
          if (mine.length === 0) return null
          return (
            <section key={slot} aria-label={SLOT_LABEL[slot]}>
              <ul>
                {mine.map((r, k) => {
                  const line = n++
                  // A blank line of paper between groups, ruled like the rest.
                  const gap = k === 0 ? 'pt-[22px]' : ''
                  return (
                    <li key={r.key} className="flex" data-row={r.key}>
                      <span className={`${NAME} ${gap} pr-[6px]`}>
                        <span className={`block px-1.5 ${STRIP[slot]}`} style={{ clipPath: STRIP_EDGE[line % STRIP_EDGE.length] }}>
                          <span className="line-clamp-2 break-words text-[13px] leading-[22px] text-foreground" title={r.label}>{r.label}</span>
                        </span>
                      </span>
                      <span className={`relative flex shrink-0 ${gap}`} role="img" aria-label={summary(r)}>
                        {r.marks.map((m, i) => <InkMark key={i} mark={m} seed={line * 7 + i * 4 + (i >> 2)} />)}
                      </span>
                      <span className={`${COUNT} ${gap} text-right text-[12px] leading-[22px] text-muted-foreground`} aria-hidden>{r.done}/{r.of}</span>
                    </li>
                  )
                })}
              </ul>
            </section>
          )
        })}
      </div>
    </div>
    </div>
  )
}
