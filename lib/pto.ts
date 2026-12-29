// ============================================================================
// lib/pto.ts — PTO requests, policies, balances (chunk B)
// ============================================================================
// Workers request time off; any manager (or the owner) approves/denies on
// /team — nothing here or in the 062 policies is owner-gated. Approving a
// request writes one capacity_overrides row per weekday in the range so
// /capacity + /schedule subtract those days automatically (045). Denying or
// deleting removes them. team_member_id is the orgs.team_members jsonb id,
// the same identity capacity_overrides uses.
// ============================================================================

import { supabase } from './supabase'
import { errorText } from './error-text'
import { memberDailyHours, type TeamMember } from './shop-rate-setup'
import { fireAutoTask, formatDateRange } from './auto-tasks'
import { listAssignees } from './tasks'

/** The Supabase client, or a stand-in (scripts/verify-pto.mjs passes a fake so
 *  the real write paths can be run against an in-memory table). */
type Db = typeof supabase

export type PtoReason = 'PTO' | 'Sick' | 'Personal' | 'Other'
export type PtoStatus = 'pending' | 'approved' | 'denied'
export type TimeOffKind = 'request' | 'call_out' | 'wfh'

export interface PtoRequest {
  id: string
  org_id: string
  team_member_id: string
  start_date: string
  end_date: string
  reason: PtoReason
  status: PtoStatus
  notes: string | null
  approved_by: string | null
  approved_at: string | null
  created_at: string
  /** 139. 'call_out' = last-minute / unrequested time off a manager logged.
   *  145. 'wfh' = worked from home: paid, spends no PTO, takes nothing off
   *  capacity and never goes to the accountant. Logged for the pattern only. */
  kind?: TimeOffKind
  /** 139. null = not decided (call-out) or an ordinary paid request. */
  pay?: 'pto' | 'unpaid' | null
  /** 139. Hours out per day for a part day; null = the whole day. */
  hours?: number | null
  /** 139. The call-out's reason as picked (Sick, Family, Travel delay, …). */
  why?: string | null
  logged_by?: string | null
  /** 139. When the unpaid time was emailed to the accountant. */
  accountant_sent_at?: string | null
}

/** Does this row spend PTO days? Ordinary requests do unless marked unpaid;
 *  call-outs only once someone decided "use PTO" (undecided = not yet). */
export function spendsPto(r: Pick<PtoRequest, 'kind' | 'pay'>): boolean {
  if (r.kind === 'wfh') return false
  if (r.kind === 'call_out') return r.pay === 'pto'
  return r.pay !== 'unpaid'
}

/** Does this row take the person off capacity? WFH doesn't — they're working. */
export function takesCapacity(r: Pick<PtoRequest, 'kind'>): boolean {
  return r.kind !== 'wfh'
}

// ── The ONE status a time-off row shows (2026-12-29) ───────────────────────
// Every surface (person Time-off tab, Setup list, Today) draws exactly this —
// one chip, plain words. Nobody composes kind + pay + accountant wording again.

export type RowStatusKey = 'waiting' | 'denied' | 'wfh' | 'pto' | 'unpaid_untold' | 'unpaid_told' | 'decide'
export interface RowStatus {
  key: RowStatusKey
  label: string
  /** Colour family for the chip. */
  tone: 'green' | 'amber' | 'orange' | 'grey' | 'blue' | 'red'
  /** Show the Use PTO / Unpaid buttons? Only while nobody has decided. */
  settle: boolean
}

const ROW_STATUS: Record<RowStatusKey, Omit<RowStatus, 'key'>> = {
  waiting: { label: 'Waiting for approval', tone: 'amber', settle: false },
  denied: { label: 'Denied', tone: 'red', settle: false },
  wfh: { label: 'WFH', tone: 'blue', settle: false },
  pto: { label: 'PTO', tone: 'green', settle: false },
  unpaid_untold: { label: 'Unpaid — accountant not told', tone: 'orange', settle: false },
  unpaid_told: { label: 'Unpaid — accountant told ✓', tone: 'grey', settle: false },
  decide: { label: 'Called out — decide PTO or unpaid', tone: 'amber', settle: true },
}

export function rowStatus(r: Pick<PtoRequest, 'status' | 'kind' | 'pay' | 'accountant_sent_at'>): RowStatus {
  const key: RowStatusKey =
    r.status === 'denied' ? 'denied'
    : r.status === 'pending' ? 'waiting'
    : r.kind === 'wfh' ? 'wfh'
    : r.pay === 'unpaid' ? (r.accountant_sent_at ? 'unpaid_told' : 'unpaid_untold')
    : r.kind === 'call_out' && !r.pay ? 'decide'
    : 'pto'
  return { key, ...ROW_STATUS[key] }
}

/** What happened, in a few words — sits beside the chip, never repeats it. */
export function timeOffWhat(r: Pick<PtoRequest, 'kind' | 'why' | 'reason'>): string {
  if (r.kind === 'wfh') return 'Worked from home'
  if (r.kind === 'call_out') return `Called out${r.why ? ` · ${r.why.toLowerCase()}` : ''}`
  return `Requested${r.reason && r.reason !== 'PTO' ? ` · ${r.reason.toLowerCase()}` : ''}`
}

/** Days a row counts as: weekdays, scaled by hours/daily for a part day. */
export function requestDays(r: Pick<PtoRequest, 'start_date' | 'end_date' | 'hours'>, dailyHours = 8): number {
  const n = countWeekdays(r.start_date, r.end_date)
  if (r.hours == null || !(Number(r.hours) > 0) || !(dailyHours > 0)) return n
  return n * Math.min(1, Number(r.hours) / dailyHours)
}

export interface PtoBand {
  min_years: number
  max_years: number
  days_per_year: number
}

export interface PtoPolicy {
  id: string
  org_id: string
  name: string
  is_default: boolean
  rules: PtoBand[]
  notes: string | null
  created_at: string
}

export function defaultBands(): PtoBand[] {
  return [
    { min_years: 0, max_years: 1, days_per_year: 5 },
    { min_years: 1, max_years: 3, days_per_year: 10 },
    { min_years: 3, max_years: 100, days_per_year: 15 },
  ]
}

// ── Date helpers (weekday-based; capacity only counts Mon–Fri) ──

/** Every Mon–Fri ISO date in [start, end] inclusive. */
export function weekdaysInRange(startISO: string, endISO: string): string[] {
  const out: string[] = []
  const start = new Date(startISO + 'T12:00:00Z')
  const end = new Date(endISO + 'T12:00:00Z')
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end < start) return out
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const dow = d.getUTCDay()
    if (dow === 0 || dow === 6) continue
    out.push(d.toISOString().slice(0, 10))
  }
  return out
}

export function countWeekdays(startISO: string, endISO: string): number {
  return weekdaysInRange(startISO, endISO).length
}

/** Tenure in years from a start date to `asOf` (default today via the
 *  passed reference — callers pass today's ISO to keep this pure). */
export function tenureYears(startDate: string | null | undefined, asOfISO: string): number {
  if (!startDate) return 0
  const s = new Date(startDate + 'T00:00:00Z')
  const e = new Date(asOfISO + 'T00:00:00Z')
  if (isNaN(s.getTime()) || isNaN(e.getTime())) return 0
  return (e.getTime() - s.getTime()) / (365.25 * 24 * 60 * 60 * 1000)
}

/** Allowed PTO days from the policy band matching the member's tenure. */
export function allowanceDays(
  startDate: string | null | undefined,
  policy: PtoPolicy | null,
  asOfISO: string,
): number {
  if (!policy?.rules?.length) return 0
  const years = tenureYears(startDate, asOfISO)
  const band = policy.rules.find((r) => years >= r.min_years && years < r.max_years)
  return band?.days_per_year ?? 0
}

/** The start of the member's current anniversary year (used to scope
 *  "used" days). Falls back to Jan 1 of the current year when no start
 *  date is set. */
export function anniversaryYearStart(
  startDate: string | null | undefined,
  asOfISO: string,
): string {
  const asOf = new Date(asOfISO + 'T00:00:00Z')
  if (!startDate) return `${asOf.getUTCFullYear()}-01-01`
  const s = new Date(startDate + 'T00:00:00Z')
  if (isNaN(s.getTime())) return `${asOf.getUTCFullYear()}-01-01`
  const anniv = new Date(Date.UTC(asOf.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()))
  if (anniv > asOf) anniv.setUTCFullYear(anniv.getUTCFullYear() - 1)
  return anniv.toISOString().slice(0, 10)
}

export interface PtoBalance {
  allowed: number
  used: number
  pending: number
  remaining: number
}

/** Balance for one member: allowed (from tenure band) vs used (approved
 *  weekdays this anniversary year) and pending (weekdays awaiting review). */
export function computeBalance(
  member: Pick<TeamMember, 'id' | 'start_date'> & { hours_per_week?: number | null },
  policy: PtoPolicy | null,
  requests: PtoRequest[],
  asOfISO: string,
): PtoBalance {
  const allowed = allowanceDays(member.start_date, policy, asOfISO)
  const yearStart = anniversaryYearStart(member.start_date, asOfISO)
  const mine = requests.filter((r) => r.team_member_id === member.id)
  const daily = (Number(member.hours_per_week) || 40) / 5
  // 139: unpaid time off and undecided call-outs don't spend PTO.
  const used = mine
    .filter((r) => r.status === 'approved' && r.start_date >= yearStart && spendsPto(r))
    .reduce((s, r) => s + requestDays(r, daily), 0)
  const pending = mine
    .filter((r) => r.status === 'pending')
    .reduce((s, r) => s + countWeekdays(r.start_date, r.end_date), 0)
  return { allowed, used, pending, remaining: Math.max(0, allowed - used) }
}

// ── IO ──

export async function loadPtoRequests(orgId: string): Promise<PtoRequest[]> {
  const { data } = await supabase
    .from('pto_requests')
    .select('*')
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
  return (data || []) as PtoRequest[]
}

/** The org's default policy, seeding one with default bands if none exists. */
export async function loadOrCreateDefaultPolicy(orgId: string): Promise<PtoPolicy> {
  const { data } = await supabase
    .from('pto_policies')
    .select('*')
    .eq('org_id', orgId)
    .eq('is_default', true)
    .order('created_at', { ascending: false })
    .limit(1)
  const existing = (data || [])[0] as PtoPolicy | undefined
  if (existing) return existing
  const { data: created, error } = await supabase
    .from('pto_policies')
    .insert({ org_id: orgId, name: 'Standard', is_default: true, rules: defaultBands() })
    .select('*')
    .single()
  if (error) throw new Error(`Could not create the PTO policy: ${errorText(error)}`)
  return created as PtoPolicy
}

export async function savePolicyRules(policyId: string, rules: PtoBand[]): Promise<void> {
  const { error } = await supabase.from('pto_policies').update({ rules }).eq('id', policyId)
  if (error) throw new Error(`Could not save the PTO bands: ${errorText(error)}`)
}

export async function createPtoRequest(args: {
  orgId: string
  teamMemberId: string
  startDate: string
  endDate: string
  reason: PtoReason
  notes?: string | null
}): Promise<void> {
  const { error } = await supabase.from('pto_requests').insert({
    org_id: args.orgId,
    team_member_id: args.teamMemberId,
    start_date: args.startDate,
    end_date: args.endDate,
    reason: args.reason,
    status: 'pending',
    notes: args.notes ?? null,
  })
  if (error) throw new Error(`Could not send the request: ${errorText(error)}`)

  // Auto-task (October batch item 2): the PTO coordinator gets a Today task.
  // Best-effort and not awaited by the requester's success — fireAutoTask
  // never throws, and the request is already saved.
  void (async () => {
    const roster = await listAssignees(args.orgId)
    const name = roster.find((m) => m.id === args.teamMemberId)?.name || 'Team member'
    await fireAutoTask(args.orgId, 'pto_coordinator', {
      title: `PTO request · ${name} · ${formatDateRange(args.startDate, args.endDate)}`,
    })
  })()
}

/** Remove the capacity_overrides this request would have written (used on
 *  deny/delete, and before a re-approve to avoid duplicates). */
async function clearOverridesFor(req: PtoRequest, db: Db = supabase): Promise<void> {
  // 145: a WFH row never wrote a capacity row, so there's nothing of its own
  // to clear — and clearing would take out a real call-out on the same day.
  if (!takesCapacity(req)) return
  const days = weekdaysInRange(req.start_date, req.end_date)
  if (days.length === 0) return
  // ⛔ THE ERROR WAS NOT CHECKED. An RLS refusal here returned quietly and
  // approval carried on, so a half-applied approval looked identical to a
  // working one. Kaylin's "the approve button doesn't work" had no way to
  // surface whatever was actually refusing.
  const { error } = await db
    .from('capacity_overrides')
    .delete()
    .eq('org_id', req.org_id)
    .eq('team_member_id', req.team_member_id)
    .in('override_date', days)
  if (error) {
    throw new Error(`Could not clear the old time-off days: ${errorText(error)}`)
  }
}

/** Approve: flip status + write one capacity_overrides row per weekday. The
 *  per-day hours_reduction is the member's own daily hours so /capacity
 *  subtracts the right amount. */
export async function approvePtoRequest(
  req: PtoRequest,
  approvedByUserId: string,
  member: TeamMember | undefined,
  orgHrsPerWeek: number,
  /** 139: approve as unpaid (the accountant takes it out of their hours). */
  pay?: 'pto' | 'unpaid',
): Promise<void> {
  await clearOverridesFor(req)
  await writeOverridesFor(req, member, orgHrsPerWeek)
  // ⛔ `.select()` IS THE WHOLE POINT. A zero-row UPDATE returns
  // `{ error: null }`, so an RLS refusal is indistinguishable from success —
  // the request stays `pending`, the button appears to do nothing, and no
  // error is raised anywhere. That is exactly the reported symptom.
  const { data: updated, error: updErr } = await supabase
    .from('pto_requests')
    .update({ status: 'approved', approved_by: approvedByUserId, approved_at: new Date().toISOString(), ...(pay ? { pay } : {}) })
    .eq('id', req.id)
    .select('id')
  if (updErr) throw new Error(`Could not mark the request approved: ${errorText(updErr)}`)
  if (!updated || updated.length === 0) {
    throw new Error(
      'The request was not updated — the database refused the write. ' +
        'The time-off days were cleared, so re-approving is safe.',
    )
  }
}

/** One capacity_overrides row per weekday: the member's whole day, or the
 *  part-day hours (139) when the row has them. */
async function writeOverridesFor(req: PtoRequest, member: TeamMember | undefined, orgHrsPerWeek: number, db: Db = supabase): Promise<void> {
  if (!takesCapacity(req)) return
  const days = weekdaysInRange(req.start_date, req.end_date)
  const daily = member ? memberDailyHours(member, orgHrsPerWeek) : 0
  const part = req.hours != null && Number(req.hours) > 0 && Number(req.hours) < daily
  const hoursReduction = part ? Number(req.hours) : daily
  if (days.length > 0) {
    const rows = days.map((d) => ({
      org_id: req.org_id,
      override_date: d,
      team_member_id: req.team_member_id,
      reason: req.kind === 'call_out' ? `Call-out${req.why ? ` — ${req.why}` : ''}` : req.reason || 'PTO',
      hours_reduction: hoursReduction,
      is_full_day: !part,
    }))
    const { error } = await db.from('capacity_overrides').insert(rows)
    // Worded, with the database's own reason + code (2026-11-12: this was a
    // raw throw, so the banner only ever said "Could not approve").
    if (error) throw new Error(`Could not write the time-off days to capacity: ${errorText(error)}`)
  }
}

export async function denyPtoRequest(req: PtoRequest, approvedByUserId: string): Promise<void> {
  await clearOverridesFor(req)
  // Same zero-row trap as approve — a refused deny would silently leave the
  // request pending and look like a dead button.
  const { data, error } = await supabase
    .from('pto_requests')
    .update({ status: 'denied', approved_by: approvedByUserId, approved_at: new Date().toISOString() })
    .eq('id', req.id)
    .select('id')
  if (error) throw new Error(`Could not mark the request denied: ${errorText(error)}`)
  if (!data || data.length === 0) {
    throw new Error('The request was not updated — the database refused the write.')
  }
}

export async function deletePtoRequest(req: PtoRequest): Promise<void> {
  await clearOverridesFor(req)
  const { data, error } = await supabase
    .from('pto_requests')
    .delete()
    .eq('id', req.id)
    .select('id')
  if (error) throw new Error(`Could not delete the request: ${errorText(error)}`)
  if (!data || data.length === 0) {
    throw new Error('The request was not deleted — the database refused the write.')
  }
}

// ── Call-outs, WFH, past time off + the accountant list (139 / 145) ────────

export const CALL_OUT_WHY = ['Sick', 'Family', 'Travel delay', 'Car trouble', 'Other'] as const

export interface TimeOffInput {
  orgId: string
  member: TeamMember
  startDate: string
  endDate: string
  /** Hours per day for a part day; null = all day. */
  hours: number | null
  kind: TimeOffKind
  /** null = not decided (call-outs only). Ignored for WFH. */
  pay: 'pto' | 'unpaid' | null
  /** Call-out reason as picked (Sick, Family, …). */
  why?: string | null
  /** A request's reason (062 enum). */
  reason?: PtoReason
  notes?: string | null
  loggedBy: string
  orgHrsPerWeek: number
  /** Past time off the accountant already dealt with (unpaid only). */
  accountantTold?: boolean
}

/** The pto_requests row a manager-logged entry becomes. Pure — every rule
 *  about what a kind may carry lives here, so no caller can write a WFH row
 *  with a pay value or put paid time in front of the accountant. */
export function timeOffRow(a: TimeOffInput, nowISO: string) {
  const wfh = a.kind === 'wfh'
  // A request has no "undecided": no pay value already means paid from PTO.
  const pay = wfh ? null : a.pay
  const why = a.kind === 'call_out' ? a.why || 'Other' : null
  return {
    org_id: a.orgId,
    team_member_id: a.member.id,
    start_date: a.startDate,
    end_date: a.endDate,
    reason: (a.kind === 'call_out' ? (why === 'Sick' ? 'Sick' : 'Other') : wfh ? 'Other' : a.reason || 'PTO') as PtoReason,
    status: 'approved' as const,
    notes: a.notes?.trim() || null,
    approved_by: a.loggedBy,
    approved_at: nowISO,
    kind: a.kind,
    pay,
    hours: a.hours,
    why,
    logged_by: a.loggedBy,
    accountant_sent_at: pay === 'unpaid' && a.accountantTold ? nowISO : null,
  }
}

/** A manager logs time off nobody asked for ahead (call-out), a day worked
 *  from home (WFH), or time off that was missed in the past. Approved on the
 *  spot. Everything but WFH comes off capacity — past dates too, because
 *  Reports reads history from the same rows. THE one insert for all three. */
export async function logTimeOff(args: TimeOffInput, db: Db = supabase): Promise<PtoRequest> {
  const { data, error } = await db
    .from('pto_requests')
    .insert(timeOffRow(args, new Date().toISOString()))
    .select('*')
    .single()
  if (error || !data) {
    if (error && args.kind === 'wfh' && /kind_check|check constraint/i.test(error.message || '')) {
      throw new Error('Working from home needs migration 145 on this database.')
    }
    if (error && /kind|pay|hours|why|logged_by/.test(error.message || '')) {
      throw new Error('Call-outs need migration 139 on this database.')
    }
    throw new Error(`Could not save it: ${errorText(error)}`)
  }
  const row = data as PtoRequest
  await clearOverridesFor(row, db)
  await writeOverridesFor(row, args.member, args.orgHrsPerWeek, db)
  return row
}

/** Time off this person already has on any of these days (denied rows don't
 *  count). "Add past time off" refuses an overlap so a day is never paid twice. */
export function overlappingTimeOff(requests: PtoRequest[], memberId: string, startISO: string, endISO: string): PtoRequest[] {
  return requests.filter((r) => r.team_member_id === memberId && r.status !== 'denied' && r.start_date <= endISO && r.end_date >= startISO)
}

/** Decide (or change) how a call-out / time off is paid. Moving it OFF unpaid
 *  clears the accountant stamp, so a re-flip to unpaid is reported again. */
export async function setTimeOffPay(req: PtoRequest, pay: 'pto' | 'unpaid'): Promise<void> {
  if (req.kind === 'wfh') throw new Error('Working from home is paid as normal — there’s nothing to settle.')
  const patch: Record<string, unknown> = { pay }
  if (pay !== 'unpaid') patch.accountant_sent_at = null
  const { data, error } = await supabase.from('pto_requests').update(patch).eq('id', req.id).select('id')
  if (error) throw new Error(`Could not save how it’s paid: ${errorText(error)}`)
  if (!data || data.length === 0) throw new Error('That didn’t save — the database refused the write.')
}

/** "Sent" on the accountant list — ONLY the rows named. One id for a row's own
 *  Sent check, the whole list for "Mark all sent". Nothing else is touched, so
 *  a new unpaid item can never clear an older one. */
export async function markAccountantSent(ids: string[], db: Db = supabase): Promise<void> {
  if (!ids.length) return
  const { data, error } = await db
    .from('pto_requests')
    .update({ accountant_sent_at: new Date().toISOString() })
    .in('id', ids)
    .select('id')
  if (error) throw new Error(`Could not mark it sent: ${errorText(error)}`)
  if (!data || data.length !== ids.length) throw new Error('Not every row was marked — the database refused part of the write.')
}

/** The pay period holding `todayISO`, from an anchor (any period's first day)
 *  and a length. No anchor → two-week periods starting on a Monday. */
export function payPeriodFor(todayISO: string, anchorISO: string | null | undefined, days = 14): { start: string; end: string } {
  const len = Math.max(1, Math.round(days) || 14)
  const t = Date.UTC(+todayISO.slice(0, 4), +todayISO.slice(5, 7) - 1, +todayISO.slice(8, 10))
  let a: number
  if (anchorISO && /^\d{4}-\d{2}-\d{2}$/.test(anchorISO)) {
    a = Date.UTC(+anchorISO.slice(0, 4), +anchorISO.slice(5, 7) - 1, +anchorISO.slice(8, 10))
  } else {
    a = Date.UTC(2026, 0, 5) // a Monday
  }
  const DAY = 86400000
  const n = Math.floor((t - a) / DAY / len)
  const start = a + n * len * DAY
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  return { start: iso(start), end: iso(start + (len - 1) * DAY) }
}

/** Unpaid time the accountant hasn't been told about yet (any period).
 *  WFH can't get here (it has no pay), and is shut out by name as well. */
export function accountantList(requests: PtoRequest[]): PtoRequest[] {
  return requests
    .filter((r) => r.status === 'approved' && r.kind !== 'wfh' && r.pay === 'unpaid' && !r.accountant_sent_at)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))
}

/** Call-outs nobody has decided PTO-or-unpaid for yet. */
export function undecidedCallOuts(requests: PtoRequest[]): PtoRequest[] {
  return requests
    .filter((r) => r.kind === 'call_out' && r.status === 'approved' && !r.pay)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))
}

export interface AccountantRow {
  name: string
  start_date: string
  end_date: string
  hours: number | null
  why: string | null
  dailyHours: number
}

/** "Copy for accountant": plain text for the clipboard. A header per pay
 *  period, then one line each — person · date(s) · hours · reason. Nothing is
 *  sent from the app; the manager pastes it wherever they talk to the
 *  accountant. (Replaced the prefilled mailto, 2026-12-29.) */
export function accountantText(args: {
  orgName: string
  rows: AccountantRow[]
  payPeriodAnchor?: string | null
  payPeriodDays?: number | null
}): string {
  const groups = new Map<string, { period: { start: string; end: string }; lines: string[] }>()
  for (const r of [...args.rows].sort((a, b) => a.start_date.localeCompare(b.start_date) || a.name.localeCompare(b.name))) {
    const period = payPeriodFor(r.start_date, args.payPeriodAnchor, args.payPeriodDays || 14)
    const days = countWeekdays(r.start_date, r.end_date)
    const hrs = (r.hours != null && r.hours > 0 ? Math.min(r.hours, r.dailyHours) : r.dailyHours) * days
    const g = groups.get(period.start) || { period, lines: [] }
    g.lines.push([r.name, formatDateRange(r.start_date, r.end_date), `${Math.round(hrs * 10) / 10}h`, r.why].filter(Boolean).join(' · '))
    groups.set(period.start, g)
  }
  const out = [`${args.orgName} — unpaid time off to take out of hours`]
  for (const g of [...groups.values()].sort((a, b) => a.period.start.localeCompare(b.period.start))) {
    out.push('', `Pay period ${formatDateRange(g.period.start, g.period.end)}`, ...g.lines)
  }
  return out.join('\n')
}
