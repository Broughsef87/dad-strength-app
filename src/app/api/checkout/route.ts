import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createClient } from '../../../utils/supabase/server'
import { createAdminClient } from '../../../utils/supabase/admin'
import { startCheckout } from '../../../lib/stripeCheckout'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  if (!process.env.STRIPE_SECRET_KEY) {
    return NextResponse.json({ error: 'Stripe not configured' }, { status: 503 })
  }

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY)

  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await req.json().catch(() => ({}))
    const { priceId } = body ?? {}

    // Whitelist allowed price IDs server-side — never trust raw client input for billing
    const allowedPriceIds = new Set([
      process.env.NEXT_PUBLIC_STRIPE_MONTHLY_PRICE_ID,
      process.env.NEXT_PUBLIC_STRIPE_YEARLY_PRICE_ID,
      process.env.NEXT_PUBLIC_STRIPE_FOUNDER_PRICE_ID,
    ].filter(Boolean))

    if (!priceId || !allowedPriceIds.has(priceId)) {
      return NextResponse.json({ error: 'Invalid price ID.' }, { status: 400 })
    }
    // The mode follows the price, never the request: the Founder's Pass is a
    // one-time payment, everything else is a subscription.
    const mode: 'payment' | 'subscription' =
      priceId === process.env.NEXT_PUBLIC_STRIPE_FOUNDER_PRICE_ID ? 'payment' : 'subscription'

    // Build redirect URLs from env var, not the spoofable Origin header
    const origin = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
    const result = await startCheckout(stripe, supabase, createAdminClient, { user, priceId, mode, origin })
    return NextResponse.json(result.body, { status: result.status })
  } catch (err) {
    console.error('Checkout error:', err)
    return NextResponse.json({ error: 'Checkout failed. You have not been charged.' }, { status: 500 })
  }
}
