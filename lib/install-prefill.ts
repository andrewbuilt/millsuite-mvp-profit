// ============================================================================
// lib/install-prefill.ts — subproject-level install prefill compute + IO.
// ============================================================================
// Per BUILD-ORDER Phase 12 item 9 + specs/add-line-composer/README.md.
//
// Install labor sits at the subproject level, NOT on estimate_lines. Three
// inputs:
//
//   - install_guys            integer  — installers on the job
//   - install_days            numeric  — estimated days on site
//   - install_complexity_pct  numeric  — flat % markup for elevator, 2nd-
//                                         floor stairs, long carry, etc.
//
// Formula:
//   guys × days × 8 (hrs/day) × orgs.shop_rate × (1 + pct/100)
//
// The 8 hrs/day assumption is implicit in the spec (shop rate is hourly).
// A full day on site = 8 billable hours; the markup % is where elevator /
// stairs / tight-stairwell bumps land so the hours stay truthful.
//
// NULL on any of the three inputs = "not configured" → install cost = 0,
// the prefill block still shows for the user to fill in.
// ============================================================================

import { supabase } from './supabase'
import { recomputeProjectBidTotalForSubproject } from './project-totals'

export interface InstallPrefill {
  guys: number | null
  days: number | null
  complexityPct: number | null
  /** Per-sub rate override (065). NULL/absent = use the org shop rate passed
   *  in. Optional so hours-only callers needn't supply it. */
  ratePerHour?: number | null
  /** "Includes install" opt-in (066). When explicitly false, this sub's
   *  install contributes 0 cost + 0 hours. Absent/undefined counts (compat for
   *  callers that don't read the flag). */
  included?: boolean
}

export function emptyInstallPrefill(): InstallPrefill {
  return { guys: null, days: null, complexityPct: null, ratePerHour: null, included: false }
}

const HOURS_PER_DAY = 8

/** The rate actually used: the per-sub override when set, else the org rate. */
export function effectiveInstallRate(
  prefill: InstallPrefill,
  orgInstallRate: number,
): number {
  const own = Number(prefill.ratePerHour)
  return own > 0 ? own : Number(orgInstallRate) || 0
}

/**
 * Install cost rolled up from the subproject columns + the effective install
 * rate (per-sub override, else the org rate passed in). Returns 0 whenever any
 * input is NULL / <=0 — partial state = no contribution to subproject total.
 */
export function computeInstallCost(
  prefill: InstallPrefill,
  installRatePerHour: number
): number {
  if (prefill.included === false) return 0
  const g = Number(prefill.guys) || 0
  const d = Number(prefill.days) || 0
  const pct = Number(prefill.complexityPct) || 0
  const rate = effectiveInstallRate(prefill, installRatePerHour)
  if (g <= 0 || d <= 0 || rate <= 0) return 0
  const base = g * d * HOURS_PER_DAY * rate
  return base * (1 + pct / 100)
}

export function computeInstallHours(prefill: InstallPrefill): number {
  if (prefill.included === false) return 0
  const g = Number(prefill.guys) || 0
  const d = Number(prefill.days) || 0
  if (g <= 0 || d <= 0) return 0
  return g * d * HOURS_PER_DAY
}

/**
 * Hours a subproject CARD shows: the line rollup plus this sub's install
 * prefill hours. The line rollup alone reads "0.0h est" on an Installation sub
 * (0 lines) even though capacity books guys × days × 8 for it — this makes the
 * card foot with that. Prefill hours join the install chip and the est total;
 * line-carried install hours are already in both and stay.
 */
export function subCardHours<D extends { install: number }>(
  rollup: { totalHours: number; hoursByDept: D },
  installPrefillHours: number,
): { est: number; byDept: D } {
  const extra = Number(installPrefillHours) > 0 ? Number(installPrefillHours) : 0
  return {
    est: rollup.totalHours + extra,
    byDept: { ...rollup.hoursByDept, install: rollup.hoursByDept.install + extra },
  }
}

// ── Storage ──

export async function loadInstallPrefill(subprojectId: string): Promise<InstallPrefill> {
  const { data } = await supabase
    .from('subprojects')
    .select('install_guys, install_days, install_complexity_pct, install_rate_per_hour, install_included')
    .eq('id', subprojectId)
    .single()
  const row = (data || {}) as {
    install_guys: number | null
    install_days: number | null
    install_complexity_pct: number | null
    install_rate_per_hour: number | null
    install_included: boolean | null
  }
  return {
    guys: row.install_guys ?? null,
    days: row.install_days != null ? Number(row.install_days) : null,
    complexityPct:
      row.install_complexity_pct != null ? Number(row.install_complexity_pct) : null,
    ratePerHour: row.install_rate_per_hour != null ? Number(row.install_rate_per_hour) : null,
    included: row.install_included ?? false,
  }
}

export async function saveInstallPrefill(
  subprojectId: string,
  prefill: InstallPrefill
): Promise<void> {
  const { error } = await supabase
    .from('subprojects')
    .update({
      install_guys: prefill.guys,
      install_days: prefill.days,
      install_complexity_pct: prefill.complexityPct,
      install_rate_per_hour: prefill.ratePerHour,
      install_included: prefill.included ?? false,
    })
    .eq('id', subprojectId)
  if (error) {
    console.error('saveInstallPrefill', error)
    throw error
  }
  // Pricing-input write-back (see lib/project-totals.ts contract).
  void recomputeProjectBidTotalForSubproject(subprojectId)
}
