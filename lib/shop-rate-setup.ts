// lib/shop-rate-setup.ts - first-principles shop rate compute + IO.
// Spec: mockups/shop-rate-setup-mockup.html (canonical). BUILD-ORDER Phase 12 item 12.
//
// Four walkthrough screens capture three input groups, which persist to
// the jsonb columns added in migration 022. The Result screen derives
// a blended shop rate and writes the user's chosen value to
// orgs.shop_rate (existing column).
//
//   annual_overhead    = Σ overhead_inputs (monthly × 12 + annuals)
//   annual_team_comp   = Σ team_members.annual_comp
//   billable_hours_yr  = hrs_per_week × weeks_per_year × utilization%
//   derived_shop_rate  = (annual_overhead + annual_team_comp) / billable_hours_yr
//
// Re-entry: show derived alongside current orgs.shop_rate; user picks
// each time. No persistent "is this an override" flag — see migration
// 022 header for rationale.

import { supabase } from './supabase'
import { updateOrgChecked } from './org-write'
import { mergeTeam } from './team-merge'
import { applyTeamComp, loadTeamComp } from './team-comp'
import { LEARN_WINDOW_DAYS, memberDeptMix, type DeptMix } from './dept-mix'

export type Period = 'monthly' | 'annual'

export interface OverheadInput {
  amount: number
  period: Period
}

export type OverheadInputs = Record<string, OverheadInput>

export interface TeamMember {
  id: string
  name: string
  annual_comp: number
  /** Whether this person's time gets billed to jobs. Owner admin time,
   *  office managers = false; everyone touching production = true. Drives
   *  billable_hours_year's people multiplier. Non-billable still counts
   *  toward total payroll cost (the numerator). */
  billable: boolean
  /** Department assignments — array of departments.id (UUID). Single
   *  source of truth for schedule capacity per dept: a billable member
   *  contributes `hours_per_week / 5` hours per working day to every dept
   *  they're assigned to (see deptDailyHoursByTeam). Replaces the legacy
   *  split where /team wrote department_members rows + the schedule read
   *  those rows for capacity. The walkthrough doesn't populate this —
   *  defaults to []. */
  dept_assignments: string[]
  /** Whether this person appears in the task assignee picker. Most of a
   *  shop doesn't run off the action list — managers plus the odd lead — and
   *  an assignee list with everyone in it is noise.
   *
   *  Defaults TRUE on rows that predate the flag: an empty picker reads as
   *  "assignment is broken", which is exactly the bug this followed. Trim it
   *  on /team rather than starting from nobody. */
  tasks_enabled: boolean
  /** Optional FK to users.id, kept for time-tracking surfaces that
   *  reference users (clock-in, time_entries.user_id). Set when /team
   *  creates a login for this person (the account is the one explicit
   *  bridge). NULL for payroll-only members. */
  user_id?: string | null
  // ── Depth fields (chunk A1). All optional/backfilled so pre-existing
  // jsonb rows keep working; the /team edit pane fills them in. ──
  /** Contact email. Also seeds the login email when an account is created. */
  email?: string | null
  phone?: string | null
  title?: string | null
  /** ISO date (YYYY-MM-DD). Drives PTO tenure bands (chunk B). */
  start_date?: string | null
  /** ISO date (YYYY-MM-DD), optional. Shown on the expanded roster card.
   *  ⚠️ NOTHING DERIVES FROM THIS and nothing should — `start_date` is the
   *  field the PTO tenure bands read. A birthday that quietly became a tenure
   *  input would move people between accrual bands for no visible reason. */
  birthday?: string | null
  /** 2026-11-30 — home address, contact only. Nothing derives from it. */
  address?: string | null
  /** Per-person scheduled hours/week. Feeds BOTH the shop-rate billable
   *  denominator and per-dept capacity (hours_per_week / 5 per working
   *  day). Defaults from the org billable inputs (40) so existing members
   *  compute exactly as before. */
  hours_per_week?: number
  /** Active on the roster. Inactive members drop out of capacity, the
   *  shop-rate denominator, and the worker app. Defaults true. */
  active?: boolean
  /** 2026-11-06 — a PINNED department split, deptId → percent ("Eng 100").
   *  Set on /team when the future won't look like the past; null / absent =
   *  learn it from tracked time (lib/dept-mix). Never changes the member's
   *  total hours, only how they divide. */
  dept_split?: Record<string, number> | null
}

/** member id → dept id → minutes tracked in the learn window (see
 *  loadTrackedDeptMinutes). Feeds the learned split. */
export type TrackedDeptMinutes = Record<string, Record<string, number>>

/** Standard work week used to convert a per-person weekly hours figure
 *  into a per-working-day rate for capacity math. */
export const WORK_DAYS_PER_WEEK = 5

/** A member's scheduled hours per working day (hours_per_week / 5).
 *  Falls back to the org default (40/wk → 8/day) when unset. */
export function memberDailyHours(m: TeamMember, defaultHrsPerWeek = 40): number {
  const hpw = Number(m.hours_per_week) || defaultHrsPerWeek
  return hpw / WORK_DAYS_PER_WEEK
}

/** Per-dept daily capacity hours from the team roster: for each active
 *  billable member, their per-day hours SPLIT across the departments
 *  they're assigned to — pinned, else LEARNED from `tracked`, else evenly
 *  (lib/dept-mix; the fractions always sum to 1, so no hour counts twice). This is the single source both /capacity and
 *  /schedule use in place of the old `headcount × dept.hours_per_day`.
 *
 *  The split is the point. This used to add a member's FULL day to EVERY
 *  dept they belonged to, so one person in assembly + install advertised 8h
 *  in each — 16h of capacity from an 8h human. Shop-wide capacity read as
 *  headcount × hours × (departments per head), which quietly said there was
 *  room for work nobody could do.
 *
 *  Even thirds is an APPROXIMATION and known to be one: Andrew's real pattern
 *  is time-varying ("a month on install, two days in the shop"). It's right
 *  in aggregate — the shop-wide total is now exactly headcount × hours — and
 *  wrong for any given week. The truthful version is week-by-week crew
 *  assignment, listed unscoped under "Next"; don't mistake this for it.
 *
 *  NOT the shop rate. `sumBillableHoursYear` counts each member once and was
 *  always correct — leave it alone. */
export function deptDailyHoursByTeam(
  team: TeamMember[],
  defaultHrsPerWeek = 40,
  /** Depts with counts_in_capacity = false (128 — management). A member's
   *  day splits over their OTHER depts only; someone only in excluded depts
   *  adds nothing. */
  excludedDeptIds?: ReadonlySet<string>,
  /** Trailing tracked minutes per member per dept → the LEARNED split. Omit
   *  and a member's day splits pinned-else-even. */
  tracked?: TrackedDeptMinutes | null,
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const m of team || []) {
    if (!m.billable) continue
    if (m.active === false) continue
    const daily = memberDailyHours(m, defaultHrsPerWeek)
    if (daily <= 0) continue
    for (const [deptId, f] of memberMix(m, excludedDeptIds, tracked).shares) {
      out[deptId] = (out[deptId] || 0) + daily * f
    }
  }
  return out
}

/** One member's dept split as capacity uses it — the SAME call for capacity
 *  and for its PTO subtraction, so the two can never disagree. */
export function memberMix(
  m: TeamMember,
  excludedDeptIds?: ReadonlySet<string>,
  tracked?: TrackedDeptMinutes | null,
): DeptMix {
  return memberDeptMix(m, countingDepts(m, excludedDeptIds), tracked ? tracked[m.id] || {} : null)
}

/**
 * Minutes each roster member tracked per department over the last
 * LEARN_WINDOW_DAYS (completed entries, any project). Members without a
 * login have nothing tracked → they stay pinned-or-even.
 */
export async function loadTrackedDeptMinutes(
  orgId: string,
  team: TeamMember[],
  now = new Date(),
): Promise<TrackedDeptMinutes> {
  const memberByUser = new Map<string, string>()
  for (const m of team || []) if (m.user_id) memberByUser.set(m.user_id, m.id)
  const out: TrackedDeptMinutes = {}
  if (memberByUser.size === 0) return out
  const from = new Date(now)
  from.setDate(from.getDate() - LEARN_WINDOW_DAYS)
  for (let at = 0; ; at += 1000) {
    const { data, error } = await supabase
      .from('time_entries')
      .select('user_id, department_id, duration_minutes')
      .eq('org_id', orgId)
      .in('user_id', [...memberByUser.keys()])
      .not('department_id', 'is', null)
      .not('ended_at', 'is', null)
      .gte('started_at', from.toISOString())
      .order('id')
      .range(at, at + 999)
    if (error) throw error
    for (const e of (data || []) as Array<{ user_id: string; department_id: string; duration_minutes: number | null }>) {
      const mid = memberByUser.get(e.user_id)
      if (!mid) continue
      const row = (out[mid] ||= {})
      row[e.department_id] = (row[e.department_id] || 0) + (Number(e.duration_minutes) || 0)
    }
    if (!data || data.length < 1000) break
  }
  return out
}

/** A member's dept_assignments minus non-counting depts (128). */
export function countingDepts(m: TeamMember, excludedDeptIds?: ReadonlySet<string>): string[] {
  const depts = m.dept_assignments || []
  return excludedDeptIds && excludedDeptIds.size ? depts.filter((d) => !excludedDeptIds.has(d)) : depts
}

/** The excluded-dept set from a departments read (counts_in_capacity false;
 *  a pre-128 row without the column counts). */
export function excludedCapacityDepts(depts: Array<{ id: string; counts_in_capacity?: boolean | null }>): Set<string> {
  return new Set(depts.filter((d) => d.counts_in_capacity === false).map((d) => d.id))
}

/** A capacity_overrides row, as far as capacity math cares (045). */
export interface CapacityOverrideRow {
  override_date: string
  team_member_id: string | null
  department_id: string | null
  reason?: string | null
  hours_reduction: number | null
}

/**
 * Hours each override takes out of each department, per day — the
 * subtraction half of `deptDailyHoursByTeam`, using the SAME split
 * (`memberMix` — pinned / learned / even) so the two can never disagree
 * (October batch item 7; learned split 2026-11-06).
 *
 * Returns `date → deptId → hours`.
 *
 *   · Individual PTO (team_member_id set): the member's hours_reduction (0 →
 *     their own daily hours) split across their depts by their mix —
 *     exactly the share they ADDED to each dept. Skipped when the member
 *     doesn't count toward capacity at all (non-billable, inactive, no
 *     depts, off the roster): their day off removes nothing that was there.
 *     Capped at the member's own day so a stray 24h row can't eat a dept.
 *   · Company holiday (no member, no dept): every dept loses its whole day.
 *   · Dept-scoped holiday (no member, dept set): that dept loses its whole day.
 *   · "Reassigned to …" rows move a person, they don't remove one — skipped,
 *     same as the schedule engine's headcount builder.
 *
 * Callers clamp at zero after subtracting; this just reports what's out.
 */
export function capacityReductionsByDay(
  overrides: CapacityOverrideRow[],
  team: TeamMember[],
  defaultHrsPerWeek = 40,
  excludedDeptIds?: ReadonlySet<string>,
  /** The same tracked minutes deptDailyHoursByTeam was given. */
  tracked?: TrackedDeptMinutes | null,
): Record<string, Record<string, number>> {
  const dailyByDept = deptDailyHoursByTeam(team, defaultHrsPerWeek, excludedDeptIds, tracked)
  const byId = new Map((team || []).map((m) => [m.id, m]))
  const out: Record<string, Record<string, number>> = {}
  const add = (date: string, deptId: string, h: number) => {
    if (!(h > 0)) return
    const day = (out[date] ||= {})
    day[deptId] = (day[deptId] || 0) + h
  }
  // A holiday already removes the whole dept-day; PTO on the same day must
  // not subtract on top of it.
  const holidayDepts: Record<string, Set<string> | 'all'> = {}

  for (const ov of overrides || []) {
    if (ov.team_member_id) continue
    if (ov.reason?.startsWith('Reassigned to')) continue
    if (!ov.department_id) {
      holidayDepts[ov.override_date] = 'all'
      for (const [deptId, h] of Object.entries(dailyByDept)) add(ov.override_date, deptId, h)
    } else {
      if (excludedDeptIds?.has(ov.department_id)) continue
      const cur = holidayDepts[ov.override_date]
      if (cur === 'all') continue
      const set = cur || new Set<string>()
      if (set.has(ov.department_id)) continue
      set.add(ov.department_id)
      holidayDepts[ov.override_date] = set
      add(ov.override_date, ov.department_id, dailyByDept[ov.department_id] || 0)
    }
  }

  for (const ov of overrides || []) {
    if (!ov.team_member_id) continue
    if (ov.reason?.startsWith('Reassigned to')) continue
    const m = byId.get(ov.team_member_id)
    if (!m || !m.billable || m.active === false) continue
    const shares = memberMix(m, excludedDeptIds, tracked).shares
    if (shares.length === 0) continue
    const daily = memberDailyHours(m, defaultHrsPerWeek)
    const raw = Number(ov.hours_reduction) || 0
    const hours = Math.min(raw > 0 ? raw : daily, daily)
    const hol = holidayDepts[ov.override_date]
    for (const [deptId, f] of shares) {
      if (hol === 'all' || (hol && hol.has(deptId))) continue
      add(ov.override_date, deptId, hours * f)
    }
  }
  return out
}

export interface BillableHoursInputs {
  hrs_per_week: number
  weeks_per_year: number
  utilization_pct: number
}

export const DEFAULT_OVERHEAD_CATEGORIES: string[] = [
  'Rent',
  'Utilities',
  'Insurance',
  'Software',
  'Vehicle',
  'Shop consumables',
  'Tools',
  'Other',
]
// "Admin" is intentionally not a default overhead line. Owner admin time
// and office-manager salary belong on the Team list with billable=false
// so they flow into the numerator without inflating billable hours.

export function emptyOverheadInputs(): OverheadInputs {
  const out: OverheadInputs = {}
  for (const c of DEFAULT_OVERHEAD_CATEGORIES) {
    out[c] = { amount: 0, period: 'monthly' }
  }
  return out
}

export function defaultBillableHoursInputs(): BillableHoursInputs {
  return { hrs_per_week: 40, weeks_per_year: 48, utilization_pct: 70 }
}

export function makeTeamMember(
  name = '',
  annual_comp = 0,
  billable = true
): TeamMember {
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `tm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  return { id, name, annual_comp, billable, dept_assignments: [], tasks_enabled: true, active: true }
}

/** Floor of 1 so an empty-team state doesn't divide by zero in the
 *  derived rate calc. The Result screen still surfaces the zero-state
 *  honestly via the math breakdown text. Inactive members are excluded. */
export function countBillable(team: TeamMember[]): number {
  return (team || []).filter((m) => m.billable && m.active !== false).length || 1
}

export function normalizeOverheadAnnual(i: OverheadInput): number {
  const a = Number(i.amount) || 0
  return i.period === 'monthly' ? a * 12 : a
}

export function sumOverheadAnnual(inputs: OverheadInputs): number {
  let total = 0
  for (const key of Object.keys(inputs || {})) {
    total += normalizeOverheadAnnual(inputs[key])
  }
  return total
}

export function sumTeamAnnualComp(team: TeamMember[]): number {
  let total = 0
  // Inactive members aren't on payroll, so they leave the numerator too.
  for (const m of team || []) {
    if (m.active === false) continue
    total += Number(m.annual_comp) || 0
  }
  return total
}

/** Legacy uniform billable-hours calc (everyone at the org hrs/week).
 *  Kept for the onboarding walkthrough + settings display; the derived
 *  rate itself now uses the per-person sumBillableHoursYear below. For a
 *  team where nobody overrides hours_per_week the two agree exactly. */
export function computeBillableHoursYear(
  b: BillableHoursInputs,
  billablePeople: number
): number {
  const hpw = Number(b?.hrs_per_week) || 0
  const wpy = Number(b?.weeks_per_year) || 0
  const util = Number(b?.utilization_pct) || 0
  const n = Math.max(1, Number(billablePeople) || 0)
  return n * hpw * wpy * (util / 100)
}

/** Per-person billable hours/year: sum each active billable member's own
 *  hours_per_week (falling back to the org default) × weeks × utilization.
 *  This is the denominator the derived shop rate uses. */
export function sumBillableHoursYear(
  team: TeamMember[],
  b: BillableHoursInputs
): number {
  const wpy = Number(b?.weeks_per_year) || 0
  const util = Number(b?.utilization_pct) || 0
  const defHpw = Number(b?.hrs_per_week) || 0
  let total = 0
  for (const m of team || []) {
    if (!m.billable) continue
    if (m.active === false) continue
    const hpw = Number(m.hours_per_week) || defHpw
    total += hpw * wpy * (util / 100)
  }
  return total
}

export function computeDerivedShopRate(
  overhead: OverheadInputs,
  team: TeamMember[],
  billable: BillableHoursInputs
): number {
  const hours = sumBillableHoursYear(team, billable)
  if (hours <= 0) return 0
  // Numerator is ALL payroll + ALL overhead — non-billable people still
  // cost money. The billable flag only shapes the denominator.
  return (sumOverheadAnnual(overhead) + sumTeamAnnualComp(team)) / hours
}

// ── Storage ──

export interface ShopRateSetup {
  shopRate: number
  overhead: OverheadInputs
  team: TeamMember[]
  billable: BillableHoursInputs
}

export async function loadShopRateSetup(
  orgId: string,
  client: typeof supabase = supabase,
): Promise<ShopRateSetup> {
  const { data, error } = await client
    .from('orgs')
    .select('shop_rate, overhead_inputs, team_members, billable_hours_inputs')
    .eq('id', orgId)
    .single()
  if (error) throw error
  const row = (data || {}) as {
    shop_rate: number | null
    overhead_inputs: OverheadInputs | null
    team_members: Array<Partial<TeamMember>> | null
    billable_hours_inputs: BillableHoursInputs | null
  }
  // Salary lives in `team_compensation` (087), owner-only at the DB level.
  // applyTeamComp falls back to the blob value when the table has no row, so
  // this is correct before the migration, after it, and after 088 clears the
  // blob. A caller who isn't allowed to see salaries simply gets zeros.
  const team = applyTeamComp(
    normalizeTeamMembers(row.team_members ?? []),
    await loadTeamComp(orgId, client),
  )
  return {
    shopRate: Number(row.shop_rate) || 0,
    overhead: row.overhead_inputs ?? emptyOverheadInputs(),
    team,
    billable: row.billable_hours_inputs ?? defaultBillableHoursInputs(),
  }
}

/**
 * Stored jsonb → the TeamMember shape the app works with.
 *
 * Backfills billable=true for members predating the flag (only an explicit
 * `false` persists), and dept_assignments=[] for those predating the jsonb
 * dept-assignment migration (the schedule reads missing as "no dept", i.e.
 * zero capacity). Exported because the merge path has to normalize the
 * server's copy the same way the loader does — otherwise a field would look
 * "changed" purely because one side was undefined and the other null.
 */
export function normalizeTeamMembers(
  raw: Array<Partial<TeamMember>>,
): TeamMember[] {
  return (raw ?? []).map((m) => ({
    id: String(m.id ?? makeTeamMember().id),
    name: String(m.name ?? ''),
    annual_comp: Number(m.annual_comp) || 0,
    billable: m.billable === false ? false : true,
    tasks_enabled: (m as { tasks_enabled?: unknown }).tasks_enabled === false ? false : true,
    dept_assignments: Array.isArray((m as { dept_assignments?: unknown }).dept_assignments)
      ? ((m as { dept_assignments: unknown[] }).dept_assignments).map(String)
      : [],
    user_id: m.user_id ? String(m.user_id) : null,
    // Depth fields (chunk A1) — undefined on pre-existing rows; the edit
    // pane fills them. active defaults true so old members stay counted.
    email: m.email ? String(m.email) : null,
    phone: m.phone ? String(m.phone) : null,
    title: m.title ? String(m.title) : null,
    start_date: m.start_date ? String(m.start_date) : null,
    // ⛔ THIS OBJECT IS AN ALLOWLIST. Anything not named here is DROPPED on
    // every load and every merge — a new jsonb field that isn't added right
    // here saves once, vanishes on reload, and looks like a broken autosave.
    birthday: m.birthday ? String(m.birthday) : null,
    hours_per_week:
      m.hours_per_week != null && String(m.hours_per_week).trim() !== ''
        ? Number(m.hours_per_week)
        : undefined,
    active: m.active === false ? false : true,
    // 2026-11-30: dept_split was missing from this allowlist, so a pinned
    // split was dropped on every load/merge read; address is new.
    dept_split:
      (m as { dept_split?: unknown }).dept_split && typeof (m as { dept_split?: unknown }).dept_split === 'object'
        ? ((m as { dept_split: Record<string, number> }).dept_split)
        : null,
    address: (m as { address?: unknown }).address ? String((m as { address: unknown }).address) : null,
  }))
}

export async function saveShopRateInputs(
  orgId: string,
  patch: Partial<{
    overhead: OverheadInputs
    team: TeamMember[]
    billable: BillableHoursInputs
  }>
): Promise<void> {
  const update: Record<string, unknown> = {}
  if (patch.overhead !== undefined) update.overhead_inputs = patch.overhead
  if (patch.team !== undefined) update.team_members = patch.team
  if (patch.billable !== undefined) update.billable_hours_inputs = patch.billable
  if (Object.keys(update).length === 0) return
  await updateOrgChecked(orgId, update)
}

export async function saveShopRate(orgId: string, rate: number): Promise<void> {
  await updateOrgChecked(orgId, { shop_rate: rate })
}

/**
 * Save the roster WITHOUT clobbering edits made elsewhere.
 *
 * `team_members` is a single jsonb column that both /team and /settings edit,
 * and both used to write their whole array — so whichever saved last silently
 * reverted everything the other had changed since it loaded. Observed live: a
 * title went "sdff" → "New test title" → back to "sdff".
 *
 * Instead: re-read the row at write time and three-way merge (see
 * lib/team-merge). Only fields this page actually changed are applied; anything
 * it never touched keeps the server's value.
 *
 * @param base the roster this page loaded — the merge needs it to tell an edit
 *             from an untouched field. Null falls back to a plain overwrite.
 */
export async function saveTeamMembersMerged(
  orgId: string,
  base: TeamMember[] | null,
  next: TeamMember[],
): Promise<void> {
  if (!base) {
    await updateOrgChecked(orgId, { team_members: next })
    return
  }
  const { data, error } = await supabase
    .from('orgs')
    .select('team_members')
    .eq('id', orgId)
    .single()
  // Can't see the current value (RLS, transient failure) — writing our whole
  // array here is exactly the clobber this function exists to prevent, so bail
  // loudly and let the caller surface it.
  if (error) throw error
  const current = normalizeTeamMembers(
    (data?.team_members as Array<Partial<TeamMember>> | null) ?? [],
  )
  const merged = mergeTeam(base, next, current)

  // Strip salary on the way out — it belongs to team_compensation now, and a
  // roster write (from a manager, or from a page that only ever saw zeros)
  // must not be able to set or blank it.
  //
  // ONLY once it's provably safe to. If migration 087 hasn't run, or this
  // caller can't read the comp table, dropping the figures here would delete
  // the only copy. So: strip when the table answers with figures for this org,
  // otherwise leave the blob's values exactly as the merge produced them.
  // That makes the code correct whether it deploys before or after 087.
  const comp = await loadTeamComp(orgId)
  const compIsSafelyStored = Object.keys(comp).length > 0
  const payload = compIsSafelyStored
    ? merged.map((m) => {
        const { annual_comp: _movedToTeamCompensation, ...rest } = m
        return rest as TeamMember
      })
    : merged

  await updateOrgChecked(orgId, { team_members: payload })
}
