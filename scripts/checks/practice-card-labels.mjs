// Practice idea cards (FOR-418, Andrew 2026-12-15: "Merge? Morning? … this
// whole section isn't super clear on how to use it"; simplified in FOR-455 per
// Loupe's H1/H2). Its own file, so reverting the cards does not take the check
// with it. The page is a signed-in client component, so this reads its source;
// the keep-both and try rules themselves run in practice-actions.mjs.
import { readFileSync } from 'node:fs'

const page = readFileSync(new URL('../../src/app/practice/page.tsx', import.meta.url), 'utf8')
const route = readFileSync(new URL('../../src/app/api/practice/action/route.ts', import.meta.url), 'utf8')
let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }
const buttonTexts = [...page.matchAll(/<button\b[^>]*>([^<]*(?:\{[^}]*\}[^<]*)*)<\/button>/g)].map(m => m[1].trim())
const card = page.slice(page.indexOf('data-check="idea-card"'), page.indexOf('</article>'))

// One button and a ··· menu (Whetstone criterion 2, Loupe H1).
ok('the card\'s one button reads "Try for 7 days · n of 5" from the config', /const tryLabel = `Try for \$\{TRIAL\} days · \$\{stackCount\(stack\.length, CAP\)\}`/.test(page) && /trialDays: TRIAL/.test(page) && /\{tryLabel\}<\/button>/.test(card))
ok('try shows only where there is a practice to try: inbox, read, with a practice', /const canTry = i\.status === 'inbox' && !!i\.practice_what && read/.test(page) && /\{canTry && picking !== i\.id && \(/.test(card))
ok('the ··· menu is a 48px button holding combine, drop and full notes', /h-12 w-12[^>]*aria-label="More"/.test(card) && /Combine with \{nameOf\(pairOther\)\}<\/button>/.test(card) && /dropItem\(key, i\.id, i\.status\) \}\}>Drop<\/button>/.test(card) && /'Hide notes' : 'Full notes'/.test(card))
ok('similar pairs use "They\'re different" (keep_both); "Keep both" is only for two ideas that disagree', !/Keep both/.test(page.replace(/data-check="disagree-review"[\s\S]*?shown\.length === 0/, '')) && /action: 'keep_both'[^>]*>They&apos;re different<\/button>/.test(page) && /z\.literal\('keep_both'\)/.test(route))
ok('similar pairs get one Review prompt, not a box on every card', /data-check="similar-review"/.test(page) && /ideas look like ones you have/.test(page) && !/Looks similar to/.test(card))
ok('no bare "merge" button', !buttonTexts.some(t => /^merge\b/i.test(t)))
// After try, and a full stack.
ok('after try: "In your stack. We\'ll ask on day 7 whether to keep it."', /In your stack\. We'll ask on day \$\{TRIAL\} whether to keep it\./.test(page))
ok('the slot question opens only after try, and each slot starts the try', /picking === i\.id && swap\?\.itemId !== i\.id[\s\S]{0,300}When will you do it\?[\s\S]{0,400}startTry\(key, i\.id, sl\)/.test(page))
ok('a full stack names the habit that comes out before the swap', /<SwapPicker[\s\S]{0,200}out=\{swap\.out\}[\s\S]{0,400}disabled=\{busy !== null \|\| !swap\.out\}[\s\S]{0,200}Swap them/.test(page) && /Your stack is full \(\$\{stackCount\(stack\.length, CAP\)\}\)/.test(page))
ok('a full stack also offers adding without swapping (FOR-569), and the server takes that choice', /startTry\(key, i\.id, swap\.slot, undefined, swap\.separate, true\)\}>Add without swapping<\/button>/.test(page) && (route.match(/over: z\.boolean\(\)\.optional\(\)/g) ?? []).length === 2 && (route.match(/b\.over\)/g) ?? []).length === 2)
ok('the stack says "stop this habit", not "drop"', /drop: true \}\)\}>stop this habit<\/button>/.test(page))
// Short card (Loupe H2): one idea line, the practice line, the rest behind notes.
ok('the card shows one idea and the practice line; the rest is in full notes', /i\.core_ideas\[0\] && <p[^>]*line-clamp-2/.test(card) && /\{showNotes && \([\s\S]*i\.core_ideas\.map/.test(card))
// Undo and the explainer (FOR-418).
ok('undo is offered only for an inbox card, and a failed undo keeps the toast up', /from === 'inbox'\s*\n?\s*\? \{ text: 'Dropped\.', undoId: id \}/.test(page) && /else setToast\(\{ text: 'Undo didn\\'t go through/.test(page))
ok('a stale undo does nothing unless the card is still dropped', /const undoDrop[\s\S]{0,250}\?\.status !== 'dropped'\) \{ setToast\(null\); return \}/.test(page))
ok('the new-ideas explainer renders when the inbox has cards', /counts\.inbox > 0 && \([\s\S]{0,200}Each card is an idea from something you dropped in\./.test(page))
ok('the stack meter reads the cap from the config', /of \{CAP\}<\/>\}<\/p>/.test(page) && !/of 5<\/p>/.test(page))
// Nothing on /practice is a checkbox now (Loupe H3): ticking is on home.
ok('no checkboxes on /practice', !/type="checkbox"|aria-pressed=\{on\}|CheckCircle2/.test(page))
console.log(`practice-card-labels: ${checks - fails}/${checks} checks passed`)
if (fails) process.exit(1)
