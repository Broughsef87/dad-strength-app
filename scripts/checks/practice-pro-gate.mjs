// Daily Practice is Pro (FOR-422). Runs requirePro against each kind of
// account, then checks both practice API routes call it before doing work,
// the page sits behind PremiumGate, the nav has the tab and the upgrade modal
// names the feature. Its own file, so reverting the feature keeps the check.
import { readFileSync } from 'node:fs'
const { requirePro } = await import('../../src/lib/entitlements.ts')

let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }
const db = (profile) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: profile }) }) }) }) })
const status = async (profile) => (await requirePro(db(profile), 'u1'))?.status ?? 'allowed'
const day = 86_400_000

ok('free account is refused (402)', await status({ subscription_tier: 'free', subscription_status: null, grace_until: null, founder_pass: false }) === 402)
ok('no profile is refused (402)', await status(null) === 402)
ok('active Pro is allowed', await status({ subscription_tier: 'pro', subscription_status: 'active', grace_until: null, founder_pass: false }) === 'allowed')
ok('founder pass is allowed', await status({ subscription_tier: 'free', subscription_status: null, grace_until: null, founder_pass: true }) === 'allowed')
ok('past due inside grace is allowed', await status({ subscription_tier: 'pro', subscription_status: 'past_due', grace_until: new Date(Date.now() + day).toISOString(), founder_pass: false }) === 'allowed')
ok('past due after grace is refused (402)', await status({ subscription_tier: 'pro', subscription_status: 'past_due', grace_until: new Date(Date.now() - day).toISOString(), founder_pass: false }) === 402)

const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
for (const route of ['src/app/api/practice/drop-in/route.ts', 'src/app/api/practice/action/route.ts']) {
  // The handler itself: a helper above it may hold the parsing (FOR-417).
  const s = read(route).split('export async function POST')[1] ?? ''
  const work = s.search(/safeParse\(|readInput\(/)
  const gate = s.indexOf('await requirePro(supabase, user.id)')
  ok(`${route} gates on Pro after sign-in and before any work`, gate > s.indexOf('auth.getUser()') && /if \(gate\) return gate/.test(s) && gate >= 0 && work > gate)
}
const page = read('src/app/practice/page.tsx')
ok('the page sits behind PremiumGate', /<PremiumGate feature=/.test(page))
ok('the desktop header links practice', /navItem\('practice', '\/practice', 'practice'\)/.test(read('src/components/AppHeader.tsx')))
ok('the bottom nav has the practice tab', /\{ id: 'practice', label: 'practice', path: '\/practice', icon: \w+ \}/.test(read('src/components/BottomNav.tsx')))
ok('the upgrade modal names Daily Practice', /^\s*'Daily Practice — /m.test(read('src/components/UpgradeModal.tsx')))

if (fails) { console.error(`practice-pro-gate: ${fails} of ${checks} checks FAILED`); process.exit(1) }
console.log(`practice-pro-gate: ${checks} checks passed — free, founder, Pro and past-due grace against requirePro; both routes gated server-side`)
