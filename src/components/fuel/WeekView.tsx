'use client'

// ── Fuel: the week (FOR-441) ────────────────────────────────────────────────
// Monday to Sunday, one dinner a day. The name opens the recipe; "move" opens
// the days of that week under it, and one tap puts the dinner there. A day
// that already has one swaps. Which day is which is week.ts; this only draws.
import { useState } from 'react'
import { CalendarPlus } from 'lucide-react'
import type { MealRow } from '../../lib/fuel/types'
import { dateOf, dinnerDays, dinnerName, moveDinner, type DayPlan } from '../../lib/fuel/week'
import { daysInto } from '../../lib/fuel/cycle'

const dayName = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'short' }).toLowerCase()

export default function WeekView({ plan, meals, weeks, today, saving, onMove, onRecipe, onExport }: {
  plan: DayPlan
  meals: MealRow[]
  weeks: number
  today: Date
  saving: boolean
  onMove: (days: number[]) => Promise<boolean>
  onRecipe: (slug: string, servings: number) => void
  onExport: () => void
}) {
  const [moving, setMoving] = useState<number | null>(null)
  const days = dinnerDays(plan, meals)
  const now = daysInto(plan.week_start, today)
  const move = async (index: number, to: number) => { if (await onMove(moveDinner(days, index, to))) setMoving(null) }

  return (
    <div className="space-y-4">
      {Array.from({ length: weeks }, (_, w) => (
        <section key={w} className="tile p-3" aria-label={weeks > 1 ? `week ${w + 1}` : 'the week'}>
          <p className="eyebrow-mono px-1 mb-2">{weeks > 1 ? `week ${w + 1}` : 'the week'} · {days.filter((d) => Math.floor(d / 7) === w).length} dinners</p>
          <ul className="space-y-1">
            {Array.from({ length: 7 }, (_, n) => {
              const day = w * 7 + n, date = dateOf(plan.week_start, day)
              const i = days.indexOf(day)
              const entry = i < 0 ? null : plan.meal_ids[i]
              const meal = entry && meals.find((m) => m.slug === entry.slug)
              const name = entry ? dinnerName(entry, meals).toLowerCase() : ''
              const open = i >= 0 && moving === i
              return (
                <li key={day} className="space-y-1" data-day={day} aria-current={day === now ? 'date' : undefined}>
                  <div className="flex items-stretch gap-1">
                    <span className={`w-12 shrink-0 flex flex-col items-center justify-center rounded-xl ${day === now ? 'bg-foreground text-background' : 'text-muted-foreground'}`}>
                      <span className="text-[12px] lowercase">{dayName(date)}</span>
                      <span className="font-mono text-[14px] font-medium">{date.getDate()}</span>
                    </span>
                    {entry ? (
                      <>
                        {meal ? (
                          <button type="button" onClick={() => onRecipe(entry.slug, entry.servings)} aria-label={`recipe for ${name}`}
                            className="tap-row row-recessed flex-1 min-w-0 min-h-[52px] px-3 py-2 text-left">
                            <span className="block text-sm lowercase">{name}</span>
                            <span className="block text-[11px] text-muted-foreground lowercase">{day === now ? 'tonight · ' : ''}{meal.active_cook_minutes} min active</span>
                          </button>
                        ) : (
                          <div className="row-recessed flex-1 min-w-0 min-h-[52px] px-3 py-2 flex items-center text-sm lowercase">{name}</div>
                        )}
                        <button type="button" aria-expanded={open} aria-label={`move ${name}`} disabled={saving} onClick={() => setMoving(open ? null : i)}
                          className="pill-quiet self-center shrink-0 min-w-[52px] min-h-[44px] px-2 text-[12px] lowercase">{open ? 'close' : 'move'}</button>
                      </>
                    ) : (
                      <p className="flex-1 min-h-[44px] px-3 flex items-center text-[12px] text-muted-foreground lowercase">nothing planned</p>
                    )}
                  </div>
                  {open && (
                    <div role="group" aria-label={`move ${name} to`} className="grid grid-cols-4 sm:grid-cols-7 gap-1">
                      {Array.from({ length: 7 }, (_, k) => {
                        const to = w * 7 + k, other = days.indexOf(to)
                        const label = dateOf(plan.week_start, to).toLocaleDateString('en-US', { weekday: 'long' })
                        return (
                          <button key={k} type="button" disabled={saving || to === day} aria-pressed={to === day} onClick={() => void move(i, to)}
                            aria-label={other >= 0 && to !== day ? `${label}, swap with ${dinnerName(plan.meal_ids[other], meals).toLowerCase()}` : label}
                            className={`row-recessed min-h-[44px] text-[12px] lowercase ${to === day ? 'bg-foreground/10 text-foreground font-semibold' : ''}`}>
                            {dayName(dateOf(plan.week_start, to))}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
      <button type="button" onClick={onExport} className="pill-quiet w-full min-h-[48px] text-[13px] lowercase flex items-center justify-center gap-2">
        <CalendarPlus size={16} aria-hidden="true" /> add to calendar
      </button>
      <p className="text-[11px] text-muted-foreground px-1">downloads a calendar file you can open in google or apple calendar. it does not follow changes you make here later.</p>
    </div>
  )
}
