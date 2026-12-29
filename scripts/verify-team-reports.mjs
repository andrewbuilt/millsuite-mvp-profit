// ============================================================================
// verify-team-reports.mjs — the Team redesign's math + call-out rules
// (2026-11-30). Hand-footed. Run: npx tsx scripts/verify-team-reports.mjs
// ============================================================================
import fs from 'node:fs'
import {
  availableHours, hoursOut, weekdaysBetween, periodRange, clampToToday, hoursByProject, topSlices,
  afterLongWeekend, callOutStats, weeklyTrend, mondayOf,
  isRunaway, entryHours, clockOutAt, defaultClockOut, RUNAWAY_HOURS,
  runawayAlert, runawayAckPatch, runawayFixPatch, ACK_COLUMN,
} from '../lib/team-reports.ts'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log(`  ✓ ${m}`) } else { fail++; console.log(`  ✗ ${m}`) } }
const near = (a, b) => Math.abs(a - b) < 1e-6

console.log('\navailable hours')
const hunter = { id: 'h', name: 'Hunter', user_id: 'u-h', hours_per_week: 40 }
const part = { id: 'p', name: 'Part', user_id: 'u-p', hours_per_week: 30 }
// Week of Mon Nov 23 2026: Thanksgiving Thu 26 + Fri 27 are company holidays.
const ov = [
  { override_date: '2026-11-26', team_member_id: null, department_id: null, hours_reduction: 8, is_full_day: true, reason: 'Thanksgiving' },
  { override_date: '2026-11-27', team_member_id: null, department_id: null, hours_reduction: 8, is_full_day: true, reason: 'Day after' },
  { override_date: '2026-11-24', team_member_id: 'h', hours_reduction: 4, is_full_day: false, reason: 'Call-out — Sick' },
  { override_date: '2026-11-25', team_member_id: 'h', hours_reduction: 0, is_full_day: true, reason: 'PTO' },
  { override_date: '2026-11-23', team_member_id: 'h', hours_reduction: 8, reason: 'Reassigned to CNC' },
]
ok(weekdaysBetween('2026-11-23', '2026-11-29').length === 5, 'a week has 5 weekdays')
ok(hoursOut('h', '2026-11-26', ov, 8) === 8, 'a company holiday takes the whole day')
ok(hoursOut('h', '2026-11-24', ov, 8) === 4, 'a part-day call-out takes its hours')
ok(hoursOut('h', '2026-11-25', ov, 8) === 8, 'a 0-hour / full-day row takes the whole day')
ok(hoursOut('h', '2026-11-23', ov, 8) === 0, '"Reassigned to" rows move people, they don’t take time off')
ok(availableHours(hunter, '2026-11-23', '2026-11-29', ov) === 8 + 4 + 0 + 0 + 0, 'Hunter: 8 Mon + 4 Tue + PTO Wed + two holidays = 12h')
ok(availableHours(part, '2026-11-23', '2026-11-29', ov) === 6 * 3, '30h/week person: 6h a day, 3 working days = 18h')
ok(availableHours({ id: 'x', name: 'X' }, '2026-11-30', '2026-12-04', []) === 40, 'no hours set → the 40h org default')

console.log('\nperiods')
ok(JSON.stringify(periodRange('this_week', '2026-11-30')) === JSON.stringify({ from: '2026-11-30', to: '2026-12-06' }), 'this week = Mon–Sun')
ok(JSON.stringify(periodRange('last_week', '2026-11-30')) === JSON.stringify({ from: '2026-11-23', to: '2026-11-29' }), 'last week')
ok(JSON.stringify(periodRange('this_month', '2026-11-30')) === JSON.stringify({ from: '2026-11-01', to: '2026-11-30' }), 'this month')
ok(JSON.stringify(periodRange('this_quarter', '2026-11-30')) === JSON.stringify({ from: '2026-10-01', to: '2026-12-31' }), 'this quarter')
ok(JSON.stringify(periodRange('custom', '2026-11-30', { from: '2026-11-10', to: '2026-11-05' })) === JSON.stringify({ from: '2026-11-10', to: '2026-11-10' }), 'a backwards custom range collapses to one day')
ok(clampToToday({ from: '2026-11-30', to: '2026-12-06' }, '2026-12-02').to === '2026-12-02', 'available hours stop at today')
ok(mondayOf('2026-11-29') === '2026-11-23' && mondayOf('2026-11-30') === '2026-11-30', 'Sunday belongs to the week before')

console.log('\ntime by job')
const now = Date.parse('2026-11-30T15:00:00')
const E = (id, project_id, mins, running = false) => ({ id, user_id: 'u-h', project_id, subproject_id: null, department_id: null, started_at: running ? '2026-11-30T14:00:00' : '2026-11-30T08:00:00', ended_at: running ? null : '2026-11-30T09:00:00', duration_minutes: mins, notes: null, created_at: '2026-11-30T08:00:00' })
const rows = hoursByProject([E(1, 'acme', 120), E(2, 'acme', 60), E(3, 'batia', 30), E(4, null, 90), E(5, 'kinser', 0, true)], now)
ok(rows[0].projectId === 'acme' && near(rows[0].hours, 3), 'Acme 3h, biggest first')
ok(rows.some((r) => r.projectId === null && near(r.hours, 1.5)), 'time with no job is its own slice (shop time)')
ok(rows.some((r) => r.projectId === 'kinser' && near(r.hours, 1)), 'a running timer counts up to now')
// Shop work (140): a time entry with no project is the person's time all the same.
ok(near(rows.reduce((s, r) => s + r.hours, 0), 3 + 0.5 + 1.5 + 1), 'the rows foot to every hour tracked — shop work included, nothing joined away')
{
  const reports = fs.readFileSync('components/team/TeamReports.tsx', 'utf8')
  ok(/label: r\.projectId \? names\[r\.projectId\] \|\| 'A project' : SHOP_WORK_LABEL/.test(reports), 'time by job labels the no-project row "Shop work"')
  ok(/key: r\.projectId \|\| 'shop'/.test(reports) && /\(e\.project_id \|\| 'shop'\) === picked/.test(reports), 'clicking the Shop work row drills into its clock-ins')
  const data = fs.readFileSync('lib/team-data.ts', 'utf8')
  ok(!/projects!inner|\.not\('project_id'/.test(data), 'the report read never inner-joins projects (a shop row can’t vanish from a person’s total)')
}
const t = topSlices(rows, 2)
ok(t.top.length === 2 && near(t.otherHours, 1.5), 'the rest folds into "Other jobs"')

console.log('\ncall-outs')
const hol = new Set(['2026-11-26', '2026-11-27'])
ok(afterLongWeekend('2026-11-30', hol), 'Mon after Thanksgiving (Thu–Sun off) is after a long weekend')
ok(!afterLongWeekend('2026-11-23', new Set()), 'an ordinary Monday (2 days off) is not')
ok(afterLongWeekend('2026-09-08', new Set(['2026-09-07'])), 'Tue after Labor Day is')
const co = [
  { team_member_id: 'a', start_date: '2026-11-30', end_date: '2026-11-30', kind: 'call_out', pay: 'unpaid', status: 'approved' },
  { team_member_id: 'a', start_date: '2026-11-16', end_date: '2026-11-17', kind: 'call_out', pay: 'pto', status: 'approved' },
  { team_member_id: 'b', start_date: '2026-11-20', end_date: '2026-11-20', kind: 'call_out', pay: null, status: 'approved' },
  { team_member_id: 'b', start_date: '2026-11-18', end_date: '2026-11-18', kind: 'request', pay: null, status: 'approved' },
  { team_member_id: 'b', start_date: '2025-01-06', end_date: '2025-01-06', kind: 'call_out', pay: null, status: 'approved' },
]
const s = callOutStats(co, hol, '2025-12-01', '2026-11-30')
ok(s.total === 3, 'requests and out-of-range rows don’t count')
ok(s.unpaid === 1, 'one unpaid')
ok(s.afterLong === 1, 'one right after a long weekend')
ok(JSON.stringify(s.byWeekday) === JSON.stringify([2, 1, 0, 0, 1]), 'weekday counts are call-out DAYS (Mon 16 + Mon 30, Tue 17, Fri 20)')
ok(s.byPerson.get('a').total === 2 && s.byPerson.get('a').unpaid === 1, 'by person')

console.log('\nweekly trend')
const tr = weeklyTrend(hunter, [{ ...E(9, 'acme', 600), started_at: '2026-11-24T08:00:00', ended_at: '2026-11-24T18:00:00', created_at: '2026-11-24T08:00:00' }], ov, '2026-11-30', 2, 40, now)
ok(tr.length === 2 && tr[0].week === '2026-11-23' && near(tr[0].tracked, 10) && tr[0].available === 12, 'last week: 10h tracked of 12h available')

console.log('\npto rules (lib/pto)')
const pto = fs.readFileSync('lib/pto.ts', 'utf8')
ok(/if \(r\.kind === 'call_out'\) return r\.pay === 'pto'/.test(pto) && /return r\.pay !== 'unpaid'/.test(pto), 'only PTO-paid time spends the balance; undecided call-outs don’t yet')
ok(/\.filter\(\(r\) => r\.status === 'approved' && r\.start_date >= yearStart && spendsPto\(r\)\)/.test(pto), 'the balance uses that rule')
ok(/if \(pay !== 'unpaid'\) patch\.accountant_sent_at = null/.test(pto), 'moving off unpaid clears "accountant told"')
ok(!/mailto:/.test(pto) && /export function accountantText/.test(pto) && !/fetch\(/.test(pto.slice(pto.indexOf('export function accountantText'))), 'the accountant list is plain text to copy — no mailto, nothing sends from the app (2026-12-29)')
const mig = fs.readFileSync('db/migrations/139_callouts_unpaid_accountant.sql', 'utf8')
ok(['kind', 'pay', 'hours', 'why', 'logged_by', 'accountant_sent_at'].every((c) => new RegExp(`ADD COLUMN IF NOT EXISTS ${c}`).test(mig)) && /NOTIFY pgrst, 'reload schema';\s*$/.test(mig.trim()), '139 idempotent + reload')
ok(!/\bUPDATE\b/i.test(mig.replace(/--.*$/gm, '')), '139 rewrites no existing row (every old row reads as a paid request)')

console.log('\nwiring')
const nav = fs.readFileSync('components/top-nav.tsx', 'utf8')
ok(!/href: '\/time'/.test(nav) && !/href: '\/pm', label: 'My day'/.test(nav) && /href: '\/archive'/.test(nav), 'nav: no /time, no My day in Manage, Archive kept (under Projects)')
ok(fs.existsSync('app/(app)/team/people/[memberId]/page.tsx') && fs.existsSync('app/(app)/team/setup/page.tsx') && fs.existsSync('app/(app)/team/former/page.tsx') && fs.existsSync('app/(app)/team/reports/page.tsx'), 'every Team tab has a route')
const sect = fs.readFileSync('components/team/TeamSections.tsx', 'utf8')
ok(/<AccountControls/.test(sect) && /<LifecycleControls/.test(sect) && /<DeptSplitEditor/.test(sect) && /label="Home address"/.test(sect), 'person Settings carries login controls, lifecycle, capacity split and home address')
ok(/address: true/.test(fs.readFileSync('lib/team-merge.ts', 'utf8')) && /address: \(m as/.test(fs.readFileSync('lib/shop-rate-setup.ts', 'utf8')), 'address survives load + merge')
ok(/dept_split:\s*\n?\s*\(m as/.test(fs.readFileSync('lib/shop-rate-setup.ts', 'utf8')), 'a pinned dept split now survives the load allowlist')

console.log('\nclock left running')
{
  const at = (s) => new Date(s).getTime()
  const now = at('2026-11-30T11:35:00')
  const kaleigh = { started_at: new Date('2026-11-25T09:57:00').toISOString(), ended_at: null, duration_minutes: null }
  const today = { started_at: new Date('2026-11-30T07:00:00').toISOString(), ended_at: null, duration_minutes: null }
  const long = { started_at: new Date('2026-11-30T00:30:00').toISOString(), ended_at: null, duration_minutes: null }
  const closed = { started_at: new Date('2026-11-25T07:00:00').toISOString(), ended_at: new Date('2026-11-25T15:00:00').toISOString(), duration_minutes: 480 }
  ok(isRunaway(kaleigh, now), 'open since an earlier day = left running')
  ok(!isRunaway(today, now), 'open since this morning = on the clock')
  ok(isRunaway(long, at('2026-11-30T13:00:00')) && RUNAWAY_HOURS === 12, 'open > 12h on the same day = left running')
  ok(!isRunaway(closed, now), 'a closed entry is never left running')
  ok(entryHours(kaleigh, now) === 0, 'a runaway clock counts 0h (was 121.6h)')
  ok(near(entryHours(today, now), 4 + 35 / 60), 'a live clock still counts up')
  ok(entryHours(closed, now) === 8, 'closed entries count their minutes')
  ok(hoursByProject([{ ...kaleigh, project_id: 'x' }], now).length === 0, 'a runaway clock adds no pie slice')
  const end = clockOutAt(kaleigh.started_at, '15:30')
  ok(end && end.getHours() === 15 && end.getMinutes() === 30 && end.getDate() === 25, 'clock-out lands on the day they clocked in')
  ok(clockOutAt(kaleigh.started_at, '09:00') === null, 'a clock-out before clock-in is refused')
  ok(defaultClockOut(kaleigh.started_at) === '15:30', 'default leave time is 3:30 PM')
  ok(defaultClockOut(new Date('2026-11-25T16:00:00').toISOString()) === '23:59', 'a late clock-in defaults to 8h later, capped at midnight')
}
const today2 = fs.readFileSync('components/team/TeamToday.tsx', 'utf8')
const card = fs.readFileSync('components/team/RunawayCard.tsx', 'utf8')
const fixSrc = fs.readFileSync('components/team/ClockOutFix.tsx', 'utf8')
const ackLib = fs.readFileSync('lib/runaway-ack.ts', 'utf8')
ok(/!isRunaway\(e\) && memberByUser/.test(today2) && /<RunawayCard/.test(today2) && /filter\(\(e\) => !isRunaway\(e\)\)\.map\(\(e\) => e\.user_id\)/.test(today2), 'Today: runaway clocks leave "On the clock now" and "tracked today", and get the card')
ok(/<ClockOutFix/.test(card) && /\.is\('ended_at', null\)/.test(ackLib), 'the card carries the one-step fix, and the fix only closes a clock that is still open')
ok(/<RunawayCard/.test(fs.readFileSync('components/team/PersonView.tsx', 'utf8')) && /loadRunawayRows\(org\.id, \[member\.user_id\]\)/.test(fs.readFileSync('components/team/PersonView.tsx', 'utf8')), 'person Time tab shows the card whatever week the clock started')

console.log('\nclock left running — BOTH sides acknowledge (140)')
{
  const at = (s) => new Date(s).getTime()
  const now = at('2026-12-01T09:40:00')
  const startedAt = new Date('2026-11-30T07:02:00').toISOString()
  const open = { started_at: startedAt, ended_at: null, runaway_ack_manager_at: null, runaway_ack_worker_at: null }
  const a0 = runawayAlert(open, now)
  ok(a0 && a0.open && a0.waitingOn.length === 2, 'a clock left running shows the card, waiting on both sides')
  ok(runawayAlert({ ...open, started_at: new Date('2026-12-01T07:00:00').toISOString() }, now) === null, 'a clock started this morning is not a runaway — no card')
  ok(ACK_COLUMN.manager === 'runaway_ack_manager_at' && ACK_COLUMN.worker === 'runaway_ack_worker_at', 'manager → runaway_ack_manager_at, worker → runaway_ack_worker_at')
  ok(JSON.stringify(Object.keys(runawayAckPatch('worker', 'T'))) === '["runaway_ack_worker_at"]' && JSON.stringify(Object.keys(runawayAckPatch('manager', 'T'))) === '["runaway_ack_manager_at"]', 'Got it writes only your own side’s stamp')

  // Got it on an OPEN clock: seen, but it still needs a clock-out.
  const mgrSaw = { ...open, ...runawayAckPatch('manager', 'T') }
  const a1 = runawayAlert(mgrSaw, now)
  ok(a1 && a1.open && a1.acked.manager && JSON.stringify(a1.waitingOn) === '["worker"]', 'manager pressed Got it: card stays, "waiting on the worker to see this"')
  const bothSawOpen = { ...mgrSaw, ...runawayAckPatch('worker', 'T') }
  const a2 = runawayAlert(bothSawOpen, now)
  ok(a2 && a2.open && a2.waitingOn.length === 0, 'both pressed Got it but the clock is STILL OPEN: the card stays (0h until a human sets the clock-out)')
  ok(entryHours(bothSawOpen, now) === 0, '…and it still counts 0h — acknowledging never closes a clock (no auto-shutoff)')

  // The fix ≠ the other side's acknowledgment.
  const fix = runawayFixPatch(startedAt, '15:30', 'worker', 'u-austin', 'T')
  ok(fix && fix.duration_minutes === 508 && new Date(fix.ended_at).getHours() === 15, 'the worker sets their clock-out: 7:02 AM → 3:30 PM = 508 minutes, on the day they clocked in')
  ok(fix.runaway_ack_worker_at === 'T' && !('runaway_ack_manager_at' in fix), 'the fix stamps the FIXER’s side only — it never touches the manager’s')
  ok(fix.edited_by === 'u-austin' && fix.edited_at === 'T', 'the fix records who set it')
  const workerFixed = { ...open, ...fix }
  const a3 = runawayAlert(workerFixed, now)
  ok(a3 && !a3.open && JSON.stringify(a3.waitingOn) === '["manager"]', 'fixed by the worker: the card STAYS on both sides, waiting on the manager')
  ok(entryHours({ ...workerFixed }, now) === 508 / 60, 'once fixed the hours count')
  ok(runawayAlert({ ...workerFixed, ...runawayAckPatch('manager', 'T2') }, now) === null, 'manager presses Got it → both cleared → the card is gone')
  const mfix = runawayFixPatch(startedAt, '15:30', 'manager', 'u-evan', 'T')
  ok(mfix.runaway_ack_manager_at === 'T' && !('runaway_ack_worker_at' in mfix), 'fixed by the manager: the worker’s side is left for the worker')
  const a4 = runawayAlert({ ...open, ...mfix }, now)
  ok(a4 && !a4.open && JSON.stringify(a4.waitingOn) === '["worker"]', '…so the card stays until the worker presses Got it')
  ok(runawayFixPatch(startedAt, '06:00', 'worker', 'u', 'T') === null, 'a clock-out before the clock-in is refused')
  // Ordinary entries never grow a card.
  ok(runawayAlert({ started_at: startedAt, ended_at: new Date('2026-11-30T15:30:00').toISOString(), runaway_ack_manager_at: null, runaway_ack_worker_at: null }, now) === null, 'an ordinary closed entry (no stamps) has no card')
}
ok(/side === 'manager' \? `Waiting on \$\{workerFirstName\} to see this` : 'Waiting on your manager to see this'/.test(card), 'the manager’s card names who hasn’t seen it ("Waiting on Austin to see this")')
ok(/side="manager"/.test(today2) && /side="manager"/.test(fs.readFileSync('components/team/PersonView.tsx', 'utf8')), 'Team Today + the person Time tab act as the manager side')
const mePage = fs.readFileSync('app/(app)/me/page.tsx', 'utf8')
ok(/<RunawayCard/.test(mePage) && /side="worker"/.test(mePage) && /loadRunawayRows\(orgId, \[userId\]\)/.test(mePage), 'the worker app shows the SAME card for the worker’s own clocks, as the worker side')
ok(/button=\{mine \? 'Set my clock-out' : 'Clock out'\}/.test(card) && /side=\{side\}/.test(card), 'the worker’s fix reads "Set my clock-out" and is the same one-step ClockOutFix')
ok(/save\(entry, time, side, editorId\)/.test(fixSrc) && /runawayFixPatch\(entry\.started_at, time, side, editorId\)/.test(ackLib), 'ClockOutFix writes through the one fix rule')
ok(/\.update\(runawayAckPatch\(side\)\)\.eq\('id', entryId\)\.select\('id'\)/.test(ackLib) && /if \(!data\?\.length\) throw/.test(ackLib), 'Got it reads back; zero rows is a failure')
ok(/and\(\$\{ACK_COLUMN\.manager\}\.not\.is\.null,\$\{ACK_COLUMN\.worker\}\.is\.null\),and\(\$\{ACK_COLUMN\.manager\}\.is\.null,\$\{ACK_COLUMN\.worker\}\.not\.is\.null\)/.test(ackLib), 'the read also pulls fixed entries exactly one side has seen')
ok(/if \(pre140\) open = await scope\(BASE_COLS\)/.test(ackLib), 'before 140 is on the database it falls back to open clocks only (today’s behaviour)')
ok(!/ended_at|duration_minutes/.test(ackLib.slice(ackLib.indexOf('export async function ackRunaway'), ackLib.indexOf('export async function fixRunawayClock'))), 'Got it never writes a clock-out')

console.log(`\n${fail ? 'FAIL' : 'PASS'} — ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
