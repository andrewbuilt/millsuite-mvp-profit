// ============================================================================
// verify-pipeline.mjs — /pipeline math + wiring (2026-12-02). Hand-footed.
// Run: npx tsx scripts/verify-pipeline.mjs
// ============================================================================
import fs from 'node:fs'
import {
  ROUTES, ROUTE_NAMES, routeEngHours, routeShopHours, isReady, workdaysBetween, workBack, finishDay,
  learnPace, plan, routeFix, sortOrder, weeklySeries, asRoute,
} from '../lib/pipeline-math.ts'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log(`  ✓ ${m}`) } else { fail++; console.log(`  ✗ ${m}`) } }

console.log('\nroutes')
ok(ROUTES.length === 3 && ROUTE_NAMES[1] === 'Full engineering' && ROUTE_NAMES[2] === 'Shop + CNC' && ROUTE_NAMES[3] === 'Shop', 'three routes, Andrew’s names')
ok(asRoute(null) === 1 && asRoute(2) === 2 && asRoute('3') === 3 && asRoute(4) === 1, 'no route reads as 1')
const kinser = { engBudget: 90, engTracked: 10, shopHours: 320 }
ok(routeEngHours(kinser, 1) === 80 && routeEngHours(kinser, 2) === 8 && routeEngHours(kinser, 3) === 0, 'eng left: 90×1−10 = 80 · 90×0.2−10 = 8 · route 3 none')
ok(routeShopHours(kinser, 1) === 320 && routeShopHours(kinser, 2) === 416 && routeShopHours(kinser, 3) === 512, 'shop: ×1 / ×1.3 / ×1.6')
ok(isReady({ engDone: false }, 3) && !isReady({ engDone: false }, 2) && isReady({ engDone: true }, 1), 'ready = engineering done, or route 3')

console.log('\ndates')
ok(workdaysBetween('2026-11-30', '2026-12-04') === 4 && workdaysBetween('2026-12-04', '2026-11-30') === -4 && workdaysBetween('2026-12-04', '2026-12-07') === 1, 'workdays skip weekends, signed')
// Due Fri Feb 5 2027 (install done). 2 people = 16h/day. Install 24h → 2 days (Thu–Fri).
// Shop 320h → 20 days back from Thu Feb 4 → shop starts Thu Jan 7; eng needed by Wed Jan 6.
const wb = workBack('2027-02-05', 320, 24, 2)
ok(wb.installDays === 2 && wb.installStart === '2027-02-04', 'install 24h ÷ 16h = 2 days, ending on the due date')
ok(wb.shopDays === 20 && wb.shopStart === '2027-01-07' && wb.engNeededBy === '2027-01-06', 'shop 320h ÷ 16h = 20 days → starts Jan 7, engineering needed by Jan 6')
ok(workBack('2027-02-06', 0, 0, 2).installStart === '2027-02-05', 'a Saturday due date counts from Friday; no install hours = 1 day')
const hunter = { dailyHours: 8, outByDay: { '2026-12-02': 8 } }
ok(finishDay(hunter, '2026-11-30', 0, 16) === '2026-12-01', '16h at 8h/day from Mon → done Tue')
ok(finishDay(hunter, '2026-11-30', 16, 8) === '2026-12-03', 'next 8h skips Wed (PTO) → Thu')
ok(finishDay(hunter, '2026-11-28', 0, 8) === '2026-11-30', 'starting on a Saturday begins Monday')

console.log('\npace')
ok(learnPace([{ planned: 20, tracked: 30 }]).pace === 1, 'one finished job is not enough to learn from')
ok(learnPace([{ planned: 20, tracked: 30 }, { planned: 20, tracked: 46 }]).pace === 1.9, '76h tracked ÷ 40h planned = 1.9×')
ok(learnPace([{ planned: 10, tracked: 80 }, { planned: 10, tracked: 80 }]).pace === 3, 'clamped at 3×')

console.log('\nthe plan')
const job = (id, o) => ({ id, name: id, clientName: null, stage: 'sold', due: null, route: 1, engBudget: 0, engTracked: 0, shopHours: 0, shopTracked: 0, installHours: 0, engineerId: null, engDone: false, ...o })
const jobs = {
  ready1: job('ready1', { engDone: true, shopHours: 80, shopTracked: 20, due: '2027-01-29' }),
  a: job('a', { engBudget: 40, shopHours: 160, installHours: 16, due: '2026-12-31', engineerId: 'h' }),
  b: job('b', { engBudget: 40, shopHours: 80, installHours: 16, due: '2026-12-18', engineerId: 'h' }),
  c: job('c', { engBudget: 24, shopHours: 64, due: '2027-03-05' }),
  d: job('d', { engBudget: 16, shopHours: 32, route: 3 }),
}
const engineers = [{ id: 'h', name: 'Hunter', dailyHours: 8, pace: 1, paceJobs: 0, outByDay: {} }]
const args = { order: ['ready1', 'a', 'b', 'c', 'd'], jobs, engineers, crew: 2, shopDailyHours: 40, today: '2026-11-30' }
const P = plan(args)
ok(P.jobs.a.engDone === '2026-12-04' && P.jobs.b.engDone === '2026-12-11', 'Hunter works a then b in Pipeline order: 40h → Fri Dec 4, +40h → Fri Dec 11')
ok(P.jobs.a.status === 'ok' && P.jobs.b.status === 'late', 'a makes it; b (due Dec 18, needs eng by Dec 7) is late')
ok(P.jobs.c.status === 'no_engineer' && P.jobs.d.status === 'ready' && P.jobs.d.ready, 'nobody assigned → "Needs an engineer"; route 3 is ready at once')
ok(P.readyShopHours === 60 + 51 && P.readyDays === 2.8, 'buffer = (80−20) + 32×1.6 rounded = 111h ÷ 40h/day = 2.8 shop-days')
ok(P.backlogWeeks === 2 && P.late.length === 1, 'backlog: 80h ÷ 8h ÷ 5 = 2 weeks; one late job')
const swapped = plan({ ...args, order: ['ready1', 'b', 'a', 'c', 'd'] })
ok(swapped.jobs.b.status !== 'late' && swapped.jobs.b.engDone === '2026-12-04', 'drag b above a → b done Dec 4 and on time')
ok(routeFix(args, 'b') === 2, 'the hint for b: route 2 (8h) makes it')
const slow = plan({ ...args, engineers: [{ ...engineers[0], pace: 2 }] })
ok(slow.jobs.a.engLeft === 80 && slow.jobs.a.engDone === '2026-12-11', 'pace 2× doubles the hours on the queue')
ok(plan({ ...args, routes: { a: 3 } }).jobs.b.engDone === '2026-12-04', 'moving a to route 3 frees Hunter: b finishes a week sooner')
ok(plan({ ...args, dues: { a: null } }).jobs.a.status === 'no_due', 'no due date → "No due date", still queued')

console.log('\norder + charts')
ok(sortOrder([{ id: 'x', rank: null, due: '2027-01-01', name: 'x' }, { id: 'y', rank: 20, due: null, name: 'y' }, { id: 'z', rank: 10, due: null, name: 'z' }, { id: 'w', rank: null, due: '2026-12-01', name: 'w' }]).join() === 'z,y,w,x', 'ranked first by rank, then by due date')
const series = weeklySeries([{ snap_date: '2026-11-24', value: 5 }, { snap_date: '2026-11-26', value: 4 }], '2026-12-02', 3)
ok(series.length === 8 && series[7].value === 3 && series[7].current && series[6].value === 4 && series[0].value === null, '8 weeks: latest reading per week, this week live, gaps empty')

console.log('\nwiring')
const nav = fs.readFileSync('components/top-nav.tsx', 'utf8')
ok(/href: '\/pipeline', label: 'Pipeline'/.test(nav) && !/href: '\/schedule'/.test(nav) && fs.existsSync('app/(app)/schedule/page.tsx'), 'nav: Pipeline in, Schedule hidden (page kept)')
const mig = fs.readFileSync('db/migrations/142_pipeline.sql', 'utf8')
ok(['route smallint', 'pipeline_rank numeric', 'pipeline_crew smallint'].every((c) => mig.includes(`ADD COLUMN IF NOT EXISTS ${c}`)) && /CREATE TABLE IF NOT EXISTS public\.pipeline_snapshots/.test(mig) && /ENABLE ROW LEVEL SECURITY/.test(mig) && /NOTIFY pgrst, 'reload schema';\s*$/.test(mig.trim()), '142 idempotent, RLS on snapshots, reload')
ok(!/\bUPDATE\b/i.test(mig.replace(/--.*$/gm, '')), '142 rewrites no existing row')
const lib = fs.readFileSync('lib/pipeline.ts', 'utf8')
ok(!/eng_assignments'\)\.(update|insert|delete|upsert)/.test(lib) && !/capacity|project_month_allocations/.test(lib.replace(/\/\/.*$/gm, '')), 'Pipeline writes nothing on the board or capacity')
ok(/laborByProject: hours/.test(fs.readFileSync('lib/eng-board.ts', 'utf8')), 'hours come from the board’s own rollup (one data layer)')

console.log(`\n${fail ? 'FAIL' : 'PASS'} — ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
