// ============================================================================
// verify-morning-greeting.mjs — the worker app's morning message (2026-12-01)
// Hand-footed. Run: npx tsx scripts/verify-morning-greeting.mjs   (no database)
// ============================================================================
import fs from 'node:fs'
import {
  morningGreeting, lastWorkday, isSkippedDay, fmtGreetingHours, dayPhrase, greetingSeen, greetingStampKey,
  GREETING_TARGET_HOURS, GREETING_LOOKBACK_DAYS,
} from '../lib/morning-greeting.ts'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log(`  ✓ ${m}`) } else { fail++; console.log(`  ✗ ${m}`) } }

// Fri Dec 4 · Sat 5 · Sun 6 · Mon Dec 7 · Tue Dec 8, 2026.
const E = (day, start, minutes, project_id = 'p1') => {
  const s = new Date(`${day}T${start}:00`)
  return { started_at: s.toISOString(), ended_at: new Date(s.getTime() + minutes * 60000).toISOString(), duration_minutes: minutes, created_at: s.toISOString(), project_id }
}
const holiday = (day) => ({ override_date: day, team_member_id: null, department_id: null, hours_reduction: 8, is_full_day: true, reason: 'Holiday' })
const base = { firstName: 'Austin', memberId: 'a', overrides: [], timeOff: [], dailyHours: 8 }
const g = (o) => morningGreeting({ ...base, nowMs: new Date(`${o.today}T07:05:00`).getTime(), ...o })

console.log('\nthe last workday')
ok(lastWorkday('2026-12-07', 'a', [], [], 8) === '2026-12-04', 'Monday reviews Friday (the weekend is skipped)')
ok(lastWorkday('2026-12-08', 'a', [], [], 8) === '2026-12-07', 'Tuesday reviews Monday')
ok(lastWorkday('2026-12-06', 'a', [], [], 8) === '2026-12-04', 'opened on a Sunday: still Friday')
ok(lastWorkday('2026-12-08', 'a', [holiday('2026-12-07')], [], 8) === '2026-12-04', 'a company holiday Monday is skipped → Friday')
const ptoRow = { override_date: '2026-12-07', team_member_id: 'a', hours_reduction: 0, is_full_day: true, reason: 'PTO' }
ok(lastWorkday('2026-12-08', 'a', [ptoRow], [], 8) === '2026-12-04', 'their own approved full-day PTO Monday is skipped → Friday')
ok(lastWorkday('2026-12-08', 'b', [ptoRow], [], 8) === '2026-12-07', 'someone ELSE’s PTO doesn’t skip your day')
const req = { team_member_id: 'a', start_date: '2026-12-07', end_date: '2026-12-07', status: 'approved', hours: null }
ok(lastWorkday('2026-12-08', 'a', [], [req], 8) === '2026-12-04', 'an approved full-day request counts even without its capacity row')
ok(lastWorkday('2026-12-08', 'a', [], [{ ...req, status: 'pending' }], 8) === '2026-12-07', 'a PENDING request is not time off yet')
ok(lastWorkday('2026-12-08', 'a', [], [{ ...req, hours: 4 }], 8) === '2026-12-07', 'a part-day (4h) request is still a workday')
ok(lastWorkday('2026-12-08', 'a', [{ ...ptoRow, hours_reduction: 4, is_full_day: false }], [], 8) === '2026-12-07', 'a 4h part-day capacity row is still a workday')
ok(isSkippedDay('2026-12-05', 'a', [], [], 8) && !isSkippedDay('2026-12-04', 'a', [], [], 8), 'Saturday is skipped; a plain Friday is not')
const shutdown = Array.from({ length: 20 }, (_, i) => { const d = new Date(2026, 11, 20 - i, 12); return holiday(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`) })
ok(lastWorkday('2026-12-21', 'a', shutdown, [], 8) === null && GREETING_LOOKBACK_DAYS === 14, 'nothing in the last 14 days → no workday')

console.log('\nthe message')
const thanks = g({ today: '2026-12-07', entries: [E('2026-12-04', '07:00', 540)] })
ok(thanks.kind === 'thanks' && thanks.text === 'Good morning Austin. Thank you for tracking 9 hours on Friday!', 'Fri 9h, opened Monday → "Thank you for tracking 9 hours on Friday!"')
const review = g({ today: '2026-12-07', entries: [E('2026-12-04', '07:00', 360)] })
ok(review.kind === 'review' && review.text === 'Good morning Austin. You only tracked 6 hours on Friday. Please take a second to review your time.', 'Fri 6h, opened Monday → "You only tracked 6 hours on Friday. Please take a second to review your time."')
ok(review.day === '2026-12-04' && review.weekday === 'Friday', 'the review link knows which day to open')
const yest = g({ today: '2026-12-08', entries: [E('2026-12-07', '07:00', 510)] })
ok(yest.text === 'Good morning Austin. Thank you for tracking 8.5 hours yesterday!', 'Mon 8.5h, opened Tuesday → "…8.5 hours yesterday!" (only literally yesterday says yesterday)')
const pto = g({ today: '2026-12-08', entries: [E('2026-12-04', '07:00', 540)], overrides: [ptoRow], timeOff: [req] })
ok(pto.kind === 'thanks' && pto.day === '2026-12-04' && / on Friday!$/.test(pto.text), 'PTO Monday (0h tracked) is skipped, not scolded — Tuesday thanks them for Friday')
const shop = g({ today: '2026-12-07', entries: [E('2026-12-04', '07:00', 420), E('2026-12-04', '14:30', 120, null)] })
ok(shop.kind === 'thanks' && shop.hours === 9, 'shop work counts: 7h on a job + 2h Shop work = 9h → thank you')
ok(g({ today: '2026-12-07', entries: [E('2026-12-04', '07:00', 480)] }).kind === 'thanks' && GREETING_TARGET_HOURS === 8, 'exactly 8h is a thank-you')
ok(g({ today: '2026-12-07', entries: [E('2026-12-04', '07:00', 474)] }).kind === 'review', '7.9h is under 8')
const nearly = g({ today: '2026-12-07', entries: [E('2026-12-04', '07:00', 478)] })
ok(nearly.kind === 'thanks' && nearly.text.includes('8 hours'), '7.97h reads "8 hours", so it is thanked — the message never says "only 8 hours"')
const zero = g({ today: '2026-12-08', entries: [] })
ok(zero.kind === 'review' && zero.text.includes('You only tracked 0 hours yesterday'), 'a real workday with nothing tracked asks for a review')
ok(g({ today: '2026-12-21', entries: [], overrides: shutdown }) === null, 'no workday to talk about → no message')
ok(g({ today: '2026-12-08', entries: [], startDate: '2026-12-08' }) === null, 'their first day: no message about a day before they started')
// Weekend work doesn't turn Saturday into the subject, and isn't added to Friday.
const sat = g({ today: '2026-12-07', entries: [E('2026-12-04', '07:00', 360), E('2026-12-05', '08:00', 240)] })
ok(sat.day === '2026-12-04' && sat.hours === 6, 'Saturday hours aren’t folded into Friday')
// A clock left running that day counts 0 (same rule as the reports).
const run = g({ today: '2026-12-07', entries: [{ started_at: new Date('2026-12-04T07:00:00').toISOString(), ended_at: null, duration_minutes: 0, created_at: new Date('2026-12-04T07:00:00').toISOString() }] })
ok(run.kind === 'review' && run.hours === 0, 'a clock left running on Friday counts 0h until it’s fixed')
ok(fmtGreetingHours(1) === '1 hour' && fmtGreetingHours(8.04) === '8 hours' && fmtGreetingHours(7.25) === '7.3 hours', 'hours read plainly, one decimal at most')
ok(dayPhrase('2026-12-04', '2026-12-07') === 'on Friday' && dayPhrase('2026-12-07', '2026-12-08') === 'yesterday' && dayPhrase('2026-11-25', '2026-12-07') === 'on Wednesday, Nov 25', 'yesterday / on Friday / on Wednesday, Nov 25')

console.log('\nonce per day, in the browser')
ok(greetingSeen('2026-12-07', '2026-12-07') && !greetingSeen('2026-12-04', '2026-12-07') && !greetingSeen(null, '2026-12-07'), 'dismissed today = quiet today; a new day shows again')
ok(greetingStampKey('u1') !== greetingStampKey('u2'), 'the stamp is per login (a shared tablet doesn’t silence the next person)')
const me = fs.readFileSync('app/(app)/me/page.tsx', 'utf8')
ok(/const today = keyOf\(new Date\(\)\)/.test(me) && /window\.localStorage\.getItem\(greetingStampKey\(userId\)\)/.test(me), 'the day is the device’s local day, computed on load')
ok(/window\.localStorage\.setItem\(greetingStampKey\(userId\), keyOf\(new Date\(\)\)\)/.test(me), 'dismissing stamps today')
ok(/loadEntries\(orgId, from, to, \[userId\]\)/.test(me) && /loadOverrides\(orgId, from, to\)/.test(me), 'it reads the person’s own entries (no project filter — shop work included) + the days off')
ok(/\.catch\(\(\) => \{\}\)/.test(me.slice(me.indexOf('// ── Morning greeting ──'), me.indexOf('function dismissGreeting'))), 'a failed load shows nothing rather than a wrong message')
ok(/setReviewDay\(day\)\s*\n\s*setTab\('history'\)/.test(me) && /focusDay=/.test(me), 'the review link opens History narrowed to that day')
ok(!fs.existsSync('app/api/morning-greeting') && !/cron|schedule/i.test(fs.readFileSync('lib/morning-greeting.ts', 'utf8').replace(/no cron/gi, '')), 'no cron, no server piece')
const users = fs.readdirSync('app', { recursive: true }).filter((f) => /\.tsx$/.test(String(f)) && /<MorningGreeting/.test(fs.readFileSync(`app/${f}`, 'utf8'))).map(String).sort()
ok(JSON.stringify(users) === JSON.stringify(['(app)/me/page.tsx', 'dev/morning-greeting/page.tsx']), 'worker app only (plus its dev fixture)')

console.log(`\n${fail ? 'FAIL' : 'PASS'} — ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
