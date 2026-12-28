'use client'

// The month tracker card (FOR-529). On Today it shows this month and reads it
// again when something on the list is ticked; /month draws the same card for
// whichever month is open. It only shows the record: nothing is ticked here.

import { useEffect, useRef, useState } from 'react'
import { Architects_Daughter } from 'next/font/google'
import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import { createClient } from '../utils/supabase/client'
import { useUser } from '../contexts/UserContext'
import MonthGrid, { InkMark } from './MonthGrid'
import { monthDays, monthOf, monthRows, sameMonth, type Month, type MonthRow } from '../lib/month'
import { readMonth, type MonthData } from '../lib/monthData'

// The hand this page is written in, and nothing else in the app is (FOR-544).
// next/font serves it from our own domain.
const hand = Architects_Daughter({ subsets: ['latin'], weight: '400', preload: false })

const monthName = (mo: Month) => new Date(mo.y, mo.m - 1, 1).toLocaleDateString('en-US', { month: 'long' }).toLowerCase()

export function MonthCardView({ rows, month, now, link = false }: { rows: MonthRow[]; month: Month; now: Date; link?: boolean }) {
  const total = rows.reduce((a, r) => a + r.done, 0)
  return (
    <section className={`tile dot-paper px-[11px] py-[22px] sm:px-[22px] ${hand.className}`} aria-label={`${monthName(month)} grid`} data-check="month-card">
      <div className="flex min-h-[44px] flex-wrap items-end justify-between gap-x-4 mb-[22px]">
        {link && <p className="text-[30px] leading-[44px] text-foreground">{monthName(month)}</p>}
        <p className="flex h-[44px] items-baseline gap-2 text-[13px] leading-[44px] text-muted-foreground"><span className="text-[30px] text-foreground" data-check="month-total">{total}</span>done this month</p>
      </div>
      <MonthGrid rows={rows} dayCount={monthDays(month).length} today={sameMonth(month, monthOf(now)) ? now.getDate() : null} />
      <p className="mt-[22px] flex flex-wrap items-center gap-x-4 text-[13px] leading-[22px] text-muted-foreground">
        {([['done', 'done'], ['part', 'partly'], ['audible', 'audible']] as const)
          .filter(([m]) => m === 'done' || rows.some(r => r.marks.includes(m)))
          .map(([m, w]) => <span key={m} className="inline-flex items-center gap-1"><InkMark mark={m} />{w}</span>)}
      </p>
      {link ? (
        <Link href="/month" className="mt-[11px] min-h-12 flex items-center justify-between text-[15px] text-foreground" data-check="month-link">
          <span className="lowercase">goals, past months, fix yesterday</span><ChevronRight size={16} aria-hidden className="text-muted-foreground" />
        </Link>
      ) : <p className="mt-[22px] text-[13px] leading-[22px] text-muted-foreground">Fills in from the Today list. Nothing to tick here.</p>}
    </section>
  )
}

/** This month, on Today. `refresh` changes each time a tick lands. */
export default function MonthCard({ refresh }: { refresh: number }) {
  const { user } = useUser()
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

  return (
    <>
      {failed && (
        <div className="status-msg danger text-[12px] mb-2 flex items-center justify-between gap-3">
          <span>{data ? 'The month did not update.' : 'Could not load the month.'}</span>
          <button type="button" className="btn-ghost text-xs shrink-0 min-h-11" onClick={() => setNonce(n => n + 1)}>Retry</button>
        </div>
      )}
      {data ? <MonthCardView link rows={monthRows({ ...data, now })} month={data.month} now={now} />
        : !failed && <div className="tile h-64" aria-busy="true" />}
    </>
  )
}
