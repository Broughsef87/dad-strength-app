// Recovery by day (FOR-535): saved on the day's own row, counted for the week,
// marked in the month tracker, and opened by the training box. Its own file, so
// reverting the feature does not take the check with it.
import { readFileSync } from 'node:fs'
process.env.TZ = 'America/Denver'
const { readRecovery, recoveryWeek, recoveryCounts, RECOVERY_KEYS } = await import('../../src/lib/recovery.ts')
const { monthRows } = await import('../../src/lib/month.ts')
const { isTrainingHabit, findTrainingHabit } = await import('../../src/lib/today.ts')

let checks = 0, fails = 0
const ok = (label, cond) => { checks++; if (!cond) { fails++; console.log(`FAIL  ${label}`) } }
const src = (p) => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8')
const day = (date, recovery) => ({ date, spirit_state: null, mind_state: { objectives: ['x'], recovery } })

ok('only a true flag on a known session counts', readRecovery({ recovery: { sauna: true, cold: false, hips: null, foam: 'true', nap: true } }).join() === 'sauna')
ok('no record is nothing done', [null, undefined, {}, { recovery: null }, { recovery: ['cold'] }, { recovery: 'cold' }].every(m => readRecovery(m).length === 0))
ok('Sunday ends the week it is in, Monday starts the next', recoveryWeek(new Date(2026, 11, 27, 23, 59)).join().startsWith('2026-12-21') && recoveryWeek(new Date(2026, 11, 28, 0, 1))[0] === '2026-12-28')
ok('the week is seven days across a clock change', new Set(recoveryWeek(new Date(2027, 2, 14, 3, 30))).size === 7)
{
  const c = recoveryCounts([day('2026-12-21', { sauna: true, cold: true }), day('2026-12-23', { sauna: true }), day('2026-12-20', { sauna: true })], recoveryWeek(new Date(2026, 11, 24)))
  ok('the week counts each day once per session, and not last week', c.by.sauna === 2 && c.by.cold === 1 && c.total === 3)
}
{
  const rows = (days, now, extra = {}) => monthRows({ month: { y: now.getFullYear(), m: now.getMonth() + 1 }, stack: [], ticks: [], sessions: [], hasProgram: true, days, now, ...extra }).find(r => r.key === 'recovery')
  const jan = rows([day('2027-01-02', { sauna: true, cold: true }), day('2027-01-03', { cold: false })], new Date(2027, 0, 4, 9))
  ok('any session marks its day, once; a taken-back one does not', jan.marks[1] === 'done' && jan.marks[2] === 'open' && jan.done === 1)
  ok('recovery sits with training', jan.slot === 'training')
  const dec = rows([day('2026-12-27', { hips: true })], new Date(2026, 11, 28, 9))
  ok('days before recovery was saved by day are blank, not missed', dec.marks[25] === 'off' && dec.marks[26] === 'done' && dec.of === 1)
  ok('a month before then has no recovery row', !rows([], new Date(2026, 10, 20)))
  ok('no program and no recovery: no row', !rows([], new Date(2027, 0, 4), { hasProgram: false }))
}
const t = (title, slot = 'training') => isTrainingHabit({ title, slot })
ok('the training box is known by its words or its bare length', t('About 90 minutes, most days') && t('Lift before lunch') && t('90 min') && t('Work out'))
ok('the other midday habits are not it', !t('Daily session in the Li app: https://li-mandarin.vercel.app') && !t('Ten minute walk after lunch') && !t('20 minutes of Mandarin') && !t('Read 10 pages'))
ok('only how often or when may follow a bare length (FOR-540)',
  ['90 minutes a day', '60-90 min, 5 days a week', '1 hour before lunch', '~45 min daily', '90 minutes (weekdays)', 'at least 30 minutes every day',
    '1 hour every other day', '90 minutes twice a week', '1 hour before dinner', '45 min 3x per week', '60 minutes on Monday, Wednesday and Friday', '1 hour in the morning'].every(x => t(x)) &&
  ['20 minutes learning Spanish', '20 minutes Mandarin', '15 min nap', '10 minutes outside', '30 minutes a day of Spanish', '2 hours deep work', '2 hours work', '20 minutes on the bike', '10 minutes in the Word', '15 minutes after dinner walk'].every(x => !t(x)))
{
  const h = (practiceId, title) => ({ practiceId, title, slot: 'training' })
  ok('a habit that says training beats a bare length above it', findTrainingHabit([h('a', '20 minutes a day'), h('b', 'Lift')])?.practiceId === 'b')
  ok('a bare length is used when nothing says training', findTrainingHabit([h('x', 'Read'), h('a', '90 minutes')])?.practiceId === 'a' && findTrainingHabit([h('x', 'Read')]) === undefined)
}
ok('a length of time in another slot is not training', !t('About 20 minutes in bed, every night', 'night'))

const card = src('components/TodayCard.tsx'), rec = src('components/RecoveryProtocol.tsx'), dash = src('app/dashboard/page.tsx'), train = src('app/train/page.tsx')
ok('checking the training box opens recovery and keeps the group open', /if \(h\.practiceId === findTrainingHabit\(habits\)\?\.practiceId\) \{\s*setRecoveryOpen\(done\)[\s\S]{0,160}setUnfolded\(u => new Set\(u\)\.add\(h\.slot\)\)/.test(card))
ok('a habit, recovery and evening save each refresh the month card', (card.match(/onDayChanged\(\)/g) ?? []).length >= 3 && /<RecoveryProtocol bare onSaved=\{onDayChanged\}/.test(card) && /<EveningReview onSaved=\{dayChanged\}/.test(dash) && /<MonthCard refresh=\{dayNonce \+ protocolTick\}/.test(dash))
ok('each session is written at its own path, on the day', /patchCheckin\('mind_state', day, \[\{ path: \['recovery', key\], value: done \}\]\)/.test(rec))
ok('nothing still writes the weekly count', !/user_recovery_checks/.test(rec + card + dash + train))
ok('the screen list and the saved keys are the same', RECOVERY_KEYS.every(k => new RegExp(`\\b${k}: \\{ name:`).test(rec)))
ok('home holds the load inside the program card; maxes and recovery are on Train', /<WeekPulse compact inset \/>/.test(dash) && !/<MaxTrend|<RecoveryProtocol/.test(dash) && /<MaxTrend/.test(train) && /<RecoveryProtocol/.test(train) && !/RecordsBoard/.test(train))

console.log(fails ? `${fails} of ${checks} checks FAILED` : `${checks} checks, 0 failures`)
process.exit(fails ? 1 : 0)
