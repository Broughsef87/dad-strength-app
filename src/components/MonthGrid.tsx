'use client'

// The month grid (FOR-529): a bullet-journal page drawn from the record. It
// only draws what monthRows returns. Blank days are a dot, like dotted paper;
// a done day is an X. The whole month fits the width of a phone, so the label
// sits above its days there and beside them on a wider screen.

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

export default function MonthGrid({ rows, dayCount, today, stacked = false }: {
  rows: MonthRow[]
  dayCount: number
  /** The day of the month it is now, or null when another month is showing. */
  today: number | null
  /** Keep the label above its days on every screen, for a narrow column. */
  stacked?: boolean
}) {
  const cols = { gridTemplateColumns: `repeat(${dayCount}, minmax(0, 1fr))` }
  const line = stacked ? '' : 'sm:grid sm:grid-cols-[11.5rem_minmax(0,1fr)_2.75rem] sm:items-center sm:gap-3'
  return (
    <div data-check="month-grid">
      <div className={line}>
        <span className={stacked ? 'hidden' : 'hidden sm:block'} />
        <div className="grid gap-px" style={cols} aria-hidden>
          {Array.from({ length: dayCount }, (_, i) => i + 1).map(d => (
            // Every fifth number, the 1st and today: 31 of them run together.
            <span key={d} className={`relative h-5 font-mono text-[11px] leading-5 text-center ${d === today ? 'text-foreground font-semibold' : 'text-muted-foreground'}`}>
              <span className={`absolute inset-x-[-8px] ${d === today || (d % 5 === 0 && (today === null || Math.abs(d - today) > 1)) || (d === 1 && today !== 2) ? '' : 'hidden'}`}>{d}</span>
            </span>
          ))}
        </div>
      </div>
      {SLOTS.map(slot => {
        const mine = rows.filter(r => r.slot === slot)
        if (mine.length === 0) return null
        return (
          <section key={slot} className="mt-4 first:mt-1" aria-label={SLOT_LABEL[slot]}>
            <p className="eyebrow-mono eyebrow-mono-sm">{SLOT_LABEL[slot]}</p>
            <ul>
              {mine.map(r => (
                <li key={r.key} className={`mt-2 ${line}`} data-row={r.key}>
                  <div className={`mb-1 flex items-center justify-between gap-3 ${stacked ? '' : 'sm:mb-0 sm:block sm:min-w-0'}`}>
                    <span className={`inline-block max-w-full truncate rounded-[3px] px-1.5 py-0.5 text-[12px] font-medium align-middle ${SWIPE[slot]}`} title={r.label}>{r.label}</span>
                    <span className={`shrink-0 font-mono text-[12px] text-foreground ${stacked ? '' : 'sm:hidden'}`} aria-hidden>{r.done}/{r.of}</span>
                  </div>
                  <div className="grid gap-px" style={cols} role="img" aria-label={summary(r)}>
                    {r.marks.map((m, i) => <MarkCell key={i} mark={m} today={i + 1 === today} />)}
                  </div>
                  <span className={`hidden text-right font-mono text-[12px] text-foreground ${stacked ? '' : 'sm:block'}`} aria-hidden>{r.done}/{r.of}</span>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
