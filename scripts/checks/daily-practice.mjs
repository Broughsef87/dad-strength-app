// Daily Practice rules (FOR-415..421), checked against Whetstone's method spec
// on FOR-414. Runs the code; each case is a test case the spec names, most of
// them from Andrew's own library. Its own file, so reverting the feature does
// not take the check with it.
const P = '../../src/lib/practice/'
const { config } = await import(P + 'config.ts')
const { canonicalUrl, sourceTypeOf, contentHash } = await import(P + 'canonical.ts')
const { canTransition, trialComplete } = await import(P + 'status.ts')
const { shortlist, decide, counts, pairKey, creatorConcentration, shinyObjectTrap } = await import(P + 'merge.ts')
const { stackCount, tryAdd, eligible, proposePromotion, weakestFirst, statusAfterRemoval } = await import(P + 'stack.ts')
const { localDate, planDue, reviewDue, weekStart } = await import(P + 'schedule.ts')
const { pickInbox, stackLines, shapePlan, planProblems, finalPlan, REVIEW_LINE } = await import(P + 'plan.ts')
const { shouldSendReview, dropProposals, reviewProblems } = await import(P + 'review.ts')
const { booksFromList } = await import(P + 'reading.ts')
const { textProblems, ideasProblems } = await import(P + 'validate.ts')

let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }
const cfg = config()

// ── Section 12 numbers are config, not constants ──────────────────────────
ok('defaults: cap 5, trial 7, 6:30 and Sunday 7 PM', cfg.stackCap === 5 && cfg.trialDays === 7 && cfg.planTime === '06:30' && cfg.reviewDow === 0 && cfg.reviewTime === '19:00')
ok('a default can be overridden', config({ trialDays: 10 }).trialDays === 10 && config({ trialDays: 10 }).stackCap === 5)

// ── Step 1: canonical URLs and dedupe (spec 1) ────────────────────────────
const yt = 'https://youtube.com/watch?v=abc123XYZ'
ok('youtu.be with ?si= is the watch URL', canonicalUrl('https://youtu.be/abc123XYZ?si=zzz') === yt)
ok('watch?v= with &is= is the same key (the Dec 12 case)', canonicalUrl('https://www.youtube.com/watch?v=abc123XYZ&is=abc') === yt)
ok('shorts/ID is the same video', canonicalUrl('https://youtube.com/shorts/abc123XYZ') === yt)
ok('m.youtube.com with a timestamp is the same video', canonicalUrl('https://m.youtube.com/watch?v=abc123XYZ&t=42s&feature=share') === yt)
ok('utm and fbclid are stripped, the fragment dropped', canonicalUrl('https://Example.com/post/?utm_source=x&fbclid=1&id=7#top') === 'https://example.com/post?id=7')
ok('a real query parameter survives', canonicalUrl('https://example.com/a?page=2') === 'https://example.com/a?page=2')
ok('twitter.com becomes x.com and drops ?s=', canonicalUrl('https://twitter.com/a/status/1?s=20&t=xyz') === 'https://x.com/a/status/1')
ok('reddit .json and old. are one post', canonicalUrl('https://old.reddit.com/r/x/comments/1/t/.json') === canonicalUrl('https://www.reddit.com/r/x/comments/1/t/'))
ok('not a URL returns null', canonicalUrl('just some text') === null && canonicalUrl('ftp://x.com/a') === null)
ok('types: youtube, reddit, x, pdf, article', sourceTypeOf(yt) === 'youtube' && sourceTypeOf('https://reddit.com/r/a') === 'reddit' &&
  sourceTypeOf('https://x.com/a/status/1') === 'x' && sourceTypeOf('https://a.com/f.PDF') === 'pdf' && sourceTypeOf('https://a.com/post') === 'article')
const h1 = await contentHash('  same text \n'), h2 = await contentHash('same text')
ok('pasted text hashes ignore surrounding whitespace', h1 === h2 && /^[0-9a-f]{64}$/.test(h1))

// ── Step 2/3: status transitions (spec 2.3) ───────────────────────────────
ok('model can never move an item', !canTransition('inbox', 'trying', 'model').ok && !canTransition('inbox', 'merged', 'model').ok)
ok('system cannot set trying, kept or dropped', !canTransition('inbox', 'trying', 'system').ok && !canTransition('trying', 'kept', 'system').ok && !canTransition('inbox', 'dropped', 'system').ok)
ok('system merges an inbox item', canTransition('inbox', 'merged', 'system').ok)
ok('a title-only item is never merged', !canTransition('inbox', 'merged', 'system', 'title_only').ok)
ok('a title-only item cannot be tried', !canTransition('inbox', 'trying', 'dad', 'title_only').ok)
ok('dad starts a practice', canTransition('inbox', 'trying', 'dad').ok)
ok('review acceptance can keep or drop', canTransition('trying', 'kept', 'review').ok && canTransition('trying', 'dropped', 'review').ok)
ok('only the dad restores a dropped item', canTransition('dropped', 'inbox', 'dad').ok && !canTransition('dropped', 'inbox', 'review').ok)
ok('only the dad undoes a merge, to inbox', canTransition('merged', 'inbox', 'dad').ok && !canTransition('merged', 'inbox', 'system').ok && !canTransition('merged', 'trying', 'dad').ok)
ok('a trying item can only merge from inbox', !canTransition('trying', 'merged', 'system').ok)
const now = new Date('2026-12-13T15:00:00Z')
ok('trial: 6 days is not complete, 7 is', !trialComplete('2026-12-07T16:00:00Z', now, 7) && trialComplete('2026-12-06T15:00:00Z', now, 7))

// ── Step 4: merges, counts, contradictions, flags (spec 4.8) ──────────────
const item = (id, o = {}) => ({ id, sourceId: `s-${id}`, creator: 'Someone', topic: 'learning', secondaryTopics: [], coreIdeas: ['an idea'],
  practiceWhat: 'do it', status: 'inbox', mergedInto: null, readState: 'full', dateAdded: '2026-12-12', ...o })

const writeEssays = item('essays', { creator: 'Odysseas', coreIdeas: ['Write a short note each morning explaining one idea you read, in your own words.'] })
const closedStacks = item('closed', { creator: 'Closed Stacks', coreIdeas: ['If you cannot explain an idea in plain words to a friend, you do not understand it yet.', 'Big words do not make an idea smarter.'] })
const unrelated = item('lift', { topic: 'training', coreIdeas: ['Squat deep with a braced trunk.'] })
const titleOnly = item('t', { readState: 'title_only', practiceWhat: null, coreIdeas: [] })
const lib = [writeEssays, closedStacks, unrelated, titleOnly]
const sl = shortlist(closedStacks, lib, cfg)
ok('shortlist finds the morning-note item for Closed Stacks', sl.some(i => i.id === 'essays'))
ok('shortlist never offers a title-only or dropped item', !sl.some(i => i.id === 't'))
ok('shortlist holds at most 5', shortlist(closedStacks, Array.from({ length: 12 }, (_, i) => item(`x${i}`, { coreIdeas: ['explain idea plain words friend'] })), cfg).length <= 5)
ok('a title-only item gets no shortlist', shortlist(titleOnly, lib, cfg).length === 0)

const hi = decide(closedStacks, [{ candidateId: 'essays', verdict: 'overlaps_partly', confidence: 'high', reason: 'same morning note' }], new Set())
ok('Closed Stacks + Write Essays: high-confidence overlap merges', hi.decision.action === 'merge' && hi.decision.into === 'essays')
const lo = decide(closedStacks, [{ candidateId: 'essays', verdict: 'same_idea', confidence: 'medium', reason: 'x' }], new Set())
ok('a medium-confidence match asks the dad instead of merging', lo.decision.action === 'ask')
ok('adds_new stays standalone', decide(closedStacks, [{ candidateId: 'essays', verdict: 'adds_new', confidence: 'high', reason: 'x' }], new Set()).decision.action === 'standalone')
ok('a title-only item is never merged, whatever the judge says', decide(titleOnly, [{ candidateId: 'essays', verdict: 'same_idea', confidence: 'high', reason: 'x' }], new Set()).decision.action === 'standalone')
const contra = [{ candidateId: 'essays', verdict: 'contradicts', confidence: 'high', reason: 'skim vs read slowly' }]
const c1 = decide(item('poweriq'), contra, new Set())
ok('a contradiction is surfaced, with no merge', c1.contradictions.length === 1 && c1.decision.action === 'standalone')
ok('an answered contradiction is not flagged again', decide(item('poweriq'), contra, new Set([pairKey('essays', 'poweriq')])).contradictions.length === 0)
ok('pairKey ignores order', pairKey('a', 'b') === pairKey('b', 'a'))
ok('a high same_idea is an echo', decide(closedStacks, [{ candidateId: 'essays', verdict: 'same_idea', confidence: 'high', reason: 'x' }], new Set()).echoOf === 'essays')

// Counts: the evening no-scroll block, 4 sources from 4 creators (spec 4.3).
const scroll = item('scroll', { creator: 'Odysseas' })
const merged = (id, creator, into = 'scroll') => item(id, { creator, status: 'merged', mergedInto: into })
const scrollLib = [scroll, merged('tozak', 'Tozak Filming'), merged('berry', 'Joshua Heath Scott'), merged('couture', 'Thought Couture'),
  item('tonly', { status: 'inbox', readState: 'title_only', coreIdeas: [], practiceWhat: null, mergedInto: null }),
  merged('chain', 'Odysseas', 'berry')]
const sc = counts('scroll', scrollLib)
ok('no-scroll block: 5 read sources (one through a chained merge), 4 creators', sc.sources === 5 && sc.creators === 4)
ok('Closed Stacks merged into Write Essays: parent shows 2 sources', counts('essays', [writeEssays, { ...closedStacks, status: 'merged', mergedInto: 'essays' }]).sources === 2)
ok('a title-only item merged anyway is never counted', counts('scroll', [scroll, { ...titleOnly, mergedInto: 'scroll', status: 'merged' }]).sources === 1)

const creators = (list) => list.map((c, i) => item(`c${i}`, { creator: c, topic: ['learning', 'mindset', 'discipline', 'reading'][i % 4], dateAdded: `2026-12-${String(10 + i).padStart(2, '0')}` }))
ok('concentration fires at 5 of the first 8 from one creator', creatorConcentration(creators(['O', 'O', 'A', 'O', 'B', 'O', 'C', 'O']), cfg) !== null)
ok('concentration does not fire at 3 of 10', creatorConcentration(creators(['O', 'A', 'B', 'O', 'C', 'D', 'O', 'E', 'F', 'G']), cfg) === null)
const recent = Array.from({ length: 5 }, (_, i) => item(`n${i}`, { dateAdded: '2026-12-12' }))
ok('shiny-object trap: 5 added this week, nothing practiced', shinyObjectTrap(recent, [], now, cfg))
ok('no trap once a habit was marked done', !shinyObjectTrap(recent, [{ kind: 'habit_done', createdAt: '2026-12-12T13:00:00Z' }], now, cfg))
ok('no trap at 4 items', !shinyObjectTrap(recent.slice(0, 4), [], now, cfg))

// ── Step 5: the stack (spec 5.5) ──────────────────────────────────────────
const habit = (id, o = {}) => ({ practiceId: id, title: id, slot: 'morning', status: 'kept', addedAt: '2026-11-01T00:00:00Z', recentCompletion: 0.9, sources: 3, ...o })
const cand = (id, o = {}) => ({ practiceId: id, title: id, slot: 'evening', sources: 4, dadAsked: false, fitsWindow: true, contradictsKept: false, coveredBy: null, minutes: 10, hitsConstraint: false, ...o })
const four = ['note', 'train', 'li', 'read'].map(id => habit(id))
const five = [...four, habit('pray', { recentCompletion: 0.2, sources: 1 })]
const r5 = tryAdd(five, cand('scroll'), cfg)
ok('a full stack of 5 needs a named swap when he has not chosen to go past it', r5.kind === 'swap_required' && r5.suggestOut === 'pray')
const r4 = tryAdd(four, cand('scroll'), cfg)
ok('a count past the cap never reads "6 of 5"', stackCount(5, 5) === '5 of 5' && stackCount(6, 5) === '6 habits')
ok('a stack of 4 takes a 5th and says it is now full', r4.kind === 'add' && r4.nowFull === true)
ok('handwriting merges into the morning note; the count does not change', tryAdd(four, cand('handwriting', { coveredBy: 'note' }), cfg).kind === 'merge')
ok('"not after night reading" refuses that slot', tryAdd(four, cand('evening-writing', { hitsConstraint: true }), cfg).kind === 'refused')
ok('a candidate that contradicts a kept habit is refused', tryAdd(four, cand('x', { contradictsKept: true }), cfg).kind === 'refused')
ok('2 sources and no request is not eligible', !eligible(cand('x', { sources: 2 }), cfg))
ok('2 sources the dad asked for is eligible', eligible(cand('x', { sources: 2, dadAsked: true }), cfg))
ok('no free window is not eligible', !eligible(cand('x', { fitsWindow: false }), cfg))
ok('more than 15 new minutes is not eligible', !eligible(cand('x', { minutes: 20 }), cfg))
ok('weakest first: lowest completion leads', weakestFirst(five)[0].practiceId === 'pray')
const p4 = proposePromotion(four, [cand('scroll'), cand('weak', { sources: 2 })], now, cfg)
ok('review with room proposes the eligible candidate, no swap', p4?.add === 'scroll' && p4.out === null)
const p5 = proposePromotion(five, [cand('scroll', { sources: 4 })], now, cfg)
ok('full stack: a better-evidenced candidate names the habit to take out', p5?.add === 'scroll' && p5.out === 'pray')
ok('a tie on evidence goes to the habit already in the stack', proposePromotion(five.map(h => ({ ...h, sources: 4 })), [cand('scroll', { sources: 4 })], now, cfg) === null)
const fresh = [...four, habit('pray', { recentCompletion: 0, sources: 1, status: 'trying', addedAt: '2026-12-10T00:00:00Z' })]
const pf = proposePromotion(fresh, [cand('scroll', { sources: 9 })], now, cfg)
ok('a habit inside its 7-day trial is not swapped out', pf?.out !== 'pray')
ok('a demoted habit goes back to the inbox unless dropped', statusAfterRemoval(false) === 'inbox' && statusAfterRemoval(true) === 'dropped')
ok('review never proposes with no candidates', proposePromotion(four, [], now, cfg) === null)

// ── Step 6: schedule in the dad's time zone, across DST ───────────────────
const den = { tz: 'America/Denver', planTime: '06:30', reviewDow: 0, reviewTime: '19:00' }
ok('Denver 6:29 MST is not due', !planDue(new Date('2026-12-14T13:29:00Z'), den, null))
ok('Denver 6:30 MST is due', planDue(new Date('2026-12-14T13:30:00Z'), den, null))
ok('summer: Denver 6:30 MDT is due an hour earlier in UTC', planDue(new Date('2026-07-14T12:30:00Z'), den, null) && !planDue(new Date('2026-07-14T12:29:00Z'), den, null))
ok('DST start day (Mar 8 2026): due at 6:30 local', planDue(new Date('2026-03-08T12:30:00Z'), den, null) && !planDue(new Date('2026-03-08T12:29:00Z'), den, null))
ok('DST end day (Nov 1 2026): due at 6:30 local', planDue(new Date('2026-11-01T13:30:00Z'), den, null) && !planDue(new Date('2026-11-01T13:29:00Z'), den, null))
ok('one plan per local day: a second run that day is not due', !planDue(new Date('2026-12-14T15:00:00Z'), den, '2026-12-14'))
ok('a dad who moved it to 5:15 gets 5:15', planDue(new Date('2026-12-14T12:15:00Z'), { ...den, planTime: '05:15' }, null))
ok('local date in Denver late evening is still that day', localDate(new Date('2026-12-14T05:30:00Z'), 'America/Denver') === '2026-12-13')
ok('Sunday 7 PM Denver review due; 6:59 not', reviewDue(new Date('2026-12-14T02:00:00Z'), den, null) && !reviewDue(new Date('2026-12-14T01:59:00Z'), den, null))
ok('review once per week', !reviewDue(new Date('2026-12-14T03:00:00Z'), den, '2026-12-13'))
ok('no review on a Saturday', !reviewDue(new Date('2026-12-13T02:30:00Z'), den, null))
ok('weekStart rolls back to the review day', weekStart('2026-12-16', 0) === '2026-12-13' && weekStart('2026-12-13', 0) === '2026-12-13')

// ── Step 6: plan and review content (spec 6.4) ────────────────────────────
const ph = (id, slot, line) => ({ practiceId: id, slot, line })
const andrewStack = [ph('note', 'morning', 'Morning reading, a handwritten note, then prayer. 10 minutes.'), ph('train', 'training', 'Train your usual 90 minutes.'),
  ph('li', 'work', 'Do today\'s Li session and your reviews.'), ph('read', 'night', 'Read about 20 minutes of Portrait in bed.')]
const scrollItem = item('scroll', { practiceWhat: 'Block scrolling an hour before bed for 7 nights.' })
const shape = shapePlan({ stack: andrewStack, inboxPick: scrollItem, unchanged: false, isReviewDay: false, reviewWillFire: false }, cfg)
ok('Dec 13 plan: 4 habits plus the inbox pick', shape.kind === 'full' && shape.stackLines.length === 4 && shape.inboxItemId === 'scroll')
const steady = shapePlan({ stack: andrewStack, inboxPick: null, unchanged: true, isReviewDay: false, reviewWillFire: false }, cfg)
ok('steady day: the stack alone', steady.kind === 'stack_only' && steady.inboxItemId === null)
const fiveStack = [...andrewStack, ph('pray', 'morning', 'Pray 10 minutes.')]
const full = shapePlan({ stack: fiveStack, inboxPick: scrollItem, unchanged: false, isReviewDay: true, reviewWillFire: true }, cfg)
ok('5 habits + inbox + review line still fits in 5 lines', full.stackLines.length + 1 + 1 <= 5)
ok('stack lines never exceed the limit even with 5 habits in 5 slots', stackLines(['morning', 'training', 'work', 'evening', 'night'].map((s, i) => ph(`h${i}`, s, `Line ${i}.`)), cfg, 2).length === 3)
ok('a 6-line plan fails the check', planProblems(['a.', 'b.', 'c.', 'd.', 'e.', 'f.'], cfg).length > 0)
ok('filler fails the check', planProblems(['Train 90 minutes.', 'Have a great day!'], cfg).length > 0)
ok('a bullet or heading fails the check', planProblems(['- Train 90 minutes.'], cfg).length > 0 && planProblems(['# Today'], cfg).length > 0)
ok('the Dec 13 plan passes', planProblems(['This morning, read the Bible and some short literature, then handwrite one idea in plain words. 10 minutes, then prayer.', 'Train your usual 90 minutes.', 'Do today\'s Li session and your Mandarin reviews.', 'Tonight, read about 20 minutes of Portrait in bed, just reading.', 'To try from the inbox, block scrolling on your phone for the hour before bed, seven nights in a row.'], cfg).length === 0)
const fb = finalPlan(shape, null, cfg)
ok('a failed generation falls back to the stack alone, never nothing', fb.kind === 'stack_only' && fb.lines.length === 4)
const bad = finalPlan(shape, ['a.', 'b.', 'c.', 'd.', 'e.', 'f.'], cfg)
ok('a 6-line model plan is replaced by the stack alone', bad.kind === 'stack_only' && bad.lines.length <= 5)
const good = finalPlan(shape, ['To try from the inbox, block scrolling for the hour before bed.'], cfg)
ok('a full plan is code\'s stack lines plus the model\'s one inbox line', good.kind === 'full' && good.lines.length === 5 && good.lines.slice(0, 4).join('|') === shape.stackLines.join('|'))
const rewrote = finalPlan(shape, ['Skip training today.', 'Rest.', 'Sleep in.', 'Eat out.', 'Scroll freely.'], cfg)
ok('the model cannot replace the stack lines: off-shape wording falls back', rewrote.kind === 'stack_only' && rewrote.lines.join('|') === shape.stackLines.join('|'))
const sneak = finalPlan(steady, ['Try something new tonight.'], cfg)
ok('a stack-only plan never takes model text', sneak.kind === 'stack_only' && !sneak.lines.includes('Try something new tonight.'))
const sunday = shapePlan({ stack: andrewStack.slice(0, 3), inboxPick: scrollItem, unchanged: false, isReviewDay: true, reviewWillFire: true }, cfg)
ok('the review line is code\'s and comes last on a full Sunday plan', finalPlan(sunday, ['Try the no-scroll hour tonight.'], cfg).lines.at(-1) === REVIEW_LINE)
ok('empty stack says so', finalPlan(shapePlan({ stack: [], inboxPick: null, unchanged: true, isReviewDay: false, reviewWillFire: false }, cfg), null, cfg).lines.length === 1)
ok('fallback keeps the review line on Sunday', finalPlan(shapePlan({ stack: andrewStack, inboxPick: null, unchanged: true, isReviewDay: true, reviewWillFire: true }, cfg), null, cfg).lines.at(-1) === REVIEW_LINE)

const pickLib = [item('old', { dateAdded: '2026-12-01' }), item('new', { dateAdded: '2026-12-12' }), item('strong', { dateAdded: '2026-12-12' }),
  item('tonly2', { readState: 'title_only', practiceWhat: null, coreIdeas: [] }), item('dropped', { status: 'dropped' }), item('instack')]
const srcCount = id => (id === 'strong' ? 4 : 1)
ok('inbox pick: most sources first', pickInbox(pickLib, srcCount, new Set(['instack']))?.id === 'strong')
ok('inbox pick: ties go to the oldest', pickInbox(pickLib.filter(i => i.id !== 'strong'), () => 1, new Set(['instack']))?.id === 'old')
ok('inbox pick never a title-only, dropped or stacked item', pickInbox([pickLib[3], pickLib[4], pickLib[5]], () => 9, new Set(['instack'])) === null)

ok('a quiet week with no check-in sends no review', !shouldSendReview(0, 0))
ok('the same week with one merged item sends it', shouldSendReview(1, 0))
ok('a check-in alone sends it', shouldSendReview(0, 1))
const drops = dropProposals([item('t1', { status: 'trying', statusChangedAt: '2026-11-20T00:00:00Z' }), item('t2', { status: 'trying', statusChangedAt: '2026-12-10T00:00:00Z' }),
  item('i1', { dateAdded: '2026-11-01' }), item('i2', { dateAdded: '2026-12-01' }), item('k1', { status: 'kept', dateAdded: '2026-01-01' }), item('nf')],
  () => null, new Set(['nf']), now, cfg)
ok('drop: a stale trying habit, an old inbox item and a no-fit item; nothing kept', drops.sort().join() === ['i1', 'nf', 't1'].join())
const restarted = dropProposals([item('r1', { status: 'trying', statusChangedAt: '2026-12-10T00:00:00Z' })], () => '2026-11-15T00:00:00Z', new Set(), now, cfg)
ok('drop: a completion from before a restart does not cut the new trial short', restarted.length === 0)
const doneLately = dropProposals([item('r2', { status: 'trying', statusChangedAt: '2026-11-01T00:00:00Z' })], () => '2026-12-11T00:00:00Z', new Set(), now, cfg)
ok('drop: a recent completion keeps an old trying habit', doneLately.length === 0)
ok('a review has exactly one question', reviewProblems({ added: '2 new.', promote: null, drop: [], flags: [], question: 'Should the no-scroll block earn a spot?' }).length === 0)
ok('two questions fail', reviewProblems({ added: '', promote: null, drop: [], flags: [], question: 'Keep it? Or drop it?' }).length > 0)
ok('no question fails', reviewProblems({ added: '', promote: null, drop: [], flags: [], question: '' }).length > 0)

// ── Validators and the reading list ───────────────────────────────────────
ok('banned jargon is caught', textProblems('This will unlock your mornings').length > 0 && textProblems('A 10x habit').length > 0)
ok('emoji is caught', textProblems('Read tonight 📚').length > 0)
ok('plain text passes', textProblems('Write one idea in plain words, 10 minutes.').length === 0)
ok('4 ideas fail; 0 ideas from a read source fail; ideas from an unread one fail', ideasProblems(['a', 'b', 'c', 'd'], 3, true).length > 0 && ideasProblems([], 3, true).length > 0 && ideasProblems(['a'], 3, false).length > 0)
const shelf = [{ title: 'A Portrait of the Artist as a Young Man', author: 'James Joyce', shelf: 'now', position: 1 }, { title: 'Crime and Punishment', author: 'Fyodor Dostoevsky', shelf: 'next', position: 2 }]
const list26 = Array.from({ length: 24 }, (_, i) => ({ title: `Book ${i}`, author: 'X' })).concat([{ title: 'Crime and Punishment', author: 'Fyodor Dostoevsky' }, { title: 'The Dead', author: 'James Joyce' }])
const added = booksFromList(shelf, list26)
ok('a 26-book list adds 25 maybe-later rows (one already on the path)', added.length === 25 && added.every(b => b.shelf === 'later' && b.position === null))
ok('the path is untouched', JSON.stringify(shelf) === JSON.stringify([{ title: 'A Portrait of the Artist as a Young Man', author: 'James Joyce', shelf: 'now', position: 1 }, { title: 'Crime and Punishment', author: 'Fyodor Dostoevsky', shelf: 'next', position: 2 }]))

if (fails) { console.error(`daily-practice: ${fails} of ${checks} checks FAILED`); process.exit(1) }
console.log(`daily-practice: ${checks} checks passed — Whetstone's spec cases for merges, counts, the 5-habit cap, plans, reviews and local times`)
