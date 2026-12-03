// ============================================================================
// lib/pipeline-math.ts — the Pipeline page's math (pure, no I/O)
// ============================================================================
// One priority order, a route per job, and dates worked out from them:
//   · ROUTES      1 Full engineering · 2 Shop + CNC · 3 Shop. A route trades
//                 engineering hours for shop hours (ROUTE_MULT, off the job's
//                 full-engineering numbers). Guesses until tracked time says
//                 otherwise — Andrew's canvas, 12-02.
//   · queue       ONE shared engineering line (Andrew 12-02: no assignments —
//                 anyone can work any job): route 1/2 jobs in Pipeline order,
//                 at the whole team's engineering hours a day (less PTO and
//                 holidays), × the shop's pace.
//   · phases      In production (engineering behind it + shop time tracked) · Ready to build
//                 (engineering done / route 3, shop not started) · In
//                 engineering.
//   · work back   due date = INSTALL DONE (141). Install days, then shop days
//                 (hours ÷ crew × 8h) before it; the workday before the shop
//                 starts is "engineering needed by".
//   · buffer      shop-days of work that's ready to build now; separately,
//                 shop-days left on what's being built.
// Everything here is arithmetic on what the loader hands it; nothing writes.
// ============================================================================

import { dateKey, isWorkday, parseKey, shiftWorkdays } from './eng-board-math'

export type Route = 1 | 2 | 3
export const ROUTES: Route[] = [1, 2, 3]
export const ROUTE_NAMES: Record<Route, string> = { 1: 'Full engineering', 2: 'Shop + CNC', 3: 'Shop' }
export const ROUTE_DETAIL: Record<Route, string> = {
  1: 'Fusion or Mozaik — modeled and cut on the CNC',
  2: 'From approval drawings — simple parts programmed at the router',
  3: 'From approval drawings — full-size layouts, all by hand',
}
/** Multipliers on the job's full-engineering hours. Route 3 has no engineer. */
export const ROUTE_MULT: Record<Route, { eng: number; shop: number }> = {
  1: { eng: 1, shop: 1 },
  2: { eng: 0.2, shop: 1.3 },
  3: { eng: 0, shop: 1.6 },
}
export const DAY_HOURS = 8
/** Pace is learned only from this many finished jobs, and clamped. */
export const PACE_MIN_JOBS = 2
export const PACE_CLAMP: [number, number] = [0.5, 3]
/** "Tight" = this many workdays early or fewer. */
export const TIGHT_DAYS = 3

export function asRoute(v: unknown): Route {
  const n = Number(v)
  return n === 2 || n === 3 ? n : 1
}

export interface PipeJob {
  id: string
  name: string
  clientName: string | null
  stage: string
  /** projects.due_date — install done. */
  due: string | null
  route: Route
  /** Full-engineering hours: board hours when set, else the estimate. */
  engBudget: number
  /** Engineering hours already tracked on the job (anyone). */
  engTracked: number
  /** Estimated CNC + assembly + finish hours (route 1 numbers). */
  shopHours: number
  /** Shop hours already tracked (CNC + assembly + finish depts). */
  shopTracked: number
  installHours: number
  /** The board's "Engineering done". */
  engDone: boolean
  /** People on this job (143). Null = the shop's number. */
  crew: number | null
}

/** One engineer's share of the shared engineering pool. */
export interface PipeEngineer {
  id: string
  name: string
  /** Hours a day that go to engineering (their day × their eng share). */
  dailyHours: number
  /** date → hours out (PTO / holidays), in whole-day hours. */
  outByDay: Record<string, number>
  /** Their full day, so a part-day PTO scales to their eng share. */
  fullDay: number
}

/** Where a job is: being built, ready to build, or still in engineering. */
export type Phase = 'production' | 'ready' | 'engineering'
export type StatusKind = 'ready' | 'late' | 'tight' | 'ok' | 'no_due'

export interface JobPlan {
  id: string
  route: Route
  phase: Phase
  /** Engineering hours still to do on this route, at the shop's pace. */
  engLeft: number
  /** The day engineering finishes on the shared queue (engineering phase). */
  engDone: string | null
  /** Shop hours this route plans; shop hours still to do. */
  shopHours: number
  shopLeft: number
  crew: number
  installDays: number
  shopDays: number
  /** First shop day the due date needs / the day install starts. */
  shopStart: string | null
  installStart: string | null
  /** Last day engineering can finish (null without a due date). */
  engNeededBy: string | null
  /** In production: the day the shop should finish at this crew. */
  shopDone: string | null
  /** Workdays early (+) or late (−). Null when it can't be worked out. */
  margin: number | null
  status: StatusKind
}

export interface PipelinePlan {
  jobs: Record<string, JobPlan>
  /** Engineering hours (at pace) in line, all engineers together. */
  queuedHours: number
  backlogWeeks: number
  readyShopHours: number
  readyDays: number
  productionShopHours: number
  productionDays: number
  late: string[]
  tight: string[]
}

const round1 = (n: number) => Math.round(n * 10) / 10

/** Engineering hours left on a route (before pace). Tracked time eats it. */
export function routeEngHours(job: Pick<PipeJob, 'engBudget' | 'engTracked'>, r: Route): number {
  if (r === 3) return 0
  return round1(Math.max(0, job.engBudget * ROUTE_MULT[r].eng - job.engTracked))
}

/** Shop hours a route plans (CNC + assembly + finish). */
export function routeShopHours(job: Pick<PipeJob, 'shopHours'>, r: Route): number {
  return Math.round(job.shopHours * ROUTE_MULT[r].shop)
}

/** Engineering is behind it: marked done on the board, or a route with none. */
export function isReady(job: Pick<PipeJob, 'engDone'>, r: Route): boolean {
  return job.engDone || r === 3
}

/** In engineering until engineering is behind it (done on the board, or
 *  route 3). After that: in production once shop time is tracked, else ready.
 *  Shop time BEFORE engineering is done (finish samples — Hunt, 2h of Finish
 *  on Nov 9) doesn't make a job "in production"; it still comes off shop left. */
export function phaseOf(job: Pick<PipeJob, 'engDone' | 'shopTracked'>, r: Route): Phase {
  if (!isReady(job, r)) return 'engineering'
  return job.shopTracked > 0 ? 'production' : 'ready'
}

/** Signed workdays from a to b (b later = positive). */
export function workdaysBetween(a: string, b: string): number {
  if (a === b) return 0
  const step = b > a ? 1 : -1
  const d = parseKey(a)
  let n = 0
  for (let guard = 0; guard < 4000; guard++) {
    d.setDate(d.getDate() + step)
    const k = dateKey(d)
    if (isWorkday(k)) n += step
    if ((step > 0 && k >= b) || (step < 0 && k <= b)) break
  }
  return n
}

/** Last workday on or before k. */
export function onOrBeforeWorkday(k: string): string {
  return isWorkday(k) ? k : shiftWorkdays(k, -1)
}
/** First workday on or after k. */
export function onOrAfterWorkday(k: string): string {
  return isWorkday(k) ? k : shiftWorkdays(k, 1)
}

/** Work back from install done. */
export function workBack(due: string, shopHours: number, installHours: number, crew: number) {
  const perDay = Math.max(1, crew) * DAY_HOURS
  const installDays = Math.max(1, Math.ceil(Math.max(0, installHours) / perDay))
  const shopDays = shopHours > 0 ? Math.max(1, Math.ceil(shopHours / perDay)) : 0
  const last = onOrBeforeWorkday(due)
  const installStart = shiftWorkdays(last, -(installDays - 1))
  const shopStart = shiftWorkdays(installStart, -shopDays)
  const engNeededBy = shiftWorkdays(shopStart, -1)
  return { installDays, shopDays, installStart, shopStart, engNeededBy }
}

/** Engineering hours the whole team has on a day: Σ (eng day − time out). */
export function poolCapacity(engineers: PipeEngineer[], day: string): number {
  let cap = 0
  for (const e of engineers) {
    const out = e.outByDay[day] || 0
    const share = e.fullDay > 0 ? e.dailyHours / e.fullDay : 1
    cap += Math.max(0, e.dailyHours - out * share)
  }
  return cap
}

/** The day `hours` of work finishes for the whole engineering team, starting
 *  `today`, after `before` hours already in line. */
export function poolFinishDay(engineers: PipeEngineer[], today: string, before: number, hours: number): string {
  let need = before + hours
  let day = onOrAfterWorkday(today)
  if (need <= 0) return day
  for (let guard = 0; guard < 2000; guard++) {
    need -= poolCapacity(engineers, day)
    if (need <= 1e-9) return day
    day = shiftWorkdays(day, 1)
  }
  return day
}

/** Pace from finished jobs: Σ tracked ÷ Σ planned, clamped; 1 until there's enough. */
export function learnPace(samples: Array<{ planned: number; tracked: number }>): { pace: number; jobs: number } {
  const usable = samples.filter((s) => s.planned > 0 && s.tracked > 0)
  if (usable.length < PACE_MIN_JOBS) return { pace: 1, jobs: usable.length }
  const planned = usable.reduce((a, s) => a + s.planned, 0)
  const tracked = usable.reduce((a, s) => a + s.tracked, 0)
  const raw = planned > 0 ? tracked / planned : 1
  return { pace: round1(Math.min(PACE_CLAMP[1], Math.max(PACE_CLAMP[0], raw))), jobs: usable.length }
}

function statusFrom(margin: number | null): StatusKind {
  if (margin == null) return 'no_due'
  return margin < 0 ? 'late' : margin <= TIGHT_DAYS ? 'tight' : 'ok'
}

export function plan(args: {
  order: string[]
  jobs: Record<string, PipeJob>
  routes?: Record<string, Route>
  dues?: Record<string, string | null>
  crews?: Record<string, number | null>
  engineers: PipeEngineer[]
  /** The shop's engineering pace (tracked ÷ planned on finished jobs). */
  pace: number
  crew: number
  shopDailyHours: number
  today: string
}): PipelinePlan {
  const { order, jobs, engineers, today } = args
  const out: Record<string, JobPlan> = {}
  let queued = 0
  let readyShopHours = 0
  let productionShopHours = 0

  for (const id of order) {
    const j = jobs[id]
    if (!j) continue
    const r = args.routes?.[id] ?? j.route
    const due = args.dues && id in args.dues ? args.dues[id] : j.due
    const jobCrew = args.crews && id in args.crews ? args.crews[id] : j.crew
    const crew = Math.max(1, jobCrew || args.crew)
    const phase = phaseOf(j, r)
    const shopHours = routeShopHours(j, r)
    const shopLeft = Math.max(0, Math.round(shopHours - j.shopTracked))
    const wb = due ? workBack(due, shopHours, j.installHours, crew) : null

    let engLeft = 0
    let engDone: string | null = null
    let shopDone: string | null = null
    let margin: number | null = null
    let status: StatusKind

    if (phase === 'production') {
      productionShopHours += shopLeft
      const daysLeft = Math.ceil(shopLeft / (crew * DAY_HOURS))
      shopDone = daysLeft > 0 ? shiftWorkdays(onOrAfterWorkday(today), daysLeft - 1) : onOrAfterWorkday(today)
      margin = wb ? workdaysBetween(shopDone, shiftWorkdays(wb.installStart, -1)) : null
      status = statusFrom(margin)
    } else if (phase === 'ready') {
      readyShopHours += shopHours
      margin = wb ? workdaysBetween(onOrAfterWorkday(today), wb.shopStart) : null
      status = margin != null && margin < 0 ? 'late' : 'ready'
    } else {
      engLeft = round1(routeEngHours(j, r) * args.pace)
      engDone = poolFinishDay(engineers, today, queued, engLeft)
      queued += engLeft
      margin = wb ? workdaysBetween(engDone, wb.engNeededBy) : null
      status = statusFrom(margin)
    }

    out[id] = {
      id, route: r, phase, engLeft, engDone, shopHours, shopLeft, crew,
      installDays: wb?.installDays ?? 0, shopDays: wb?.shopDays ?? 0,
      shopStart: wb?.shopStart ?? null, installStart: wb?.installStart ?? null,
      engNeededBy: wb?.engNeededBy ?? null, shopDone, margin, status,
    }
  }

  const poolDaily = engineers.reduce((s, e) => s + e.dailyHours, 0)
  const late = order.filter((id) => out[id]?.status === 'late')
  const tight = order.filter((id) => out[id]?.status === 'tight')
  return {
    jobs: out,
    queuedHours: round1(queued),
    backlogWeeks: poolDaily > 0 ? round1(queued / poolDaily / 5) : 0,
    readyShopHours: Math.round(readyShopHours),
    readyDays: args.shopDailyHours > 0 ? round1(readyShopHours / args.shopDailyHours) : 0,
    productionShopHours: Math.round(productionShopHours),
    productionDays: args.shopDailyHours > 0 ? round1(productionShopHours / args.shopDailyHours) : 0,
    late,
    tight,
  }
}

/** The cheapest other route that gets a late engineering job on time: fewest
 *  other jobs pushed late, then fewest shop hours. Null when none does. */
export function routeFix(args: Parameters<typeof plan>[0], id: string): Route | null {
  const base = plan(args)
  const cur = base.jobs[id]
  if (!cur || cur.status !== 'late' || cur.phase !== 'engineering') return null
  const tries = ROUTES.filter((r) => r !== cur.route).map((r) => {
    const p = plan({ ...args, routes: { ...(args.routes || {}), [id]: r } })
    return { r, p, job: p.jobs[id] }
  }).filter((t) => t.job && t.job.status !== 'late')
  if (!tries.length) return null
  tries.sort((a, b) => a.p.late.length - b.p.late.length || a.job.shopHours - b.job.shopHours)
  return tries[0].r
}

/** Order: ranked jobs first (by rank), then unranked by due date, then name. */
export function sortOrder(rows: Array<{ id: string; rank: number | null; due: string | null; name: string }>): string[] {
  return [...rows].sort((a, b) => {
    if (a.rank != null && b.rank != null) return a.rank - b.rank
    if (a.rank != null) return -1
    if (b.rank != null) return 1
    if (a.due && b.due && a.due !== b.due) return a.due < b.due ? -1 : 1
    if (a.due && !b.due) return -1
    if (!a.due && b.due) return 1
    return a.name.localeCompare(b.name)
  }).map((r) => r.id)
}

/** The 8 weekly values for a chart: the latest snapshot in each of the last
 *  8 weeks (this week = `nowValue`). Missing weeks are null. */
export function weeklySeries(
  snaps: Array<{ snap_date: string; value: number }>,
  today: string,
  nowValue: number,
  weeks = 8,
): Array<{ weekOf: string; value: number | null; current: boolean }> {
  const monday = (k: string) => { const d = parseKey(k); const g = d.getDay(); d.setDate(d.getDate() - (g === 0 ? 6 : g - 1)); return dateKey(d) }
  const thisMon = monday(today)
  const out: Array<{ weekOf: string; value: number | null; current: boolean }> = []
  for (let i = weeks - 1; i >= 0; i--) {
    const d = parseKey(thisMon); d.setDate(d.getDate() - 7 * i)
    const wk = dateKey(d)
    if (i === 0) { out.push({ weekOf: wk, value: nowValue, current: true }); continue }
    const end = dateKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 6, 12))
    const inWeek = snaps.filter((s) => s.snap_date >= wk && s.snap_date <= end).sort((a, b) => (a.snap_date < b.snap_date ? 1 : -1))
    out.push({ weekOf: wk, value: inWeek.length ? Number(inWeek[0].value) : null, current: false })
  }
  return out
}
