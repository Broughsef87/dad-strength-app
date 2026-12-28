'use client'

// Tonight's dinner on the Today list (FOR-441): what it is, and a tap to its
// recipe. Not a tick, so it counts toward nothing. The plan is read here and
// kept nowhere; with no plan, or nothing on it tonight, there is no row.
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { ChevronRight, Utensils } from 'lucide-react'
import { createClient } from '../../utils/supabase/client'
import { loadTonight, type Tonight } from '../../lib/fuel/store'
import { recipeHref } from '../../lib/fuel/week'

/** Read again when `day` changes and when the tab is looked at again: dinners move on another page. */
export function useTonight(on: boolean, day: string): Tonight | null {
  const [tonight, setTonight] = useState<{ day: string; dinner: Tonight | null } | null>(null)
  useEffect(() => {
    if (!on) return
    let gone = false, asked = 0
    const read = async () => {
      const mine = ++asked
      try {
        const db = createClient()
        const { data: { user } } = await db.auth.getUser()
        const dinner = user ? await loadTonight(db, user.id, new Date()) : undefined
        // A read that failed changes nothing: what was last read still shows.
        if (!gone && mine === asked && dinner !== undefined) setTonight({ day, dinner })
      } catch { /* no signal: no row, the rest of the day still shows */ }
    }
    const onShow = () => { if (document.visibilityState === 'visible') void read() }
    void read()
    document.addEventListener('visibilitychange', onShow)
    return () => { gone = true; document.removeEventListener('visibilitychange', onShow) }
  }, [on, day])
  return on && tonight?.day === day ? tonight.dinner : null
}

export default function TonightDinner({ dinner }: { dinner: Tonight }) {
  const inside = (
    <>
      <Utensils size={18} aria-hidden className="shrink-0 text-muted-foreground" />
      <span className="flex-1 min-w-0">
        <span className="block text-sm leading-snug text-foreground lowercase">{dinner.name}</span>
        <span className="block text-[12px] text-muted-foreground">tonight&apos;s dinner{dinner.minutes ? ` · ${dinner.minutes} min active` : ''}</span>
      </span>
    </>
  )
  const box = 'my-1 min-h-12 px-3 py-2 rounded-2xl bg-surface-2 flex items-center gap-3'
  // A meal since retired has a name on the plan and no recipe to open.
  return dinner.hasRecipe
    ? <Link href={recipeHref(dinner.slug, dinner.servings)} className={box} data-check="tonight">{inside}<ChevronRight size={16} aria-hidden className="shrink-0 text-muted-foreground" /></Link>
    : <div className={box} data-check="tonight">{inside}</div>
}
