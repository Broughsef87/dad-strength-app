import { randomUUID } from 'node:crypto'
import type Stripe from 'stripe'
import type { createClient } from '../utils/supabase/server'
import type { createAdminClient } from '../utils/supabase/admin'
import { hasPro, PRO_FIELDS } from './proStatus'

type Request = {
  user: { id: string; email?: string }
  priceId: string
  mode: 'subscription' | 'payment'
  origin: string
}
type Reply = { status: number; body: { url: string } | { error: string } }
type CreatedRedirect = { createdId: string; redirect: Reply }
type Admin = ReturnType<typeof createAdminClient>

const columns = `stripe_customer_id, ${PRO_FIELDS}` as const
const unavailable = { status: 503, body: { error: 'Checkout is unavailable right now. You have not been charged.' } }
const retry = { status: 503, body: { error: 'Could not confirm checkout. Check your billing status before trying again.' } }
const premium = { status: 400, body: { error: 'Already a premium member' } }
const busy = { status: 409, body: { error: 'Another checkout is in progress. Please try again shortly.' } }
const cleanupFailed = { status: 503, body: { error: 'We could not close the new checkout, so we withheld its link. Check your billing status before trying again.' } }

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

async function expireCreated(stripe: Stripe, id: string, failure: Reply): Promise<Reply> {
  const sessions = stripe.checkout.sessions
  try {
    // A successor may already have expired this session while replacing it.
    const current = await sessions.expire(id).catch(() => sessions.retrieve(id))
    if (current.status === 'expired') return failure
  } catch {
    // We cannot verify that the checkout closed.
  }
  return cleanupFailed
}

export async function startCheckout(
  stripe: Stripe,
  supabase: Awaited<ReturnType<typeof createClient>>,
  createAdmin: typeof createAdminClient,
  request: Request,
): Promise<Reply> {
  const holder = randomUUID()
  const args = { p_user_id: request.user.id, p_holder: holder }
  let admin: Admin
  try {
    admin = createAdmin()
  } catch {
    console.error('Checkout: could not initialize service client for take_checkout_lease')
    return unavailable
  }

  const lease = async (action: 'take' | 'renew' | 'release'): Promise<Reply | undefined> => {
    const name = action === 'release' ? 'release_checkout_lease' : 'take_checkout_lease'
    try {
      const started = performance.now()
      const { data, error } = await admin.rpc(name, action === 'release'
        ? args
        : { ...args, p_renew_only: action === 'renew' })
      if (error || typeof data !== 'boolean') throw new Error()
      if (!data) return busy
      // Refuse a renewal that spent most of its 60 seconds in transit.
      // Initial takes always reach finally, even after a delayed response.
      if (action === 'renew' && performance.now() - started >= 55_000) return retry
    } catch {
      console.error(`Checkout: ${name} failed`)
      return retry
    }
  }

  const denied = await lease('take')
  if (denied) return denied
  let result: Reply | CreatedRedirect
  let releaseError: Reply | undefined
  try {
    result = await checkoutWithLease(stripe, supabase, admin, request, holder, () => lease('renew'))
  } finally {
    releaseError = await lease('release')
  }
  if ('createdId' in result) {
    // Release can veto a redirect even after Stripe confirmed the session.
    if (releaseError) return expireCreated(stripe, result.createdId, releaseError)
    return result.redirect
  }
  // A lost lease must not mask an RPC failure as ordinary contention.
  return result.status === 503 ? result : releaseError ?? result
}

async function checkoutWithLease(
  stripe: Stripe,
  supabase: Awaited<ReturnType<typeof createClient>>,
  admin: Admin,
  { user, priceId, mode, origin }: Request,
  holder: string,
  renew: () => Promise<Reply | undefined>,
): Promise<Reply | CreatedRedirect> {
  let customer: string
  try {
    const { data: profile, error } = await supabase.from('user_profiles')
      .select(columns).eq('id', user.id).maybeSingle()
    if (error) return unavailable
    // A stored tier of pro after payment grace has expired is not access, so it
    // is not "already premium". Stripe's subscriptions decide below.
    if (hasPro(profile)) return premium

    if (profile?.stripe_customer_id) {
      customer = profile.stripe_customer_id
    } else {
      const denied = await renew()
      if (denied) return denied
      // A cached customer-create failure must also be retryable on the next tap.
      const created = await stripe.customers.create({
        email: user.email,
        metadata: { supabase_user_id: user.id },
      }, { idempotencyKey: `customer-for-${user.id}-${holder}` })

      // Only fill an empty link with the service role. Use the link that won
      // the race: the webhook must be able to credit that exact customer.
      const { error: rowError } = await admin.from('user_profiles')
        .upsert({ id: user.id }, { onConflict: 'id', ignoreDuplicates: true })
      if (rowError) return unavailable
      const { error: linkError } = await admin.from('user_profiles')
        .update({ stripe_customer_id: created.id }).eq('id', user.id).is('stripe_customer_id', null)
      if (linkError) return unavailable
      const { data: linked, error: readError } = await admin.from('user_profiles')
        .select(columns).eq('id', user.id).maybeSingle()
      if (readError || !linked?.stripe_customer_id) return unavailable
      if (hasPro(linked)) return premium
      customer = linked.stripe_customer_id
    }
  } catch {
    return unavailable
  }

  const sessions = stripe.checkout.sessions
  // Include completed sessions even when the profile webhook hasn't landed.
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
    if (rows.some(s => s.status === 'complete' && s.mode === 'payment' && s.payment_status === 'paid')) {
      return premium
    }
    // This covers the Founder's Pass too: a lifetime purchase beside a
    // subscription that can still recover would leave both charging.
    const subs = await allPages(after => stripe.subscriptions.list({
      customer, status: 'all', limit: 100, starting_after: after,
    }))
    // Same live states as stripeWebhook's RANK. Trials, failed payments,
    // paused and incomplete subscriptions can still start or resume billing.
    if (subs.some(s => s.status !== 'canceled' && s.status !== 'incomplete_expired')) {
      return { status: 409, body: { error: 'You already have a subscription. Check your billing settings.' } }
    }
    for (const s of rows) {
      if (s.status !== 'complete') continue
      // A completed subscription checkout can become visible first. Require
      // evidence of its terminal subscription before selling again.
      const id = typeof s.subscription === 'string' ? s.subscription : s.subscription?.id
      if (s.mode === 'subscription' && !subs.some(sub => sub.id === id)) return retry
    }
  }

  // A delayed response (including an idempotent replay) can name a closed
  // session. Confirm eligibility and the single open checkout before redirect.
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
      const lost = await renew()
      if (lost) return lost
      if ((await sessions.expire(s.id)).status !== 'expired') return retry
    }

    // Another tab may already have this URL. A failed read must leave it usable.
    if (keep) return await confirm(keep.id)

    // Renew only while still the holder. The lease serializes tabs, and the
    // holder gives SDK retries one key without replaying a cached 500 next tap.
    const lost = await renew()
    if (lost) return lost
    const session = await sessions.create({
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
    }, { idempotencyKey: `checkout-${customer}-${holder}` })

    const result = await confirm(session.id).catch(() => retry)
    if ('error' in result.body) {
      // Keep other tabs out during cleanup if possible. Losing the lease
      // never cancels cleanup of the ID returned by this request's create.
      const lost = await renew()
      return expireCreated(stripe, session.id, lost ?? result)
    }
    return { createdId: session.id, redirect: result }
  } catch {
    // Includes Stripe read errors, payment/expiry races and in-flight keys.
    return retry
  }
}
