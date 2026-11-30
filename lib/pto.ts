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

export type PtoReason = 'PTO' | 'Sick' | 'Personal' | 'Other'
export type PtoStatus = 'pending' | 'approved' | 'denied'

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
  /** 139. 'call_out' = last-minute / unrequested time off a manager logged. */
  kind?: 'request' | 'call_out'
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
  if (r.kind === 'call_out') return r.pay === 'pto'
  return r.pay !== 'unpaid'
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
async function clearOverridesFor(req: PtoRequest): Promise<void> {
  const days = weekdaysInRange(req.start_date, req.end_date)
  if (days.length === 0) return
  // ⛔ THE ERROR WAS NOT CHECKED. An RLS refusal here returned quietly and
  // approval carried on, so a half-applied approval looked identical to a
  // working one. Kaylin's "the approve button doesn't work" had no way to
  // surface whatever was actually refusing.
  const { error } = await supabase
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
async function writeOverridesFor(req: PtoRequest, member: TeamMember | undefined, orgHrsPerWeek: number): Promise<void> {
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
    const { error } = await supabase.from('capacity_overrides').insert(rows)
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

// ── Call-outs + the accountant list (139) ──────────────────────────────────

export const CALL_OUT_WHY = ['Sick', 'Family', 'Travel delay', 'Car trouble', 'Other'] as const

/** A manager logs time off nobody requested ahead. It's approved on the spot
 *  (the person is already out) and comes off capacity right away; `pay` may
 *  be decided now or later (null = "Decide later"). */
export async function logCallOut(args: {
  orgId: string
  member: TeamMember
  startDate: string
  endDate: string
  /** Hours out per day for a part day; null = all day. */
  hours: number | null
  why: string
  notes?: string | null
  pay: 'pto' | 'unpaid' | null
  loggedBy: string
  orgHrsPerWeek: number
}): Promise<PtoRequest> {
  const { data, error } = await supabase
    .from('pto_requests')
    .insert({
      org_id: args.orgId,
      team_member_id: args.member.id,
      start_date: args.startDate,
      end_date: args.endDate,
      reason: args.why === 'Sick' ? 'Sick' : 'Other',
      status: 'approved',
      notes: args.notes?.trim() || null,
      approved_by: args.loggedBy,
      approved_at: new Date().toISOString(),
      kind: 'call_out',
      pay: args.pay,
      hours: args.hours,
      why: args.why,
      logged_by: args.loggedBy,
    })
    .select('*')
    .single()
  if (error || !data) {
    if (error && /kind|pay|hours|why|logged_by/.test(error.message || '')) {
      throw new Error('Call-outs need migration 139 on this database.')
    }
    throw new Error(`Could not save the call-out: ${errorText(error)}`)
  }
  const row = data as PtoRequest
  await clearOverridesFor(row)
  await writeOverridesFor(row, args.member, args.orgHrsPerWeek)
  return row
}

/** Decide (or change) how a call-out / time off is paid. Moving it OFF unpaid
 *  clears the accountant stamp, so a re-flip to unpaid is reported again. */
export async function setTimeOffPay(req: PtoRequest, pay: 'pto' | 'unpaid'): Promise<void> {
  const patch: Record<string, unknown> = { pay }
  if (pay !== 'unpaid') patch.accountant_sent_at = null
  const { data, error } = await supabase.from('pto_requests').update(patch).eq('id', req.id).select('id')
  if (error) throw new Error(`Could not save how it’s paid: ${errorText(error)}`)
  if (!data || data.length === 0) throw new Error('That didn’t save — the database refused the write.')
}

/** "Mark as sent" on the accountant list. */
export async function markAccountantSent(ids: string[]): Promise<void> {
  if (!ids.length) return
  const { data, error } = await supabase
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

/** Unpaid time the accountant hasn't been told about yet (any period). */
export function accountantList(requests: PtoRequest[]): PtoRequest[] {
  return requests
    .filter((r) => r.status === 'approved' && r.pay === 'unpaid' && !r.accountant_sent_at)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))
}

/** Call-outs nobody has decided PTO-or-unpaid for yet. */
export function undecidedCallOuts(requests: PtoRequest[]): PtoRequest[] {
  return requests
    .filter((r) => r.kind === 'call_out' && r.status === 'approved' && !r.pay)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))
}

/** The prefilled email for "Email accountant". Nothing is sent from the app —
 *  it opens the person's own mail with this filled in. */
export function accountantEmail(args: {
  to: string | null
  orgName: string
  rows: Array<{ name: string; start_date: string; end_date: string; hours: number | null; why: string | null; dailyHours: number }>
}): string {
  const lines = args.rows.map((r) => {
    const days = countWeekdays(r.start_date, r.end_date)
    const hrs = (r.hours != null && r.hours > 0 ? Math.min(r.hours, r.dailyHours) : r.dailyHours) * days
    return `- ${r.name}: ${formatDateRange(r.start_date, r.end_date)} — ${Math.round(hrs * 10) / 10}h unpaid${r.why ? ` (${r.why})` : ''}`
  })
  const subject = `${args.orgName} — unpaid time off to take out of hours`
  const body = `Hi,\n\nPlease take this unpaid time off out of payroll hours:\n\n${lines.join('\n')}\n\nThanks`
  return `mailto:${encodeURIComponent(args.to || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}
