'use client'

// The month grid (FOR-529), laid out like a bullet journal page (FOR-544). It
// only draws what monthRows returns. Names run down the left, each on the same
// line as its days, with the dates across the top and a blank line between
// times of day. Where the month is wider than the card, the days scroll under
// the names.

import { useLayoutEffect, useRef } from 'react'
import { SLOT_LABEL, SLOTS, type Slot } from '../lib/practice/types'
import type { Mark, MonthRow } from '../lib/month'

// The highlighter swipe behind each label: time of day, never status.
const SWIPE: Record<Slot, string> = {
  morning: 'text-category-core bg-category-core/10',
  training: 'text-category-condition bg-category-condition/10',
  work: 'text-category-general bg-category-general/10',
  evening: 'text-category-push bg-category-push/10',
  night: 'text-category-pull bg-category-pull/10',
}

const WORD: Record<Mark, string> = { done: 'done', audible: 'audible', part: 'partly', open: 'not done', off: '' }

export function MarkCell({ mark, today = false }: { mark: Mark; today?: boolean }) {
  const box = mark === 'done' ? 'bg-brand text-brand-ink'
    : mark === 'audible' || mark === 'part' ? 'border border-muted-foreground text-foreground'
    : today ? 'border border-dashed border-muted-foreground text-muted-foreground'
    : 'text-muted-foreground'
  return (
    <span aria-hidden data-mark={mark} className={`flex aspect-square w-full max-w-5 mx-auto items-center justify-center rounded-[3px] ${box}`}>
      {mark === 'open' && !today && <span className="h-[3px] w-[3px] rounded-full bg-current" />}
      {(mark === 'done' || mark === 'audible' || mark === 'part') && (
        <svg viewBox="0 0 10 10" className="h-[78%] w-[78%]" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round">
          <path d="M2 8.1 8 1.9" />
          {mark !== 'part' && <path d="M2.1 2 7.9 8" />}
        </svg>
      )}
    </span>
  )
}

function summary(row: MonthRow): string {
  const list = (m: Mark) => row.marks.map((x, i) => (x === m ? i + 1 : 0)).filter(Boolean).join(', ')
  const parts = (['done', 'audible', 'part'] as const).map(m => [WORD[m], list(m)]).filter(([, d]) => d).map(([w, d]) => `${w} on ${d}`)
  return `${row.label}: ${row.done} of ${row.of} days${parts.length ? `. ${parts.join('. ')}` : ''}`
}

// A day is 22px, so a phone shows about a week and scrolls. A card wide enough
// for the whole month at once shows it, with narrower days.
const DAY = 'w-[var(--day)] shrink-0'
// The names and the counts stay put while the days move under them.
const NAME = 'sticky left-0 z-10 flex w-[var(--name)] shrink-0 items-center bg-surface-3 pr-2'
const COUNT = 'sticky right-0 z-10 flex w-11 shrink-0 items-center justify-end bg-surface-3 font-mono text-[12px] text-foreground'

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
    const fixed = [...el.querySelectorAll<HTMLElement>('[data-fixed]')].reduce((a, x) => a + x.offsetWidth, 0)
    const day = el.querySelector<HTMLElement>('[data-day]')?.offsetWidth || 1
    const shown = Math.floor((el.clientWidth - fixed) / day)
    el.scrollLeft = today === null ? 0 : Math.max(0, today - shown) * day
  }, [today, dayCount])

  return (
    <div className="@container">
      <div ref={scroller} data-check="month-grid" tabIndex={0} role="region" aria-label="days of the month"
        className="overflow-x-auto overscroll-x-contain snap-x snap-proximity scroll-pl-[var(--name)] [--day:22px] [--name:118px] @min-[320px]:[--name:140px] @min-[640px]:[--name:148px] @min-[640px]:[--day:calc((100cqw-192px)/31)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden focus-visible:outline-2 focus-visible:outline-foreground">
        <div className="w-max min-w-full">
          <div className="flex h-6 font-mono text-[11px] leading-6" aria-hidden>
            <span data-fixed className={NAME} />
            {Array.from({ length: dayCount }, (_, i) => i + 1).map(d => (
              <span key={d} data-day={d} className={`${DAY} snap-start text-center ${d === today ? 'text-foreground font-semibold' : 'text-muted-foreground'}`}>{d}</span>
            ))}
            <span data-fixed className={`${COUNT} ml-auto`} />
          </div>
          {SLOTS.map(slot => {
            const mine = rows.filter(r => r.slot === slot)
            if (mine.length === 0) return null
            return (
              <section key={slot} className="mt-5 first-of-type:mt-1" aria-label={SLOT_LABEL[slot]}>
                <ul>
                  {mine.map(r => (
                    <li key={r.key} className="flex min-h-7 py-0.5" data-row={r.key}>
                      <span className={NAME}>
                        <span className={`w-full rounded-[3px] px-1.5 py-0.5 text-[12px] leading-4 font-medium ${SWIPE[slot]}`} title={r.label}>
                          <span className="line-clamp-2 break-words">{r.label}</span>
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center" role="img" aria-label={summary(r)}>
                        {r.marks.map((m, i) => <span key={i} className={`${DAY} px-px`}><MarkCell mark={m} today={i + 1 === today} /></span>)}
                      </span>
                      <span className={`${COUNT} ml-auto`} aria-hidden>{r.done}/{r.of}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
        </div>
      </div>
    </div>
  )
}
