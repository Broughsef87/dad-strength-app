'use client'

import { createContext, useContext, useEffect, useState, ReactNode } from 'react'
import { createClient } from '../utils/supabase/client'
import { PRO_FIELDS, hasPro } from '../lib/proStatus'

export type SubscriptionTier = 'free' | 'pro'

export interface SubscriptionState {
  tier: SubscriptionTier
  isFounder: boolean
  isPro: boolean
  status: string | null
  loading: boolean
}

const SubscriptionContext = createContext<SubscriptionState>({
  tier: 'free',
  isFounder: false,
  isPro: false,
  status: null,
  loading: true,
})

export function SubscriptionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SubscriptionState>({
    tier: 'free',
    isFounder: false,
    isPro: false,
    status: null,
    loading: true,
  })

  useEffect(() => {
    const supabase = createClient()

    // Whose status is on screen, so a failed refresh can leave it standing.
    let loadedFor: string | null = null

    const load = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) {
        setState(s => ({ ...s, loading: false }))
        return
      }

      const { data: profile, error } = await supabase
        .from('user_profiles')
        .select(PRO_FIELDS)
        .eq('id', user.id)
        .maybeSingle()

      // A failed read is not "free": dropping to it would lock a paying dad out
      // and unmount what he was editing.
      if (error && loadedFor === user.id) return
      if (!error) loadedFor = user.id

      const isFounder = profile?.founder_pass === true
      const isPro = hasPro(profile)

      setState({
        tier: isPro ? 'pro' : 'free',
        isFounder,
        isPro,
        status: profile?.subscription_status ?? null,
        loading: false,
      })
    }

    load()

    // Refresh on auth state change (login/logout), and when the tab is shown
    // again, so a webhook that landed while the page was open is picked up.
    const { data: { subscription } } = supabase.auth.onAuthStateChange(() => {
      load()
    })
    const onVisible = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      subscription.unsubscribe()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  return (
    <SubscriptionContext.Provider value={state}>
      {children}
    </SubscriptionContext.Provider>
  )
}

export function useSubscription(): SubscriptionState {
  return useContext(SubscriptionContext)
}
