// ============================================================================
// lib/team-reports.ts — the Team pages' report math (2026-11-30 redesign)
// ============================================================================
// Pure (no Supabase) so scripts/verify-team-reports.mjs can foot it:
//   · available hours = each weekday's hours (hours_per_week / 5) minus
//     holidays and approved time off — capacity_overrides, the SAME rows
//     /capacity subtracts, so the two pages can't disagree
//   · tracked hours  = time_entries (running timers count to now)
//   · call-out patterns: by weekday, the day after a long weekend, unpaid
// Dates are LOCAL 'YYYY-MM-DD' keys throughout.
// ============================================================================

export interface RangeEntry {
  id: string
  user_id: string | null
  project_id: string | null
  subproject_id: string | null
  department_id: string | null
  started_at: string | null
  ended_at: string | null
  duration_minutes: number | null
  notes: string | null
  created_at: string
  needs_review?: boolean | null
}

export interface DayOverride {
  override_date: string
  team_member_id: string | null
  department_id?: string | null
  hours_reduction: number | null
  is_full_day?: boolean | null
  reason?: string | null
}

export interface MemberLite {
  id: string
  name: string
  user_id?: string | null
  hours_per_week?: number | null
  active?: boolean
}

export function keyOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export function parseKey(k: string): Date {
  const [y, m, d] = k.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1, 12)
}
export function addDays(k: string, n: number): string {
  const d = parseKey(k)
  d.setDate(d.getDate() + n)
  return keyOf(d)
}
export function isWeekday(k: string): boolean {
  const g = parseKey(k).getDay()
  return g >= 1 && g <= 5
}
/** Every Mon–Fri key in [from, to]. */
export function weekdaysBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let k = from; k <= to; k = addDays(k, 1)) if (isWeekday(k)) out.push(k)
  return out
}
export function mondayOf(k: string): string {
  const g = parseKey(k).getDay()
  return addDays(k, g === 0 ? -6 : 1 - g)
}

export function dailyHours(m: Pick<MemberLite, 'hours_per_week'>, orgHrsPerWeek = 40): number {
  const h = Number(m.hours_per_week)
  return (h > 0 ? h : orgHrsPerWeek) / 5
}

/** Hours out for one member on one day: a company holiday (no member, no
 *  dept) is the whole day; their own row is its hours_reduction (0 or a full
 *  day flag = the whole day). Capped at the day. */
export function hoursOut(memberId: string, day: string, overrides: DayOverride[], daily: number): number {
  let out = 0
  for (const o of overrides) {
    if (o.override_date !== day) continue
    if (o.reason && o.reason.startsWith('Reassigned to')) continue
    if (!o.team_member_id && !o.department_id) return daily
    if (o.team_member_id === memberId) {
      const r = Number(o.hours_reduction) || 0
      out += o.is_full_day || r <= 0 ? daily : r
    }
  }
  return Math.min(daily, out)
}

/** Hours a member was expected to be available in [from, to]. */
export function availableHours(m: MemberLite, from: string, to: string, overrides: DayOverride[], orgHrsPerWeek = 40): number {
  const daily = dailyHours(m, orgHrsPerWeek)
  return weekdaysBetween(from, to).reduce((s, d) => s + Math.max(0, daily - hoursOut(m.id, d, overrides, daily)), 0)
}

/** A clock still running from an earlier day, or for more than this many hours, was left on by mistake. */
export const RUNAWAY_HOURS = 12

/** True when an open clock-in looks forgotten: started before today, or running > RUNAWAY_HOURS. */
export function isRunaway(e: Pick<RangeEntry, 'started_at' | 'ended_at'>, nowMs = Date.now()): boolean {
  if (e.ended_at || !e.started_at) return false
  const start = new Date(e.started_at)
  if (keyOf(start) < keyOf(new Date(nowMs))) return true
  return (nowMs - start.getTime()) / 3600000 > RUNAWAY_HOURS
}

// ── Fixing a runaway clock (ClockOutFix) ─────────────────────────────────────
function pad2(n: number) { return String(n).padStart(2, '0') }
/** "HH:MM" local. */
function hhmm(d: Date) { return `${pad2(d.getHours())}:${pad2(d.getMinutes())}` }

/** A sensible default leave time: 3:30 PM on the start day, or 8h after start if they came in late. */
export function defaultClockOut(startedAt: string): string {
  const s = new Date(startedAt)
  const guess = new Date(s); guess.setHours(15, 30, 0, 0)
  if (guess.getTime() <= s.getTime()) return hhmm(new Date(Math.min(s.getTime() + 8 * 3600000, new Date(s).setHours(23, 59, 0, 0))))
  return hhmm(guess)
}

/** The ended_at for a picked time, on the day the clock started. Null if it isn't after the start. */
export function clockOutAt(startedAt: string, time: string): Date | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time)
  if (!m) return null
  const s = new Date(startedAt)
  const end = new Date(s); end.setHours(Number(m[1]), Number(m[2]), 0, 0)
  return end.getTime() > s.getTime() ? end : null
}

// ── Runaway clock: BOTH sides acknowledge (migration 140) ───────────────────
// A clock left running is shown to the manager (Team Today, the person's Time
// tab) AND to the worker (/me). Each side has its own "Got it":
//   manager → runaway_ack_manager_at        worker → runaway_ack_worker_at
//
// ⛔ THE CARD STAYS UP ON BOTH SURFACES UNTIL BOTH HAVE STAMPED. Setting the
// clock-out is NOT the other side's acknowledgment — they still have to see
// that it happened. Two rules follow, and both are deliberate:
//   · Whoever SETS the clock-out has plainly seen it, so the fix stamps the
//     fixer's own side. That is also what keeps a fixed entry on screen: a
//     closed entry with exactly one stamp is "waiting on the other side".
//   · A clock that is STILL OPEN keeps its card even with both stamps. It
//     counts 0 hours until a human sets its clock-out (no auto-shutoff —
//     working late is legitimate), so hiding it would lose the time quietly.
export type AckSide = 'manager' | 'worker'
export const ACK_SIDES: AckSide[] = ['manager', 'worker']
export const ACK_COLUMN = { manager: 'runaway_ack_manager_at', worker: 'runaway_ack_worker_at' } as const

export interface RunawayRow {
  id: string
  user_id?: string | null
  project_id: string | null
  started_at: string | null
  ended_at: string | null
  duration_minutes?: number | null
  runaway_ack_manager_at?: string | null
  runaway_ack_worker_at?: string | null
}

export interface RunawayAlert {
  /** Still running — it needs a clock-out. False = fixed, waiting on a "Got it". */
  open: boolean
  acked: Record<AckSide, boolean>
  /** The sides that haven't pressed Got it. */
  waitingOn: AckSide[]
}

/** The runaway card for an entry, or null when there's nothing to show. */
export function runawayAlert(e: Pick<RunawayRow, 'started_at' | 'ended_at' | 'runaway_ack_manager_at' | 'runaway_ack_worker_at'>, nowMs = Date.now()): RunawayAlert | null {
  const acked = { manager: !!e.runaway_ack_manager_at, worker: !!e.runaway_ack_worker_at }
  const waitingOn = ACK_SIDES.filter((s) => !acked[s])
  if (isRunaway(e, nowMs)) return { open: true, acked, waitingOn }
  // Closed: one stamp = the other side hasn't seen it yet. None = an ordinary
  // entry (it never was a runaway card). Both = done.
  if (e.ended_at && waitingOn.length === 1) return { open: false, acked, waitingOn }
  return null
}

/** What "Got it" writes for one side. */
export function runawayAckPatch(side: AckSide, nowISO = new Date().toISOString()): Record<string, string> {
  return { [ACK_COLUMN[side]]: nowISO }
}

/** What setting the clock-out writes: the span, who edited it, and the FIXER's
 *  own acknowledgment — never the other side's. Null if the time isn't after the start. */
export function runawayFixPatch(startedAt: string, time: string, side: AckSide, editorId: string | null, nowISO = new Date().toISOString()): Record<string, unknown> | null {
  const end = clockOutAt(startedAt, time)
  if (!end) return null
  return {
    ended_at: end.toISOString(),
    duration_minutes: Math.round((end.getTime() - new Date(startedAt).getTime()) / 60000),
    edited_by: editorId,
    edited_at: nowISO,
    ...runawayAckPatch(side, nowISO),
  }
}

/** Hours on an entry. A runaway clock counts 0 until someone sets its clock-out, so it can't inflate reports. */
export function entryHours(e: Pick<RangeEntry, 'started_at' | 'ended_at' | 'duration_minutes'>, nowMs = Date.now()): number {
  if (isRunaway(e, nowMs)) return 0
  if (!e.ended_at && e.started_at) return Math.max(0, (nowMs - new Date(e.started_at).getTime()) / 3600000)
  return (Number(e.duration_minutes) || 0) / 60
}
export function entryDay(e: Pick<RangeEntry, 'started_at' | 'created_at'>): string {
  return keyOf(new Date(e.started_at || e.created_at))
}

/** Tracked hours per project (null project = shop time), biggest first. */
export function hoursByProject(entries: RangeEntry[], nowMs = Date.now()): Array<{ projectId: string | null; hours: number }> {
  const m = new Map<string | null, number>()
  for (const e of entries) m.set(e.project_id, (m.get(e.project_id) || 0) + entryHours(e, nowMs))
  return [...m.entries()].map(([projectId, hours]) => ({ projectId, hours })).filter((x) => x.hours > 0.001).sort((a, b) => b.hours - a.hours)
}

/** Keep the biggest `max` slices; fold the rest into one "other" slice. */
export function topSlices<T extends { hours: number }>(rows: T[], max: number): { top: T[]; otherHours: number } {
  const top = rows.slice(0, max)
  const otherHours = rows.slice(max).reduce((s, r) => s + r.hours, 0)
  return { top, otherHours }
}

/** One person's tracked vs available, week by week (Mondays, oldest first). */
export function weeklyTrend(m: MemberLite, entries: RangeEntry[], overrides: DayOverride[], lastMonday: string, weeks: number, orgHrsPerWeek = 40, nowMs = Date.now()) {
  const out: Array<{ week: string; tracked: number; available: number }> = []
  for (let i = weeks - 1; i >= 0; i--) {
    const from = addDays(lastMonday, -7 * i)
    const to = addDays(from, 4)
    const tracked = entries.filter((e) => { const d = entryDay(e); return d >= from && d <= addDays(from, 6) }).reduce((s, e) => s + entryHours(e, nowMs), 0)
    out.push({ week: from, tracked, available: availableHours(m, from, to, overrides, orgHrsPerWeek) })
  }
  return out
}

// ── Periods ──

export type PeriodKind = 'this_week' | 'last_week' | 'this_month' | 'this_quarter' | 'custom'

export function periodRange(kind: PeriodKind, today: string, custom?: { from: string; to: string }): { from: string; to: string } {
  const d = parseKey(today)
  if (kind === 'this_week') { const f = mondayOf(today); return { from: f, to: addDays(f, 6) } }
  if (kind === 'last_week') { const f = addDays(mondayOf(today), -7); return { from: f, to: addDays(f, 6) } }
  if (kind === 'this_month') {
    return { from: keyOf(new Date(d.getFullYear(), d.getMonth(), 1, 12)), to: keyOf(new Date(d.getFullYear(), d.getMonth() + 1, 0, 12)) }
  }
  if (kind === 'this_quarter') {
    const q = Math.floor(d.getMonth() / 3) * 3
    return { from: keyOf(new Date(d.getFullYear(), q, 1, 12)), to: keyOf(new Date(d.getFullYear(), q + 3, 0, 12)) }
  }
  const from = custom?.from || today
  const to = custom?.to && custom.to >= from ? custom.to : from
  return { from, to }
}

/** Available hours only count up to today: a week in progress isn't "missed". */
export function clampToToday(range: { from: string; to: string }, today: string): { from: string; to: string } {
  return { from: range.from, to: range.to > today ? today : range.to }
}

// ── Call-outs ──

export interface CallOutLite {
  team_member_id: string
  start_date: string
  end_date: string
  kind?: string | null
  pay?: string | null
  status?: string | null
}

/** A call-out day falls right after a long weekend: the days just before it
 *  (weekends + company holidays) add up to 3 or more days off. */
export function afterLongWeekend(day: string, holidays: Set<string>): boolean {
  let n = 0
  for (let k = addDays(day, -1); !isWeekday(k) || holidays.has(k); k = addDays(k, -1)) {
    n++
    if (n > 10) break
  }
  return n >= 3
}

/** Counts for one kind of row over a range. Call-outs by default; pass 'wfh'
 *  for the work-from-home section (same weekday + per-person breakdown). */
export function callOutStats(rows: CallOutLite[], holidays: Set<string>, from: string, to: string, kind: 'call_out' | 'wfh' = 'call_out') {
  const byWeekday = [0, 0, 0, 0, 0] // Mon..Fri — call-out DAYS
  const byPerson = new Map<string, { total: number; unpaid: number }>()
  let total = 0
  let unpaid = 0
  let afterLong = 0
  for (const r of rows) {
    if (r.kind !== kind || (r.status && r.status !== 'approved')) continue
    if (r.end_date < from || r.start_date > to) continue
    total++
    if (r.pay === 'unpaid') unpaid++
    const p = byPerson.get(r.team_member_id) || { total: 0, unpaid: 0 }
    p.total++
    if (r.pay === 'unpaid') p.unpaid++
    byPerson.set(r.team_member_id, p)
    const first = r.start_date < from ? from : r.start_date
    if (afterLongWeekend(first, holidays)) afterLong++
    for (const k of weekdaysBetween(first, r.end_date > to ? to : r.end_date)) {
      if (holidays.has(k)) continue
      byWeekday[parseKey(k).getDay() - 1]++
    }
  }
  return { total, unpaid, afterLong, byWeekday, byPerson }
}
