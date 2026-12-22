// FOR-298: run the same decision as POST with a paged Stripe, profile and lease.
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
const cleanupFailed = reply => {
  refused(reply)
  assert.match(reply.body.error, /could not close/i)
  assert.ok(!reply.body.error.includes('https://checkout.invalid/'))
}
const opened = (reply, session) => {
  assert.equal(reply.status, 200)
  assert.equal(session.status, 'open')
  assert.deepEqual(reply, { status: 200, body: { url: session.url } })
}

function fake() {
  const profile = { stripe_customer_id: 'cus', subscription_tier: 'free', founder_pass: false }
  const state = {
    profile, sessions: [], subs: [], creates: [], customers: [], expires: [], replays: 0, conflicts: 0,
    leases: new Map(), now: 0, calls: [], historyReads: 0,
  }
  const db = admin => ({
    async rpc(name, { p_user_id: id, p_holder: holder, p_renew_only: renew = false }) {
      assert.ok(admin && holder)
      assert.equal(id, user.id)
      state.calls.push({ name, holder, renew })
      if (renew && state.fail === 'renew') return { data: null, error: failed }
      if (state.missing === name) return { data: null, error: { code: 'PGRST202' } }
      if (state.throws === name) reject()
      if (state.malformed === name) return { data: null, error: null }
      const lease = state.leases.get(id)
      const live = lease && lease.until > state.now
      const owns = !!live && lease.holder === holder
      if (name === 'release_checkout_lease') {
        if (owns) state.leases.delete(id)
        return { data: owns, error: null }
      }
      assert.equal(name, 'take_checkout_lease')
      const taken = renew ? owns : !live || owns
      if (taken) state.leases.set(id, { holder, until: state.now + 60_000 })
      return { data: taken, error: null }
    },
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
      state.historyReads++
      return page(state.sessions.filter(s => !params.status || s.status === params.status), params)
    },
    async listLineItems(id) {
      return { data: [{ price: { id: get(id).price }, quantity: 1 }], has_more: false }
    },
    async retrieve(id) { return structuredClone(get(id)) },
    async expire(id) {
      state.expires.push(id)
      const session = get(id)
      if (state.fail === 'expire') reject()
      if (state.fail === 'stillOpen') return structuredClone(session)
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
        if (cached.error) reject()
        return structuredClone(cached.result)
      }
      if (state.fail === 'cached500') {
        if (key) replay.set(key, { params: JSON.stringify(params), error: true })
        reject()
      }
      const result = structuredClone(add(params.line_items[0].price))
      if (key) replay.set(key, { params: JSON.stringify(params), result })
      return structuredClone(result)
    },
  }
  const stripe = {
    checkout: { sessions },
    customers: { async create(params, options) {
      const key = options?.idempotencyKey
      state.customers.push(key)
      if (state.fail === 'customer500') replay.set(key, { error: true })
      if (replay.get(key)?.error) reject()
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
  assert.equal(state.leases.size, 0)
  assert.deepEqual([state.customers, state.creates, state.expires], [[], [], []])
})

for (const patch of [{ founder_pass: true }, { subscription_tier: 'pro', subscription_status: 'active' }]) {
  await check('existing premium block ' + Object.keys(patch)[0], async () => {
    const { state, buy } = fake()
    Object.assign(state.profile, patch)
    refused(await buy(), 400)
    refused(await buy('founder'), 400)
    assert.equal(state.creates.length, 0)
  })
}
for (const fail of ['row', 'link', 'readLink']) {
  await check('customer link failure: ' + fail, async () => {
    const { state, buy } = fake()
    state.profile = null
    state.fail = fail
    refused(await buy())
    assert.equal(state.leases.size, 0)
    assert.equal(state.creates.length, 0)
  })
}

for (const status of ['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused']) {
  await check('live ' + status + ' beyond the first page blocks a subscription and a Pass', async () => {
    const { state, buy, add } = fake()
    state.subs = [{ id: 'a', status: 'canceled' }, { id: 'b', status: 'incomplete_expired' }, { id: 'c', status }]
    add('monthly', 'complete').subscription = 'c'
    refused(await buy(), 409)
    assert.equal(state.creates.length, 0)
    refused(await buy('founder'), 409)
    assert.equal(state.creates.length, 0)
    assert.equal(state.subs[2].status, status)
  })
}

await check('expired grace is not premium: an open past_due subscription still refuses, an ended one does not', async () => {
  const { state, buy, open } = fake()
  const past = { subscription_tier: 'pro', subscription_status: 'past_due' }
  Object.assign(state.profile, past, { grace_until: '2099-01-01T00:00:00Z' })
  refused(await buy(), 400)
  state.profile.grace_until = '2020-01-01T00:00:00Z'
  state.subs = [{ id: 'a', status: 'past_due' }]
  refused(await buy(), 409)
  refused(await buy('founder'), 409)
  assert.equal(state.creates.length, 0)
  state.subs[0].status = 'canceled'
  opened(await buy(), open()[0])
})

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

await check('concurrent first taps create one customer and session, then reuse it', async () => {
  const { state, buy, open } = fake()
  state.profile = null
  const replies = await Promise.all([buy(), buy()])
  assert.equal(state.customers.length, 1)
  assert.ok(state.customers[0])
  assert.equal(state.profile.stripe_customer_id, 'cus')
  assert.equal(open().length, 1)
  opened(replies.find(r => r.status === 200), open()[0])
  const loser = replies.find(r => r.status !== 200)
  refused(loser, 409)
  assert.match(loser.body.error, /another checkout is in progress/i)
  assert.equal(state.leases.size, 0)
  const { params, key } = state.creates[0]
  assert.ok(key && key.length <= 255)
  assert.equal(params.customer, 'cus')
  assert.equal(params.mode, 'subscription')
  assert.equal(params.subscription_data.metadata.supabase_user_id, user.id)
  assert.equal(params.success_url, origin + '/dashboard?upgrade=success')
  assert.equal(params.allow_promotion_codes, true)
  opened(await buy(), open()[0])
  assert.equal(state.creates.length, 1)
})

await check('concurrent requests for different prices cannot both create', async () => {
  const { state, buy, open } = fake()
  const replies = await Promise.all([buy(), buy('yearly')])
  assert.equal(open().length, 1)
  assert.equal(state.conflicts, 0)
  const winner = open()[0].price === 'monthly' ? 0 : 1
  opened(replies[winner], open()[0])
  refused(replies[1 - winner], 409)
  assert.equal(state.creates.length, 1)
})

await check('a cached customer create error does not trap a first-time buyer', async () => {
  const { state, buy, open } = fake()
  state.profile = null
  state.fail = 'customer500'
  refused(await buy())
  assert.equal(state.creates.length, 0)
  state.fail = null
  opened(await buy(), open()[0])
  assert.ok(state.customers[0] && state.customers[1])
  assert.notEqual(state.customers[0], state.customers[1])
})

for (const price of ['monthly', 'yearly']) {
  await check('cached create failure does not poison the next ' + price + ' attempt', async () => {
    const { state, buy, open } = fake()
    state.fail = 'cached500'
    refused(await buy())
    assert.equal(state.leases.size, 0)
    state.fail = null
    opened(await buy(price), open()[0])
    const [first, second] = state.creates
    assert.ok(first.key && second.key && first.key !== second.key)
    assert.equal(open()[0].price, price)
  })
}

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

// By default hold the response after Stripe took its snapshot. For a delayed
// write, pause before Stripe does anything, including creating the session.
function delayFirst(resource, method, { beforeCall = false } = {}) {
  const original = resource[method]
  let resume, started
  const waiting = new Promise(resolve => { started = resolve })
  const gate = new Promise(resolve => { resume = resolve })
  resource[method] = async (...args) => {
    resource[method] = original
    const snapshot = beforeCall ? undefined : await original(...args)
    started()
    await gate
    return beforeCall ? original(...args) : snapshot
  }
  return { waiting, resume }
}

for (const name of ['take_checkout_lease', 'release_checkout_lease']) {
  for (const problem of ['missing', 'throws', 'malformed']) {
    await check(name + ' fails closed when ' + problem, async () => {
      const { state, buy } = fake()
      state.profile = null
      state[problem] = name
      const logs = []
      const log = console.error
      try {
        console.error = (...args) => logs.push(args.join(' '))
        const reply = await buy()
        refused(reply)
        assert.ok(!reply.body.error.includes(name))
        assert.ok(logs.some(line => line.includes(name)))
      } finally {
        console.error = log
      }
      if (name === 'take_checkout_lease') {
        assert.deepEqual([state.customers, state.creates, state.expires], [[], [], []])
        assert.equal(state.historyReads, 0)
      } else {
        const withheld = state.sessions[0]
        assert.deepEqual(state.expires, [withheld.id])
        assert.equal(withheld.status, 'expired')
        state[problem] = null
        refused(await buy(), 409)
        state.now += 60_001
        opened(await buy(), state.sessions[0])
        assert.equal(state.creates.length, 2)
      }
    })
  }
}

await check('failed renewal logs the function, skips creation and releases', async () => {
  const { state, buy } = fake()
  state.fail = 'renew'
  const logs = []
  const log = console.error
  try {
    console.error = (...args) => logs.push(args.join(' '))
    refused(await buy())
  } finally {
    console.error = log
  }
  assert.ok(logs.some(line => line.includes('take_checkout_lease')))
  assert.equal(state.leases.size, 0)
  assert.equal(state.creates.length, 0)
})

for (const method of ['list', 'create', 'retrieve']) {
  await check('lease excludes a second tab during ' + method, async () => {
    const { sessions, state, buy, open } = fake()
    const delay = delayFirst(sessions, method)
    const slow = buy()
    await Promise.race([delay.waiting, slow.then(() => assert.fail('missing delayed call'))])
    const reads = state.historyReads
    refused(await buy('founder'), 409)
    assert.equal(state.historyReads, reads)
    assert.equal(state.leases.size, 1)
    assert.deepEqual(state.expires, [])
    delay.resume()
    opened(await slow, open()[0])
    assert.equal(state.leases.size, 0)
    assert.equal(state.creates.length, 1)
  })
}

await check('renewal before create protects a slow request through confirmation', async () => {
  const { sessions, state, buy, open } = fake()
  const history = delayFirst(sessions, 'list')
  const create = delayFirst(sessions, 'create')
  const slow = buy()
  await Promise.race([history.waiting, slow.then(() => assert.fail('missing history'))])
  state.now += 50_000
  history.resume()
  await Promise.race([create.waiting, slow.then(() => assert.fail('missing create'))])
  state.now += 20_000
  refused(await buy('yearly'), 409)
  create.resume()
  opened(await slow, open()[0])
  assert.equal(state.creates.length, 1)
})

await check('an expired reader cannot create or release the new lease', async () => {
  const { sessions, state, buy, open } = fake()
  const first = delayFirst(sessions, 'list')
  const slow = buy()
  await Promise.race([first.waiting, slow.then(() => assert.fail('missing delayed call'))])
  state.now += 60_001
  const next = delayFirst(sessions, 'list')
  const fresh = buy('yearly')
  await Promise.race([next.waiting, fresh.then(() => assert.fail('no takeover'))])
  const holder = state.leases.get(user.id).holder
  first.resume()
  refused(await slow, 409)
  assert.equal(state.creates.length, 0)
  assert.equal(state.calls.at(-1).name, 'release_checkout_lease')
  assert.equal(state.calls.at(-1).holder, state.calls[0].holder)
  assert.equal(state.leases.get(user.id).holder, holder)
  next.resume()
  opened(await fresh, open()[0])
  assert.equal(state.leases.size, 0)
})

await check('expired snapshot stays invalid even after a successor finishes', async () => {
  const { sessions, state, buy, open } = fake()
  const delay = delayFirst(sessions, 'list')
  const slow = buy()
  await Promise.race([delay.waiting, slow.then(() => assert.fail('missing delayed call'))])
  state.now += 60_001
  opened(await buy('yearly'), open()[0])
  delay.resume()
  refused(await slow, 409)
  assert.equal(state.creates.length, 1)
  assert.deepEqual(state.expires, [])
})

await check('expired reader cannot expire a checkout from stale history', async () => {
  const { sessions, state, buy, add } = fake()
  add('yearly')
  const delay = delayFirst(sessions, 'list')
  const slow = buy()
  await Promise.race([delay.waiting, slow.then(() => assert.fail('missing delayed call'))])
  state.now += 60_001
  delay.resume()
  refused(await slow, 409)
  assert.deepEqual([state.expires, state.creates], [[], []])
})

for (const reused of [false, true]) {
  await check('expiry during confirmation withholds the URL, reused = ' + reused, async () => {
    const { sessions, state, buy, open } = fake()
    if (reused) opened(await buy(), open()[0])
    const delay = delayFirst(sessions, 'retrieve')
    const slow = buy()
    await Promise.race([delay.waiting, slow.then(() => assert.fail('missing confirmation'))])
    const session = open()[0]
    state.now += 60_000
    delay.resume()
    refused(await slow, 409)
    assert.deepEqual(state.expires, reused ? [] : [session.id])
    assert.equal(session.status, reused ? 'open' : 'expired')
    opened(await buy(), open()[0])
    assert.equal(state.creates.length, reused ? 1 : 2)
  })
}

await check('failed cleanup after a lost release takes precedence over contention', async () => {
  const { sessions, state, buy, open } = fake()
  const delay = delayFirst(sessions, 'retrieve')
  const slow = buy()
  await Promise.race([delay.waiting, slow.then(() => assert.fail('missing confirmation'))])
  state.now += 60_001
  state.fail = 'expire'
  sessions.retrieve = reject
  delay.resume()
  cleanupFailed(await slow)
  assert.deepEqual(state.expires, [open()[0].id])
})

for (const failure of [null, 'expire', 'stillOpen']) {
  await check('A creates only after B has returned its URL, cleanup failure = ' + failure, async () => {
    const { sessions, state, buy, open } = fake()
    const delay = delayFirst(sessions, 'create', { beforeCall: true })
    const a = buy()
    await Promise.race([delay.waiting, a.then(() => assert.fail('missing create'))])
    assert.equal(state.sessions.length, 0)
    state.now += 60_001
    const b = await buy()
    const winner = open()[0]
    opened(b, winner)
    assert.equal(state.leases.size, 0)
    assert.equal(state.creates.length, 1)

    state.fail = failure
    delay.resume()
    const late = await a
    assert.equal(state.creates.length, 2)
    assert.notEqual(state.creates[0].key, state.creates[1].key)
    const loser = state.sessions.find(s => s.id !== winner.id)
    assert.deepEqual(state.expires, [loser.id])
    opened(b, winner)
    if (failure) {
      cleanupFailed(late)
      assert.equal(loser.status, 'open')
      assert.equal(open().length, 2)
    } else {
      refused(late, 409)
      assert.equal(loser.status, 'expired')
      assert.deepEqual(open(), [winner])
    }
  })
}

await check('a thrown confirmation after takeover still withdraws the original session', async () => {
  const { sessions, state, buy, open } = fake()
  const delay = delayFirst(sessions, 'create')
  const slow = buy()
  await Promise.race([delay.waiting, slow.then(() => assert.fail('missing create'))])
  state.now += 60_000
  const fresh = await buy()
  const shared = open()[0]
  opened(fresh, shared)
  assert.equal(state.creates.length, 1)
  sessions.list = reject
  delay.resume()
  refused(await slow, 409)
  assert.deepEqual(state.expires, [shared.id])
  assert.equal(shared.status, 'expired')
})

for (const action of ['replace', 'pay']) {
  await check('slow create response cannot return a dead URL after ' + action, async () => {
    const { sessions, state, buy, pay, open } = fake()
    const delay = delayFirst(sessions, 'create')
    const slow = buy()
    await Promise.race([delay.waiting, slow.then(() => assert.fail('missing delayed call'))])
    if (action === 'pay') pay(open()[0])
    else {
      state.now += 60_001
      opened(await buy('yearly'), open()[0])
    }
    delay.resume()
    refused(await slow, action === 'pay' ? 503 : 409)
    assert.equal(open().length, action === 'pay' ? 0 : 1)
  })
}

await check('an SDK retry replays an expired create response, never a redirect', async () => {
  const { sessions, buy, state, open } = fake()
  const create = sessions.create
  sessions.create = async (...args) => {
    const session = await create(...args)
    await sessions.expire(session.id)
    return create(...args)
  }
  refused(await buy())
  assert.equal(state.replays, 1)
  assert.equal(open().length, 0)
})

await check('completed checkout without visible subscription data blocks a subscription and a Pass', async () => {
  const { state, stripe, add, pay, buy } = fake()
  pay(add('monthly'))
  state.subs = []
  refused(await buy('yearly'))
  refused(await buy('founder'))
  stripe.subscriptions.list = reject
  refused(await buy('founder'))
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
    // A session from an earlier in-flight Stripe request appears after the snapshot.
    const delay = delayFirst(sessions, 'list')
    const slow = buy()
    await Promise.race([delay.waiting, slow.then(() => assert.fail('missing delayed call'))])
    add('monthly', 'expired')
    add('yearly')
    const expire = sessions.expire
    if (failCleanup) sessions.expire = reject
    delay.resume()
    refused(await slow)
    assert.equal(state.creates.length, 1)
    assert.equal(open().length, failCleanup ? 2 : 1)
    if (failCleanup) {
      // Restore Stripe and prove another tap reconciles the leftover session.
      sessions.expire = expire
      opened(await buy('yearly'), open()[0])
    }
    assert.deepEqual(open().map(s => s.price), ['yearly'])
  })
}

await check('failed confirmation of a reused URL leaves the first tab payable', async () => {
  const { sessions, buy, open, state } = fake()
  const first = await buy()
  sessions.retrieve = reject
  refused(await buy())
  assert.deepEqual(state.expires, [])
  opened(first, open()[0])
  assert.equal(state.creates.length, 1)
  assert.equal(state.leases.size, 0)
})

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
