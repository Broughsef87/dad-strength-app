// Practice library card labels (FOR-418, Andrew 2026-12-15: "Merge? Morning? …
// this whole section isn't super clear on how to use it").
// Its own file, so reverting the labels does not take the check with it.
// The page is a signed-in client component, so this reads its source; the
// keep-both rule itself runs in practice-actions.mjs.
import { readFileSync } from 'node:fs'

const page = readFileSync(new URL('../../src/app/practice/page.tsx', import.meta.url), 'utf8')
const route = readFileSync(new URL('../../src/app/api/practice/action/route.ts', import.meta.url), 'utf8')
let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }
const buttonTexts = [...page.matchAll(/<button\b[^>]*>([^<]*(?:\{[^}]*\}[^<]*)*)<\/button>/g)].map(m => m[1].trim())

ok('no bare "merge" button: the action names what it combines with', !buttonTexts.some(t => /^merge\b/i.test(t)) && /Combine with \{nameOf\(askOther\)\}<\/button>/.test(page))
ok('combine sits in the similar-items box, right under "Looks similar to"', /Looks similar to[\s\S]{0,600}Combine with/.test(page))
ok('keep both is offered beside combine and posts keep_both', /action: 'keep_both'[^>]*>Keep both<\/button>/.test(page) && /z\.literal\('keep_both'\)/.test(route))
ok('try reads "Try for 7 days" from the config, not a typed number', /Try for \{TRIAL\} days/.test(page) && /trialDays: TRIAL/.test(page))
ok('the slot picker is labelled "When:" and only opens after try', /htmlFor=\{`slot-\$\{i\.id\}`\}>When:<\/label>/.test(page) && /picking === i\.id && swap\?\.itemId !== i\.id[\s\S]{0,500}When:/.test(page))
ok('the picker says how much room the stack has', /in use\./.test(page) && /Your stack is full \(\$\{CAP\} of \$\{CAP\}\)/.test(page))
ok('a full stack names the habit that comes out before the swap', /takes out <b[^>]*>\{swap\.out\.title\}<\/b>[\s\S]{0,700}Swap them/.test(page))
ok('drop says "Drop" and leaves an undo toast', /dropItem\(key, i\.id, i\.status\)\}>Drop<\/button>/.test(page) && /role="status"[\s\S]{0,600}>Undo<\/button>/.test(page) && /to: 'inbox'/.test(page))
ok('the inbox explainer renders when the inbox has cards', /counts\.inbox > 0 && \([\s\S]{0,200}Each card is an idea from something you dropped in\. Try it, combine it with a similar one, or drop it\./.test(page))
ok('no aria-label that says something different from the visible text', ![...page.matchAll(/aria-label=\{`merge into/g)].length)
ok('the stack meter reads the cap from the config', /of \{CAP\}<\/p>/.test(page) && !/of 5<\/p>/.test(page))

ok('undo is offered only for an inbox card, and a failed undo keeps the toast up', /from === 'inbox'\s*\n?\s*\? \{ text: 'Dropped\.', undoId: id \}/.test(page) && /else setToast\(\{ text: 'Undo didn\\'t go through/.test(page))
ok('a stale undo does nothing unless the card is still dropped', /const undoDrop[\s\S]{0,250}\?\.status !== 'dropped'\) \{ setToast\(null\); return \}/.test(page))
console.log(`practice-card-labels: ${checks - fails}/${checks} checks passed`)
if (fails) process.exit(1)
