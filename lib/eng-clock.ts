// ============================================================================
// lib/eng-clock.ts — the department clock on an engineer's page (pure)
// ============================================================================
// Andrew, 2026-12-17: Trent does engineering, CNC and assembly, and nobody else
// works that way. So the clock bar on /engineering shows ONLY for an engineer
// whose roster row also has a SHOP department (management-style depts don't
// count). No names in the code — /team's department ticks decide it.
//
// ⛔ CNC / assembly time says which PART of the job it was. Estimate-vs-actual
// (lib/actual-hours, lib/closed-jobs) skips entries with no subproject, so an
// untagged shop hour would vanish from it. Engineering stays whole-job, the
// same as Start on a list row.
// ============================================================================

export interface ClockDept {
  id: string
  name: string
  /** An engineering dept (the board's own) — doesn't ask for a part. */
  eng: boolean
}

interface DeptRow { id: string; name: string; active?: boolean | null; counts_in_capacity?: boolean | null }

/** The departments this person can clock into from their engineering page, in
 *  department order with engineering first — or [] when they're not someone
 *  who splits their time (then no clock bar at all). */
export function clockDeptsFor(memberDeptIds: string[], depts: DeptRow[], engDeptIds: string[]): ClockDept[] {
  const mine = new Set(memberDeptIds)
  const rows = depts
    .filter((d) => mine.has(d.id) && d.active !== false)
    .filter((d) => engDeptIds.includes(d.id) || (d.counts_in_capacity !== false && !/management|mgmt/i.test(d.name || '')))
    .map((d) => ({ id: d.id, name: d.name, eng: engDeptIds.includes(d.id) }))
  if (!rows.some((d) => d.eng) || !rows.some((d) => !d.eng)) return []
  return [...rows.filter((d) => d.eng), ...rows.filter((d) => !d.eng)]
}

export interface RunningClock { project_id: string | null; subproject_id: string | null; department_id: string | null }

/** What tapping a department does: start right away, or ask which part first. */
export type ClockTap = { kind: 'none' } | { kind: 'ask' } | { kind: 'start'; subprojectId: string | null }

export function tapDept(args: {
  dept: ClockDept
  projectId: string
  subs: Array<{ id: string }>
  running: RunningClock | null
}): ClockTap {
  const { dept, projectId, subs, running } = args
  const sameJob = !!running && running.project_id === projectId
  if (sameJob && running!.department_id === dept.id) return { kind: 'none' }
  if (dept.eng) return { kind: 'start', subprojectId: null }
  // CNC → Assembly on the same part: keep the part, one tap.
  if (sameJob && subs.some((s) => s.id === running!.subproject_id)) return { kind: 'start', subprojectId: running!.subproject_id }
  if (subs.length === 0) return { kind: 'start', subprojectId: null }
  if (subs.length === 1) return { kind: 'start', subprojectId: subs[0].id }
  return { kind: 'ask' }
}
