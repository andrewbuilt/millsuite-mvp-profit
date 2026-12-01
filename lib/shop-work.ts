// ============================================================================
// lib/shop-work.ts — "Shop work": time on the clock that belongs to no project
// (migration 140). Pure — no Supabase — so scripts can import it.
// ============================================================================
// A shop-work entry is a normal time_entries row with kind = 'shop' and
// project_id NULL. The database's own rule (140) is "a row with no project
// must be kind = 'shop'", so READERS ask one question: does it have a
// project? That keeps every reader working before and after the migration
// and means nothing has to select the `kind` column to label a row.
//
// ⛔ WHERE SHOP HOURS COUNT, AND WHERE THEY DON'T.
//   · A person's day / week / history, Team Today, Team Reports → COUNT.
//     Those read by user_id and must never join away a NULL project.
//   · Anything about ONE project (P&L, tracked vs estimated, the project
//     board, the engineering board's tracked band, closed jobs) → NEVER.
//     Those read by project_id / subproject_id, which a shop row doesn't have.
// scripts/verify-shop-work.mjs pins both halves.
// ============================================================================

export const SHOP_WORK_LABEL = 'Shop work'

export type TimeKind = 'project' | 'shop'

/** True for a shop-work entry — one with no project. */
export function isShopEntry(e: { project_id?: string | null }): boolean {
  return !e.project_id
}

/** The name to show for an entry's job: the project's name, or "Shop work". */
export function jobLabel(
  projectId: string | null | undefined,
  nameOf: (id: string) => string | null | undefined,
  fallback = 'Job',
): string {
  if (!projectId) return SHOP_WORK_LABEL
  return nameOf(projectId) || fallback
}

/** The columns a clock-in writes. Shop work carries no project, sub or dept;
 *  a project clock-in does NOT send `kind` (the column default is 'project'),
 *  so project clock-ins keep working on a database that predates 140. */
export function clockInRow(args: {
  orgId: string
  userId: string
  projectId: string | null
  subprojectId?: string | null
  departmentId?: string | null
  notes?: string | null
  startedAt: string
}): Record<string, unknown> {
  const base = {
    org_id: args.orgId,
    user_id: args.userId,
    started_at: args.startedAt,
    ended_at: null,
    duration_minutes: 0,
    notes: args.notes ?? null,
  }
  if (!args.projectId) {
    return { ...base, kind: 'shop' satisfies TimeKind, project_id: null, subproject_id: null, department_id: null }
  }
  return {
    ...base,
    project_id: args.projectId,
    subproject_id: args.subprojectId ?? null,
    department_id: args.departmentId ?? null,
  }
}

/** Does this database error mean migration 140 hasn't been run?
 *  23502 = project_id is still NOT NULL; 42703 / PGRST204 = no `kind` column. */
export function needsMigration140(error: { code?: string | null } | null | undefined): boolean {
  const c = String(error?.code || '')
  return c === '23502' || c === '42703' || c === 'PGRST204'
}
