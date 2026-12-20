// FOR-298: run the same decision as POST with a paged Stripe and a profile row.
// npx --no-install tsx scripts/checks/stripe-checkout.mjs
import assert from 'node:assert/strict'
import React from 'react'
import modal from '../../src/components/UpgradeModal.tsx'
const { startCheckout } = await import('../../src/lib/stripeCheckout.ts')

let checks = 0, failures = 0
async function check(label, run) {
  checks++
  try { await run() } catch (error) {
    failures++
    console.error('FAIL ' + label, error.message)
  }
}

const user = { id: 'u1', email: 'user@example.invalid' }
const origin = 'https://app.invalid'
const failed = { message: 'injected failure' }
const reject = () => { throw new Error(failed.message) }
const modeFor = price => price === 'founder' ? 'payment' : 'subscription'
const refused = (reply, status = 503) => {
  assert.equal(reply.status, status)
  assert.deepEqual(Object.keys(reply.body), ['error'])
  assert.ok(reply.body.error && !reply.body.error.includes(failed.message))
}
const opened = (reply, session) => {
  assert.equal(session.status, 'open')
  assert.deepEqual(reply, { status: 200, body: { url: session.url } })
}

function fake() {
  const profile = { stripe_customer_id: 'cus', subscription_tier: 'free', founder_pass: false }
  const state = { profile, sessions: [], subs: [], creates: [], customers: [], expires: [], replays: 0, conflicts: 0 }
  const db = admin => ({
    from(table) {
      assert.equal(table, 'user_profiles')
      return {
        select() { return this },
        eq(field, id) { assert.equal(field, 'id'); assert.equal(id, user.id); return this },
        async maybeSingle() {
          const error = state.fail === (admin ? 'readLink' : 'profile') ? failed : null
          return { data: error ? null : structuredClone(state.profile), error }
        },
        async upsert() {
          state.profile ??= { stripe_customer_id: null }
          return { error: state.fail === 'row' ? failed : null }
        },
        update(patch) { this.patch = patch; return this },
        async is(field, value) {
          if (state.fail === 'link') return { error: failed }
          if (state.profile[field] === value) Object.assign(state.profile, this.patch)
          return { error: null }
        },
      }
    },
  })
  // Force pagination even with limit 100. Reads are snapshots, never live references.
  function page(rows, params) {
    assert.equal(params.customer, 'cus')
    const start = params.starting_after ? rows.findIndex(r => r.id === params.starting_after) + 1 : 0
    if (params.starting_after && !start) reject()
    const end = start + Math.min(2, params.limit)
    return { data: structuredClone(rows.slice(start, end)), has_more: end < rows.length }
  }
  const get = id => state.sessions.find(s => s.id === id)
  const add = (price, status = 'open') => {
    const id = 'cs_' + state.sessions.length
    const session = {
      id, price, status, customer: 'cus', mode: modeFor(price), metadata: { supabase_user_id: user.id },
      url: 'https://checkout.invalid/' + id, payment_status: 'unpaid',
    }
    state.sessions.unshift(session)
    return session
  }
  const pay = session => {
    assert.equal(session.status, 'open')
    session.status = 'complete'
    session.payment_status = 'paid'
    if (session.mode === 'subscription') {
      session.subscription = 'sub_' + session.id
      state.subs.unshift({ id: session.subscription, status: 'active' })
    }
  }
  const replay = new Map()
  const sessions = {
    async list(params) {
      return page(state.sessions.filter(s => !params.status || s.status === params.status), params)
    },
    async listLineItems(id) {
      return { data: [{ price: { id: get(id).price }, quantity: 1 }], has_more: false }
    },
    async retrieve(id) { return structuredClone(get(id)) },
    async expire(id) {
      state.expires.push(id)
      const session = get(id)
      if (session.status !== 'open') reject()
      session.status = 'expired'
      return structuredClone(session)
    },
    async create(params, options) {
      const key = options?.idempotencyKey
      state.creates.push({ params, key })
      if (key && replay.has(key)) {
        const cached = replay.get(key)
        if (JSON.stringify(params) !== cached.params) { state.conflicts++; reject() }
        state.replays++
        return structuredClone(cached.result)
      }
      const result = structuredClone(add(params.line_items[0].price))
      if (key) replay.set(key, { params: JSON.stringify(params), result })
      return structuredClone(result)
    },
  }
  const stripe = {
    checkout: { sessions },
    customers: { async create(params, options) {
      state.customers.push(options?.idempotencyKey)
      return { id: 'cus' }
    } },
    subscriptions: { async list(params) {
      assert.equal(params.status, 'all')
      return page(state.subs, params)
    } },
  }
  const buy = (priceId = 'monthly') => startCheckout(stripe, db(false), () => db(true), {
    user, priceId, mode: modeFor(priceId), origin,
  })
  return { state, stripe, sessions, add, pay, buy, open: () => state.sessions.filter(s => s.status === 'open') }
}

await check('profile error stops before any Stripe write', async () => {
  const { state, buy } = fake()
  state.fail = 'profile'
  const result = await buy()
  refused(result)
  assert.match(result.body.error, /You have not been charged\./)
  assert.deepEqual([state.customers, state.creates, state.expires], [[], [], []])
})

for (const patch of [{ founder_pass: true }, { subscription_tier: 'pro' }]) {
  await check('existing premium block ' + Object.keys(patch)[0], async () => {
    const { state, buy } = fake()
    Object.assign(state.profile, patch)
    refused(await buy(), 400)
    assert.equal(state.creates.length, 0)
  })
}
for (const fail of ['row', 'link', 'readLink']) {
  await check('customer link failure: ' + fail, async () => {
    const { state, buy } = fake()
    state.profile = null
    state.fail = fail
    refused(await buy())
    assert.equal(state.creates.length, 0)
  })
}

for (const status of ['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused']) {
  await check('live ' + status + ' beyond the first page blocks both modes despite a free profile', async () => {
    const { state, buy } = fake()
    state.subs = [{ id: 'a', status: 'canceled' }, { id: 'b', status: 'incomplete_expired' }, { id: 'c', status }]
    refused(await buy(), 409)
    refused(await buy('founder'), 409)
    assert.equal(state.creates.length, 0)
  })
}

await check('terminal subscriptions allow a one-time pass, paid pass blocks even before webhook', async () => {
  const { state, buy, pay, open } = fake()
  state.subs = [{ id: 'a', status: 'canceled' }, { id: 'b', status: 'incomplete_expired' }]
  const result = await buy('founder')
  opened(result, open()[0])
  const { params } = state.creates[0]
  assert.equal(params.mode, 'payment')
  assert.equal(params.metadata.supabase_user_id, user.id)
  assert.ok(!params.subscription_data)
  opened(await buy('founder'), open()[0])
  pay(open()[0])
  refused(await buy('founder'), 400)
  refused(await buy(), 400)
  assert.equal(state.creates.length, 1)
})

await check('concurrent first taps, then repeat, share customer, session and subscription metadata', async () => {
  const { state, buy, open } = fake()
  state.profile = null
  const replies = await Promise.all([buy(), buy()])
  assert.deepEqual(state.customers, ['customer-for-u1', 'customer-for-u1'])
  assert.equal(state.profile.stripe_customer_id, 'cus')
  assert.equal(open().length, 1)
  for (const reply of replies) opened(reply, open()[0])
  assert.equal(state.replays, 1)
  const { params, key } = state.creates[0]
  assert.ok(key && key.length <= 255)
  assert.equal(params.customer, 'cus')
  assert.equal(params.mode, 'subscription')
  assert.equal(params.subscription_data.metadata.supabase_user_id, user.id)
  assert.equal(params.success_url, origin + '/dashboard?upgrade=success')
  assert.equal(params.allow_promotion_codes, true)
  opened(await buy(), open()[0])
  assert.equal(state.creates.length, 2)
})

await check('different prices against the same snapshot cannot both create', async () => {
  const { state, buy, open } = fake()
  const replies = await Promise.all([buy(), buy('yearly')])
  assert.equal(open().length, 1)
  assert.equal(state.conflicts, 1)
  const winner = open()[0].price === 'monthly' ? 0 : 1
  opened(replies[winner], open()[0])
  refused(replies[1 - winner])
  assert.equal(state.creates.length, 2)
})

await check('monthly, yearly, monthly, natural expiry and same-day cancellation all advance the key', async () => {
  const { state, buy, open, pay } = fake()
  for (const price of ['monthly', 'yearly', 'monthly', 'monthly', 'monthly']) {
    const result = await buy(price)
    assert.equal(open().length, 1)
    opened(result, open()[0])
    assert.equal(open()[0].price, price)
    if (state.creates.length === 3) open()[0].status = 'expired'
    if (state.creates.length === 4) {
      pay(open()[0])
      refused(await buy(), 409)
      state.subs[0].status = 'canceled'
    }
  }
  assert.equal(new Set(state.creates.map(c => c.key)).size, 5)
})

await check('reuse a legacy session and expire every competing checkout across pages', async () => {
  const { state, buy, open, add } = fake()
  add('yearly')
  add('monthly')
  add('founder')
  add('monthly')
  add('yearly')
  const reply = await buy()
  assert.equal(open().length, 1)
  assert.equal(open()[0].price, 'monthly')
  opened(reply, open()[0])
  assert.equal(state.creates.length, 0)
})

for (const failure of ['subscriptions', 'sessions', 'listLineItems', 'expire', 'create', 'retrieve']) {
  await check('Stripe failure: ' + failure, async () => {
    const { state, stripe, sessions, buy, add } = fake()
    if (failure === 'subscriptions' || failure === 'sessions') {
      const resource = failure === 'subscriptions' ? stripe.subscriptions : sessions
      for (let i = 0; i < 3; i++) {
        add('monthly', 'expired')
        state.subs.push({ id: 'sub' + i, status: 'canceled' })
      }
      const list = resource.list
      resource.list = p => p.starting_after ? reject() : list(p)
    } else {
      if (failure === 'listLineItems' || failure === 'retrieve') add('monthly')
      if (failure === 'expire') add('yearly')
      sessions[failure] = reject
    }
    refused(await buy())
    assert.equal(state.creates.length, 0)
  })
}

await check('payment wins the expire race, no replacement', async () => {
  const { state, sessions, buy, add, pay } = fake()
  const monthly = add('monthly')
  const expire = sessions.expire
  sessions.expire = id => { pay(monthly); return expire(id) }
  refused(await buy('yearly'))
  assert.equal(monthly.status, 'complete')
  assert.equal(state.creates.length, 0)
})

// Hold a response after Stripe took its snapshot. No sleeps or network timing.
function delayFirst(resource, method) {
  const original = resource[method]
  let resume, started
  const waiting = new Promise(resolve => { started = resolve })
  const gate = new Promise(resolve => { resume = resolve })
  resource[method] = async (...args) => {
    resource[method] = original
    const snapshot = await original(...args)
    started()
    await gate
    return snapshot
  }
  return { waiting, resume }
}

for (const action of ['replace', 'pay']) {
  await check('slow create response cannot return a dead URL after ' + action, async () => {
    const { sessions, buy, pay, open } = fake()
    const delay = delayFirst(sessions, 'create')
    const slow = buy()
    await Promise.race([delay.waiting, slow.then(() => assert.fail('missing delayed call'))])
    if (action === 'pay') pay(open()[0])
    else opened(await buy('yearly'), open()[0])
    delay.resume()
    refused(await slow)
    assert.equal(open().length, action === 'pay' ? 0 : 1)
  })
}

await check('stale reads cause an actual replay of an expired session, never a redirect', async () => {
  const { sessions, buy, state, open } = fake()
  const delay = delayFirst(sessions, 'list')
  const slow = buy()
  await Promise.race([delay.waiting, slow.then(() => assert.fail('missing delayed call'))])
  opened(await buy(), open()[0])
  opened(await buy('yearly'), open()[0])
  delay.resume()
  refused(await slow)
  assert.equal(state.replays, 1)
  assert.equal(open().length, 1)
  assert.equal(open()[0].price, 'yearly')
})

await check('completed checkout without visible subscription data fails closed', async () => {
  const { state, add, pay, buy } = fake()
  pay(add('monthly'))
  state.subs = []
  refused(await buy('yearly'))
  assert.equal(state.creates.length, 0)
})

await check('late subscription response cannot sell a plan over a new subscription', async () => {
  const { stripe, buy, state, open } = fake()
  const delay = delayFirst(stripe.subscriptions, 'list')
  const slow = buy()
  await Promise.race([delay.waiting, slow.then(() => assert.fail('missing delayed call'))])
  state.subs.push({ id: 'new', status: 'active' })
  delay.resume()
  refused(await slow, 409)
  assert.equal(open().length, 0)
})

for (const failCleanup of [false, true]) {
  await check('different histories, competing open session, failed expire = ' + failCleanup, async () => {
    const { sessions, buy, state, open, add } = fake()
    // A stale snapshot omits a previous expired checkout. The two creates now
    // use different keys, so only the fresh read can catch the other session.
    const delay = delayFirst(sessions, 'list')
    const slow = buy()
    await Promise.race([delay.waiting, slow.then(() => assert.fail('missing delayed call'))])
    add('monthly', 'expired')
    opened(await buy('yearly'), open()[0])
    const expire = sessions.expire
    if (failCleanup) sessions.expire = reject
    delay.resume()
    refused(await slow)
    assert.equal(state.creates.length, 2)
    assert.equal(open().length, failCleanup ? 2 : 1)
    if (failCleanup) {
      // Restore Stripe and prove another tap reconciles the leftover session.
      sessions.expire = expire
      opened(await buy('yearly'), open()[0])
    }
    assert.deepEqual(open().map(s => s.price), ['yearly'])
  })
}

await check('failed confirmation read withdraws the unverified checkout', async () => {
  const { sessions, buy, open } = fake()
  const list = sessions.list
  sessions.list = params => open().length ? reject() : list(params)
  refused(await buy())
  assert.equal(open().length, 0)
})

await check('lost create response: the next tap reuses the checkout Stripe actually created', async () => {
  const { sessions, buy, state, open } = fake()
  const create = sessions.create
  sessions.create = async (...args) => { await create(...args); reject() }
  refused(await buy())
  sessions.create = create
  assert.equal(open().length, 1)
  opened(await buy(), open()[0])
  assert.equal(state.creates.length, 1)
})

await check('an unidentified open subscription blocks a sale without exposing or expiring it', async () => {
  const { state, buy, add } = fake()
  add('monthly').metadata = null
  refused(await buy())
  assert.deepEqual([state.creates, state.expires], [[], []])
})

await check('null URL is never returned', async () => {
  const { buy, add } = fake()
  add('monthly').url = null
  refused(await buy())
})

await check('modal displays the checkout JSON error as an alert', async () => {
  const { state, buy } = fake()
  state.fail = 'profile'
  const result = await buy()
  const UpgradeModal = modal.default ?? modal
  const { useState, useEffect } = React
  const fetch = globalThis.fetch
  const values = []
  let cursor, path
  // A small hook harness: run the real click handler and render again with its state.
  const render = () => { cursor = 0; return UpgradeModal({ isOpen: true, onClose() {} }) }
  function find(node, matches) {
    if (!node?.props) return
    if (matches(node.props)) return node
    for (const child of React.Children.toArray(node.props.children)) {
      const hit = find(child, matches)
      if (hit) return hit
    }
  }
  try {
    React.useEffect = () => {}
    React.useState = initial => {
      const i = cursor++
      if (!(i in values)) values[i] = initial
      return [values[i], v => { values[i] = v }]
    }
    globalThis.fetch = async url => { path = url; return Response.json(result.body, { status: result.status }) }
    await find(render(), p => p.disabled === false).props.onClick()
    assert.equal(path, '/api/checkout')
    assert.equal(find(render(), p => p.role === 'alert').props.children, result.body.error)
  } finally {
    globalThis.fetch = fetch
    React.useState = useState
    React.useEffect = useEffect
  }
})

console.log('Stripe checkout: ' + checks + ' checks, ' + failures + ' failed')
if (failures) process.exit(1)
