// ============================================================================
// verify-shop-work.mjs — Shop work on the time clock (migration 140)
// Run: npx tsx scripts/verify-shop-work.mjs        (pure + static, no database)
// ============================================================================
// Shop work is a time_entries row with kind = 'shop' and NO project. Two
// promises, and this pins both:
//   1. It COUNTS for the person: their day, their week, Team Reports' pie.
//   2. It NEVER reaches a project: P&L, tracked vs estimated, the projects
//      board, the engineering board's tracked band, closed jobs.
// (2) is proven per reader: every project-side read of time_entries filters by
// project_id / subproject_id, and a NULL can't match either filter — so each
// reader is named here, and a new unfiltered read fails this script.
// ============================================================================
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { SHOP_WORK_LABEL, isShopEntry, jobLabel, clockInRow, needsMigration140 } from '../lib/shop-work.ts'
import { hoursByProject, entryHours, entryDay, weeklyTrend } from '../lib/team-reports.ts'
import { weekBar } from '../lib/time-filters.ts'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log(`  ✓ ${m}`) } else { fail++; console.log(`  ✗ ${m}`) } }
const near = (a, b) => Math.abs(a - b) < 1e-6
const read = (f) => fs.readFileSync(f, 'utf8')

console.log('\nthe clock-in row')
const shop = clockInRow({ orgId: 'o', userId: 'u', projectId: null, subprojectId: 's1', departmentId: 'd1', startedAt: '2026-12-01T13:00:00Z' })
ok(shop.kind === 'shop' && shop.project_id === null, 'shop work writes kind = shop and no project')
ok(shop.subproject_id === null && shop.department_id === null, 'shop work carries no subproject or department (so no per-sub or per-dept actuals can pick it up)')
ok(shop.ended_at === null && shop.duration_minutes === 0, 'it is a normal running row (ended_at NULL)')
const proj = clockInRow({ orgId: 'o', userId: 'u', projectId: 'p1', subprojectId: 's1', departmentId: 'd1', startedAt: '2026-12-01T13:00:00Z' })
ok(proj.project_id === 'p1' && proj.subproject_id === 's1' && proj.department_id === 'd1', 'a project clock-in is unchanged')
ok(!('kind' in proj), 'a project clock-in does not send `kind` — it keeps working before 140 is on the database')
ok(needsMigration140({ code: '23502' }) && needsMigration140({ code: 'PGRST204' }) && !needsMigration140({ code: '23514' }), 'a pre-140 database is recognised (NOT NULL / no kind column), a CHECK refusal is not')
ok(isShopEntry({ project_id: null }) && !isShopEntry({ project_id: 'p1' }), 'a shop entry is one with no project')
ok(jobLabel(null, () => 'x') === 'Shop work' && jobLabel('p1', () => 'Hunt') === 'Hunt' && jobLabel('gone', () => null) === 'Job' && SHOP_WORK_LABEL === 'Shop work', 'labels: no project reads "Shop work", never "Job" or "Unknown"')

console.log('\nit counts for the person')
// Austin, Tue Dec 1 2026: 5h on Hunt, 2h on Leonard, 1.5h shop work.
const now = Date.parse('2026-12-01T17:00:00')
const E = (id, project_id, start, mins) => ({ id, user_id: 'u-a', project_id, subproject_id: null, department_id: null, started_at: `2026-12-01T${start}:00`, ended_at: new Date(Date.parse(`2026-12-01T${start}:00`) + mins * 60000).toISOString(), duration_minutes: mins, notes: null, created_at: `2026-12-01T${start}:00` })
const day = [E('1', 'hunt', '07:00', 300), E('2', 'leonard', '12:00', 120), E('3', null, '14:00', 90)]
const dayTotal = day.filter((e) => entryDay(e) === '2026-12-01').reduce((s, e) => s + entryHours(e, now), 0)
ok(near(dayTotal, 8.5), 'the person’s day totals 8.5h — 7h of jobs + 1.5h shop work')
const slices = hoursByProject(day, now)
ok(slices.length === 3 && slices.some((r) => r.projectId === null && near(r.hours, 1.5)), 'Team Reports time-by-job has its own 1.5h row for shop work')
ok(near(slices.reduce((s, r) => s + r.hours, 0), dayTotal), 'the report rows foot to the person’s total (nothing dropped)')
const running = { ...E('4', null, '15:00', 0), ended_at: null }
ok(near(entryHours(running, now), 2), 'a running shop-work clock counts up to now like any other')
const tr = weeklyTrend({ id: 'a', name: 'Austin', hours_per_week: 40 }, day, [], '2026-11-30', 1, 40, now)
ok(near(tr[0].tracked, 8.5), 'the weekly tracked-vs-available trend includes shop hours')
ok(weekBar(day.reduce((s, e) => s + e.duration_minutes, 0), 0, 40).total === 510, 'the worker’s own week bar counts all 510 minutes')

console.log('\nthe person-side reads never filter by project')
const wt = read('lib/worker-time.ts')
for (const fn of ['loadActiveEntry', 'loadEntriesInRange', 'loadRecentEntries']) {
  const body = wt.slice(wt.indexOf(`export async function ${fn}`), wt.indexOf('\n}\n', wt.indexOf(`export async function ${fn}`)))
  ok(/\.eq\('user_id', userId\)/.test(body) && !/project_id|projects\(/.test(body), `${fn}: by user, no project filter or join`)
}
const td = read('lib/team-data.ts')
const le = td.slice(td.indexOf('export async function loadEntries'), td.indexOf('export async function loadOverrides'))
ok(!/\.eq\('project_id'|\.in\('project_id'|projects!inner|\.not\('project_id'/.test(le), 'Team loadEntries (reports, person tabs): no project filter, no inner join')
ok(/ids\.filter\(Boolean\)/.test(td), 'loadProjectNames skips the missing project instead of querying for null')
const tw = read('components/team/TeamWorkspace.tsx')
ok(/\.select\('user_id, duration_minutes, started_at'\)/.test(tw), 'Team week bars sum by login only')
ok(/project_id \? names\.get\(e\.project_id\) \|\| null : SHOP_WORK_LABEL/.test(tw), 'the clocked-in dot names Shop work')
ok(/SHOP_WORK_LABEL/.test(read('components/team/TeamReports.tsx')) && /SHOP_WORK_LABEL/.test(read('components/team/PersonView.tsx')) && /SHOP_WORK_LABEL/.test(read('components/team/TeamToday.tsx')), 'Team Reports, the person pie/Time tab and Team Today all label it "Shop work"')
ok(/project:projects\(id, name, stage\)/.test(read('app/(app)/time/page.tsx')) && !/projects!inner/.test(read('app/(app)/time/page.tsx')), 'desktop /time embeds the project as a LEFT join (shop rows stay in the list)')

console.log('\nit never reaches a project — every project-side reader, by name')
// For each file: every READ of time_entries must carry a project_id or
// subproject_id filter (a NULL matches neither .eq nor .in).
const projectReaders = {
  'lib/actual-hours.ts': 2,                       // per-sub actuals + loadProjectActuals → P&L panel, tracked vs est, /me sub cards
  'lib/project-rollup.ts': 1,                     // projects.actual_total
  'app/api/project-outcome/route.ts': 1,          // closed-job outcome
  'app/(app)/projects/page.tsx': 1,               // projects board tracked hours
  'components/project/TimeDashboardModal.tsx': 1, // project time dashboard
  'lib/closed-jobs.ts': 2,                        // open-clock gate + suggestions
}
for (const [file, n] of Object.entries(projectReaders)) {
  const src = read(file)
  const reads = [...src.matchAll(/from\('time_entries'\)([\s\S]{0,260})/g)].map((m) => m[1]).filter((t) => /^\s*\.select\(/.test(t))
  const filtered = reads.filter((t) => /\.(eq|in)\('(project_id|subproject_id)'/.test(t))
  ok(reads.length === n && filtered.length === n, `${file}: ${n} read${n > 1 ? 's' : ''}, all filtered by project or subproject`)
}
const eb = read('lib/eng-board.ts')
ok(/\.in\('department_id', engDeptIds\)\.in\('project_id', ids\)/.test(eb), 'engineering board tracked band: engineering dept AND a listed project')
ok(/\.in\('user_id', userIds\)\.in\('department_id', engDeptIds\)/.test(eb), 'engineering lane entries: engineering dept only (shop work has no dept)')
ok(/running\.project_id \? projectById\.get\(running\.project_id\)\?\.name \|\| 'other work' : SHOP_WORK_LABEL/.test(read('components/engineering/EngBoard.tsx')), 'an engineer on a shop-work clock reads "Timer on: Shop work"')
ok(/\.filter\(\(e\) => e\.project_id === p\.id\)/.test(read('components/pm/ProjectsAtRiskCard.tsx')), 'Projects at risk: labor is matched to each project by id')
ok(/filter\(t => t\.project_id === p\.id\)/.test(read('app/api/shop-report/route.ts')), 'shop report: per-project labor is matched by id')
ok(/\.not\('department_id', 'is', null\)/.test(read('lib/shop-rate-setup.ts')), 'learned department split: dept-tagged time only')
// The P&L panel's tracked hours come from loadProjectActuals, nothing else.
const pp = read('app/(app)/projects/[id]/page.tsx')
ok(/trackedHours: projectActualMinutes \/ 60/.test(pp) && /loadProjectActuals\(/.test(pp), 'project P&L labor = loadProjectActuals(projectId) — by project_id')
// No reader anywhere was missed: the full list of files that read the table.
const known = new Set([
  ...Object.keys(projectReaders), 'lib/eng-board.ts', 'lib/worker-time.ts', 'lib/team-data.ts', 'lib/shop-rate-setup.ts', 'lib/team-lifecycle.ts', 'lib/runaway-ack.ts',
  'app/(app)/time/page.tsx', 'app/(app)/capacity/page.tsx', 'app/api/shop-report/route.ts', 'app/api/weekly-snapshot/route.ts', 'app/api/guides/path/route.ts',
  'components/pm/ProjectsAtRiskCard.tsx', 'components/team/ClockOutFix.tsx', 'components/team/TeamWorkspace.tsx', 'components/team/TeamToday.tsx', 'components/team/PersonView.tsx',
])
const found = execSync(`grep -rlE "from\\('time_entries'\\)" app components lib || true`).toString().trim().split('\n').filter(Boolean)
const unknown = found.filter((f) => !known.has(f))
ok(unknown.length === 0, `every file that touches time_entries has been checked against a missing project${unknown.length ? ` — NEW: ${unknown.join(', ')}` : ` (${found.length} files)`}`)

console.log('\nnever automatic, worker app only')
const me = read('app/(app)/me/page.tsx')
const all = execSync(`grep -rnE "[, {]projectId: null" app components lib --include='*.ts' --include='*.tsx' || true`).toString().trim().split('\n').filter(Boolean)
ok(all.length === 1 && all[0].startsWith('app/(app)/me/page.tsx'), 'exactly one place clocks into shop work: /me')
ok(/async function clockInShop\(\)[\s\S]*?apiClockIn\(\{ orgId, userId, projectId: null \}\)/.test(me), 'it goes through the SAME clockIn as a project (so a running timer is closed first)')
ok((me.match(/clockInShop\(\)/g) || []).length === 2 && /onConfirm=\{\(\) => void clockInShop\(\)\}/.test(me), 'only the confirm’s own button clocks in — the header button just opens the confirm')
ok(!/useEffect\([^)]*clockInShop/.test(me), 'no effect ever clocks in to shop work')
const users = execSync(`grep -rlE "ShopWorkButton" app components || true`).toString().trim().split('\n').filter(Boolean).sort()
ok(JSON.stringify(users) === JSON.stringify(['app/(app)/me/page.tsx', 'app/dev/me-clockin/page.tsx', 'components/me/shop-work.tsx']), 'the Shop work button exists only in the worker app (and its dev fixture)')
ok(/Clock into Shop work/.test(read('components/me/shop-work.tsx')), 'the confirm reads "Clock into Shop work"')
const tabs = read('components/me/tabs.tsx')
ok(/const shop = isShopEntry\(entry\)/.test(tabs) && /\{!shop && \(/.test(tabs), 'a worker editing a shop entry changes hours only (no project picker)')

console.log('\nmigration 140')
const mig = read('db/migrations/140_shop_work_runaway_ack.sql')
const sql = mig.replace(/--.*$/gm, '')
ok(/ALTER COLUMN project_id DROP NOT NULL/.test(sql), 'project_id becomes nullable')
ok(/ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'project'/.test(sql), "kind defaults to 'project' — every existing row")
ok(/CHECK \(kind IN \('project', 'shop'\)\)/.test(sql), "kind is 'project' or 'shop'")
ok(/CHECK \(kind = 'shop' OR project_id IS NOT NULL\)/.test(sql), "a row with no project must be kind = 'shop' (kind = 'project' with NULL project is refused)")
ok(/ADD COLUMN IF NOT EXISTS runaway_ack_manager_at timestamptz;/.test(sql) && /ADD COLUMN IF NOT EXISTS runaway_ack_worker_at timestamptz;/.test(sql), 'both runaway ack stamps, nullable')
ok((sql.match(/IF NOT EXISTS/g) || []).length >= 5 && /NOTIFY pgrst, 'reload schema';\s*$/.test(mig.trim()), 'idempotent, and ends with the schema reload')
ok(!/\b(UPDATE|DELETE)\b/i.test(sql), 'it rewrites no existing row')

console.log(`\n${fail ? 'FAIL' : 'PASS'} — ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
