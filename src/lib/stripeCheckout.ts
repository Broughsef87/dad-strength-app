import { createHash } from 'node:crypto'
import type Stripe from 'stripe'
import type { createClient } from '../utils/supabase/server'
import type { createAdminClient } from '../utils/supabase/admin'

type Request = {
  user: { id: string; email?: string }
  priceId: string
  mode: 'subscription' | 'payment'
  origin: string
}
type Reply = { status: number; body: { url: string } | { error: string } }

const columns = 'stripe_customer_id, subscription_tier, founder_pass'
const unavailable = { status: 503, body: { error: 'Checkout is unavailable right now. You have not been charged.' } }
const retry = { status: 503, body: { error: 'Could not confirm checkout. Check your billing status before trying again.' } }
const premium = { status: 400, body: { error: 'Already a premium member' } }

function isPremium(profile: { founder_pass: boolean | null; subscription_tier: string | null }) {
  return profile.founder_pass || profile.subscription_tier === 'pro'
}

async function allPages<T extends { id: string }>(
  list: (after?: string) => Promise<{ data: T[]; has_more: boolean }>,
): Promise<T[]> {
  const rows: T[] = []
  let after: string | undefined
  for (;;) {
    const page = await list(after)
    rows.push(...page.data)
    if (!page.has_more) return rows
    const last = page.data.at(-1)?.id
    if (!last || last === after) throw new Error('Missing Stripe page cursor')
    after = last
  }
}

export async function startCheckout(
  stripe: Stripe,
  supabase: Awaited<ReturnType<typeof createClient>>,
  createAdmin: typeof createAdminClient,
  { user, priceId, mode, origin }: Request,
): Promise<Reply> {
  let customer: string
  try {
    const { data: profile, error } = await supabase.from('user_profiles')
      .select(columns).eq('id', user.id).maybeSingle()
    if (error) return unavailable
    if (profile && isPremium(profile)) return premium

    if (profile?.stripe_customer_id) {
      customer = profile.stripe_customer_id
    } else {
      const created = await stripe.customers.create({
        email: user.email,
        metadata: { supabase_user_id: user.id },
      }, { idempotencyKey: `customer-for-${user.id}` })

      // Only fill an empty link with the service role. Use the link that won
      // the race: the webhook must be able to credit that exact customer.
      const admin = createAdmin()
      const { error: rowError } = await admin.from('user_profiles')
        .upsert({ id: user.id }, { onConflict: 'id', ignoreDuplicates: true })
      if (rowError) return unavailable
      const { error: linkError } = await admin.from('user_profiles')
        .update({ stripe_customer_id: created.id }).eq('id', user.id).is('stripe_customer_id', null)
      if (linkError) return unavailable
      const { data: linked, error: readError } = await admin.from('user_profiles')
        .select(columns).eq('id', user.id).maybeSingle()
      if (readError || !linked?.stripe_customer_id) return unavailable
      if (isPremium(linked)) return premium
      customer = linked.stripe_customer_id
    }
  } catch {
    return unavailable
  }

  const sessions = stripe.checkout.sessions
  // Include closed sessions: each new checkout advances the create key even
  // if it expires, gets replaced or its subscription is canceled today.
  const history = async () => {
    const rows = await allPages(after => sessions.list({ customer, limit: 100, starting_after: after }))
    // Never redirect to or expire another checkout's URL. An unidentified
    // open subscription on this customer still makes a second sale unsafe.
    if (rows.some(s => s.status === 'open' && s.mode === 'subscription' && s.metadata?.supabase_user_id !== user.id)) {
      throw new Error('Unrecognized subscription checkout')
    }
    return rows.filter(s => s.metadata?.supabase_user_id === user.id && s.mode !== 'setup')
  }

  const blocked = async (rows: Stripe.Checkout.Session[]): Promise<Reply | undefined> => {
    const subs = await allPages(after => stripe.subscriptions.list({
      customer, status: 'all', limit: 100, starting_after: after,
    }))
    // Same live states as stripeWebhook's RANK. Trials, failed payments,
    // paused and incomplete subscriptions can still start or resume billing.
    // A Pass does not cancel them. Only terminal states allow another sale.
    if (subs.some(s => s.status !== 'canceled' && s.status !== 'incomplete_expired')) {
      return { status: 409, body: { error: 'You already have a subscription. Check your billing settings.' } }
    }
    for (const s of rows) {
      if (s.status !== 'complete') continue
      if (s.mode === 'payment' && s.payment_status === 'paid') return premium
      // A completed subscription checkout can become visible first. Require
      // evidence of its terminal subscription before selling again.
      const id = typeof s.subscription === 'string' ? s.subscription : s.subscription?.id
      if (s.mode === 'subscription' && !subs.some(sub => sub.id === id)) return retry
    }
  }

  // A delayed response (including an idempotent replay) can name a closed
  // session. Different snapshots can also produce different keys. Confirm
  // both eligibility and the single open checkout before releasing a URL.
  const confirm = async (id: string): Promise<Reply> => {
    const after = await history()
    const open = after.filter(s => s.status === 'open')
    if (open.length !== 1 || open[0].id !== id) return retry
    const denial = await blocked(after)
    if (denial) return denial
    const current = await sessions.retrieve(id)
    if (current.status !== 'open' || !current.url) return retry
    return { status: 200, body: { url: current.url } }
  }

  try {
    const before = await history()
    const denial = await blocked(before)
    if (denial) return denial

    let keep: Stripe.Checkout.Session | undefined
    for (const s of before) {
      if (s.status !== 'open') continue
      if (!keep && s.mode === mode) {
        const items = await sessions.listLineItems(s.id, { limit: 2 })
        if (!items.has_more && items.data.length === 1 && items.data[0].price?.id === priceId) {
          keep = s
          continue
        }
      }
      // A concurrent payment can win. Never proceed on a failed expire.
      if ((await sessions.expire(s.id)).status !== 'expired') return retry
    }

    // Concurrent requests observing the same history share ONE key across
    // prices. Stripe replays matching parameters and rejects competing
    // ones. Never fall back to another key on conflict. Sort for ties.
    const ids = before.map(s => s.id).sort()
    const version = createHash('sha256').update(JSON.stringify(ids)).digest('hex')
    const session = keep ?? await sessions.create({
      customer,
      payment_method_types: ['card'],
      line_items: [{ price: priceId, quantity: 1 }],
      mode,
      success_url: `${origin}/dashboard?upgrade=success`,
      cancel_url: `${origin}/dashboard?upgrade=canceled`,
      metadata: { supabase_user_id: user.id, mode },
      // Subscription webhooks can still find the user if the link is lost.
      ...(mode === 'subscription' ? { subscription_data: { metadata: { supabase_user_id: user.id } } } : {}),
      allow_promotion_codes: true,
    }, { idempotencyKey: `checkout-${customer}-${version}` })

    // Even a failed confirmation read must attempt to retire the checkout.
    const result = await confirm(session.id).catch(() => retry)
    if ('error' in result.body) await sessions.expire(session.id)
    return result
  } catch {
    // Includes Stripe read errors, payment/expiry races and in-flight keys.
    return retry
  }
}
