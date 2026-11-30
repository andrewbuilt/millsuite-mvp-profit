// ============================================================================
// lib/project-hours.ts — canonical project-level hours rollup.
// ============================================================================
// Reads estimate_lines for every subproject of a project and rolls them
// up into { totalHours, deptHours }. deptHours is keyed by departments.id
// (uuid) so callers that previously read department_allocations can swap
// in this helper without changing their downstream shape.
//
// Why a shared helper: department_allocations is only seeded by
// lib/schedule-seed.ts when a project auto-advances to 'production'.
// Anything earlier in the lifecycle (sold, ninety_percent, fifty_fifty)
// has zero rows there. Surfaces that need hours for sold work — the
// /capacity drop-from-unscheduled handler, the Reports outlook chart —
// were silently writing 0h. estimate_lines is the canonical source the
// project page, subproject page, and composer staleness already use.
//
// Stage-agnostic by design: works for sold, production, installed alike.
// ============================================================================

import { supabase } from './supabase'
import {
  computeSubprojectRollup,
  loadEstimateLines,
  loadEstimateLinesForSubs,
  loadRateBook,
  type PricingContext,
} from './estimate-lines'
import { LABOR_DEPTS, type LaborDept } from './rate-book-seed'
import { computeInstallHours, type InstallPrefill } from './install-prefill'

export interface ProjectDeptHoursResult {
  totalHours: number
  // Keyed by departments.id (uuid). LaborDept keys ('eng', 'cnc', …) are
  // mapped to dept ids via department.name match (same heuristic the
  // project page uses for its est-vs-actual rollup).
  deptHours: Record<string, number>
}

const EMPTY: ProjectDeptHoursResult = { totalHours: 0, deptHours: {} }

interface SubRow {
  id: string
  consumable_markup_pct: number | null
  /** 097 — "(TYP) ×N": N times the shop work. */
  quantity?: number | null
  // Install prefill (lib/install-prefill.ts). Install labor lives on the
  // subproject, NOT on estimate_lines, so the line rollup never sees it.
  install_guys?: number | null
  install_days?: number | null
  install_complexity_pct?: number | null
  install_rate_per_hour?: number | null
  install_included?: boolean | null
}

/** Install prefill hours for one sub — guys × days × 8, via computeInstallHours.
 *  ⛔ 097: install is a per-JOB figure, so it is NOT multiplied by the sub's
 *  `quantity` (unlike the line rollup). 0 when install_included is false or the
 *  prefill is unconfigured. Gating (`install_included ?? false`) mirrors the bid
 *  cost path in lib/project-totals.ts, so install hours count exactly when the
 *  install cost does. Line-carried install minutes stay inside the line rollup. */
export function subInstallHours(sub: SubRow): number {
  const prefill: InstallPrefill = {
    guys: sub.install_guys ?? null,
    days: sub.install_days != null ? Number(sub.install_days) : null,
    complexityPct:
      sub.install_complexity_pct != null ? Number(sub.install_complexity_pct) : null,
    ratePerHour: sub.install_rate_per_hour != null ? Number(sub.install_rate_per_hour) : null,
    included: sub.install_included ?? false,
  }
  return computeInstallHours(prefill)
}

interface DeptRow {
  id: string
  name: string
}

/** Map a department name to its canonical LaborDept key. Matches the
 *  heuristic used in app/(app)/projects/[id]/page.tsx for actuals.
 *  Returns null when the dept is custom and doesn't map to one of the
 *  five canonical labor depts. */
function deptNameToLaborKey(name: string): LaborDept | null {
  const n = (name || '').toLowerCase()
  if (n.includes('eng')) return 'eng'
  if (n.includes('cnc')) return 'cnc'
  if (n.includes('assembly') || n.includes('bench')) return 'assembly'
  if (n.includes('finish') || n.includes('paint') || n.includes('sand')) return 'finish'
  if (n.includes('install')) return 'install'
  return null
}

/**
 * Roll up a project's hours from estimate_lines via computeSubprojectRollup.
 * Independent of stage and of department_allocations. Best-effort — any
 * load failure logs and returns the empty shape so callers never wedge.
 */
export async function loadProjectDeptHours(
  orgId: string,
  projectId: string,
): Promise<ProjectDeptHoursResult> {
  if (!orgId || !projectId) return EMPTY

  try {
    const [
      { data: orgData },
      { data: subsData },
      { data: deptsData },
    ] = await Promise.all([
      supabase
        .from('orgs')
        .select('consumable_markup_pct, shop_rate')
        .eq('id', orgId)
        .single(),
      supabase
        .from('subprojects')
        // ⛔ `quantity` (097) WAS NEVER SELECTED HERE until 2026-10-29 — the
        // rollup below read `sub.quantity ?? 1`, so every ×N sub counted ONCE
        // on capacity / schedule / team / reports. Same bug project-totals had
        // (fixed 10-22).
        // Install prefill columns ride along — install labor lives on the sub,
        // not on estimate_lines (see subInstallHours).
        .select(
          'id, consumable_markup_pct, quantity, install_guys, install_days, install_complexity_pct, install_rate_per_hour, install_included',
        )
        .eq('project_id', projectId),
      supabase
        .from('departments')
        .select('id, name')
        .eq('org_id', orgId),
    ])

    const subs = (subsData || []) as SubRow[]
    if (subs.length === 0) return EMPTY

    const orgConsumables = Number(
      (orgData as { consumable_markup_pct: number | null } | null)
        ?.consumable_markup_pct ?? 10,
    )
    const shopRate = Number(
      (orgData as { shop_rate: number | null } | null)?.shop_rate ?? 0,
    )

    // LaborDept key → departments.id. Departments without a canonical
    // mapping (custom shop-floor steps) won't show up in deptHours; their
    // estimated hours fold only into totalHours.
    const keyToDeptId: Partial<Record<LaborDept, string>> = {}
    for (const d of (deptsData || []) as DeptRow[]) {
      const key = deptNameToLaborKey(d.name)
      if (key && !keyToDeptId[key]) keyToDeptId[key] = d.id
    }

    const rateBook = await loadRateBook(orgId)

    let totalHours = 0
    const deptHours: Record<string, number> = {}

    for (const sub of subs) {
      const lines = await loadEstimateLines(sub.id)
      const ctx: PricingContext = {
        shopRate,
        consumableMarkupPct: sub.consumable_markup_pct ?? orgConsumables,
        // Hours don't depend on margin; matches lib/project-totals.ts.
        profitMarginPct: 0,
      }
      // 097: N of a "(TYP)" subproject is N times the shop work, so the
      // schedule and capacity have to see it.
      const rollup = computeSubprojectRollup(
        lines,
        rateBook.itemsById,
        new Map(),
        ctx,
        Number(sub.quantity) || 1,
      )
      totalHours += rollup.totalHours
      for (const key of LABOR_DEPTS) {
        const hrs = rollup.hoursByDept[key]
        if (!hrs || hrs <= 0) continue
        const deptId = keyToDeptId[key]
        if (!deptId) continue
        deptHours[deptId] = (deptHours[deptId] || 0) + hrs
      }

      // Install prefill hours (per-job, UNSCALED by quantity). Always fold into
      // the total; add to the install dept bucket when the shop has one mapped.
      const installHrs = subInstallHours(sub)
      if (installHrs > 0) {
        totalHours += installHrs
        const installDeptId = keyToDeptId['install']
        if (installDeptId) {
          deptHours[installDeptId] = (deptHours[installDeptId] || 0) + installHrs
        }
      }
    }

    return { totalHours, deptHours }
  } catch (err) {
    console.error('loadProjectDeptHours', err)
    return EMPTY
  }
}

/**
 * Total AND per-labor-dept estimated hours for MANY projects at once. Same
 * math as loadProjectDeptHours (same rollup, same pricing context, same
 * quantity handling) but the org, the rate book, the subs and the lines are
 * each loaded ONCE. `byDept` is keyed by LaborDept ('eng', 'cnc', …) — the
 * engineering board reads `.eng`, the same figure /capacity books.
 * Best-effort: failures leave a project at 0h.
 */
export async function loadProjectsLaborHours(
  orgId: string,
  projectIds: string[],
): Promise<Record<string, { total: number; byDept: Record<LaborDept, number> }>> {
  const out: Record<string, { total: number; byDept: Record<LaborDept, number> }> = {}
  if (!orgId || projectIds.length === 0) return out
  try {
    const [{ data: orgData }, { data: subsData }, rateBook] = await Promise.all([
      supabase.from('orgs').select('consumable_markup_pct, shop_rate').eq('id', orgId).single(),
      supabase
        .from('subprojects')
        .select(
          'id, project_id, consumable_markup_pct, quantity, install_guys, install_days, install_complexity_pct, install_rate_per_hour, install_included',
        )
        .in('project_id', projectIds),
      loadRateBook(orgId),
    ])
    const subs = (subsData || []) as (SubRow & { project_id: string })[]
    const orgConsumables = Number((orgData as { consumable_markup_pct: number | null } | null)?.consumable_markup_pct ?? 10)
    const shopRate = Number((orgData as { shop_rate: number | null } | null)?.shop_rate ?? 0)
    const lines = await loadEstimateLinesForSubs(subs.map((s) => s.id))
    for (const sub of subs) {
      const rollup = computeSubprojectRollup(
        lines[sub.id] || [],
        rateBook.itemsById,
        new Map(),
        { shopRate, consumableMarkupPct: sub.consumable_markup_pct ?? orgConsumables, profitMarginPct: 0 },
        Number(sub.quantity) || 1,
      )
      const cur = (out[sub.project_id] ||= { total: 0, byDept: { eng: 0, cnc: 0, assembly: 0, finish: 0, install: 0 } })
      cur.total += rollup.totalHours
      for (const key of LABOR_DEPTS) cur.byDept[key] += rollup.hoursByDept[key] || 0

      // Install prefill hours (per-job, UNSCALED by quantity) — see subInstallHours.
      const installHrs = subInstallHours(sub)
      if (installHrs > 0) {
        cur.total += installHrs
        cur.byDept.install += installHrs
      }
    }
  } catch (err) {
    console.error('loadProjectsLaborHours', err)
  }
  return out
}

/** Total estimated hours for MANY projects at once — the /projects board's
 *  loader. A view over loadProjectsLaborHours (one rollup, one math). */
export async function loadProjectsTotalHours(orgId: string, projectIds: string[]): Promise<Record<string, number>> {
  const all = await loadProjectsLaborHours(orgId, projectIds)
  const out: Record<string, number> = {}
  for (const [id, v] of Object.entries(all)) out[id] = v.total
  return out
}
