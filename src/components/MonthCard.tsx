'use client'

// The month tracker card (FOR-529). On Today it shows this month and reads it
// again when something on the list is ticked; /month draws the same card for
// whichever month is open. It only shows the record: nothing is ticked here.

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowUpDown, ChevronRight } from 'lucide-react'
import { createClient } from '../utils/supabase/client'
import { useUser } from '../contexts/UserContext'
import { useSubscription } from '../contexts/SubscriptionContext'
import AddHabit from './AddHabit'
import MonthGrid, { MarkCell } from './MonthGrid'
import MonthOrder from './MonthOrder'
import { inOrder, mergeOrder, monthDays, monthOf, monthRows, sameMonth, type Month, type MonthRow } from '../lib/month'
import { readMonth, saveMonthOrder, type MonthData } from '../lib/monthData'

const monthName = (mo: Month) => new Date(mo.y, mo.m - 1, 1).toLocaleDateString('en-US', { month: 'long' }).toLowerCase()

interface ViewProps {
  rows: MonthRow[]
  month: Month
  now: Date
  link?: boolean
  /** Adding a habit from here. Left out for a past month, or without the plan habits need. */
  add?: { stack: { practiceId: string; title: string }[]; onAdded: () => Promise<void> | void }
  /** Saves the order of the lines; false when it did not land. */
  onOrder?: (keys: string[]) => Promise<boolean>
}

/** What `add.stack` takes: the habits he is running now. */
export const running = (data: MonthData) => data.stack.filter(s => !s.removedAt)

export function MonthCardView({ rows, month, now, link = false, add, onOrder }: ViewProps) {
  const [ordering, setOrdering] = useState(false)
  const total = rows.reduce((a, r) => a + r.done, 0)
  return (
    <section className="tile p-4 sm:p-6" aria-label={`${monthName(month)} grid`} data-check="month-card">
      {link && <p className="eyebrow-mono mb-3">{monthName(month)} · habits</p>}
      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2 mb-4">
        <p><span className="stat-num text-[44px]">{total}</span> <span className="text-[12px] text-muted-foreground">done this month</span></p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          {([['done', 'done'], ['part', 'partly'], ['audible', 'audible'], ['rest', 'rest']] as const)
            .filter(([m]) => m === 'done' || rows.some(r => r.marks.includes(m)))
            .map(([m, w]) => <span key={m} className="inline-flex items-center gap-1.5"><span className="w-3"><MarkCell mark={m} /></span>{w}</span>)}
        </p>
      </div>
      {ordering && onOrder ? (
        <MonthOrder rows={rows} onCancel={() => setOrdering(false)}
          onSave={async keys => { const ok = await onOrder(keys); if (ok) setOrdering(false); return ok }} />
      ) : (
        <>
          <MonthGrid rows={rows} dayCount={monthDays(month).length} today={sameMonth(month, monthOf(now)) ? now.getDate() : null} />
          <div className="mt-1 flex flex-wrap items-start justify-between gap-x-4">
            {add && <div className="flex-1 min-w-0 has-[form]:basis-full"><AddHabit {...add} /></div>}
            {onOrder && rows.length > 1 && (
              <button type="button" onClick={() => setOrdering(true)} data-check="month-reorder"
                className="shrink-0 min-h-12 inline-flex items-center gap-1.5 eyebrow-mono text-muted-foreground hover:text-foreground transition-colors">
                <ArrowUpDown size={12} strokeWidth={2.5} aria-hidden /> reorder
              </button>
            )}
          </div>
        </>
      )}
      {link ? (
        <Link href="/month" className="min-h-12 flex items-center justify-between text-sm text-foreground" data-check="month-link">
          <span className="lowercase">goals, past months, fix yesterday</span><ChevronRight size={16} aria-hidden className="text-muted-foreground" />
        </Link>
      ) : <p className="mt-2 text-[12px] text-muted-foreground">Fills in from the Today list. Nothing to tick here.</p>}
    </section>
  )
}

/** This month, on Today. `refresh` changes each time a tick lands. */
export default function MonthCard({ refresh, onHabitAdded }: { refresh: number; /** A habit was added here, so the list above is out of date. */ onHabitAdded: () => void }) {
  const { user } = useUser()
  const { isPro } = useSubscription()
  const [data, setData] = useState<MonthData | null>(null)
  const [now, setNow] = useState(() => new Date())
  const [failed, setFailed] = useState(false)
  const [nonce, setNonce] = useState(0)
  const seq = useRef(0)

  useEffect(() => {
    if (!user) return
    // Only the newest read may paint.
    const mine = ++seq.current
    const at = new Date()
    readMonth(createClient(), user.id, monthOf(at)).catch(() => null).then(d => {
      if (mine !== seq.current) return
      setFailed(d === null)
      if (d) { setData(d); setNow(at) }
    })
  }, [user, refresh, nonce])
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible') setNonce(n => n + 1) }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [])

  const onOrder = async (shown: string[]) => {
    if (!data) return false
    const order = mergeOrder(data.order, shown)
    if (!await saveMonthOrder(createClient(), order)) return false
    setData(d => d && { ...d, order })
    // Read again, so a read that started before this write cannot paint over it.
    setNonce(n => n + 1)
    return true
  }

  return (
    <>
      {failed && (
        <div className="status-msg danger text-[12px] mb-2 flex items-center justify-between gap-3">
          <span>{data ? 'The month did not update.' : 'Could not load the month.'}</span>
          <button type="button" className="btn-ghost text-xs shrink-0 min-h-11" onClick={() => setNonce(n => n + 1)}>Retry</button>
        </div>
      )}
      {data ? <MonthCardView link rows={inOrder(monthRows({ ...data, now }), data.order)} month={data.month} now={now} onOrder={onOrder}
        add={isPro ? { stack: running(data), onAdded: () => { setNonce(n => n + 1); onHabitAdded() } } : undefined} />
        : !failed && <div className="tile h-64" aria-busy="true" />}
    </>
  )
}
