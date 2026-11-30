// ============================================================================
// lib/team-data.ts — the Team pages' reads for a date range (2026-11-30)
// ============================================================================
// Time entries, days off (capacity_overrides) and project names for a range.
// Entries are paged 1,000 at a time: PostgREST caps a read at 1,000 rows and a
// silently truncated quarter would under-report everyone's hours.
// ============================================================================

import { supabase } from './supabase'
import { addDays, type DayOverride, type RangeEntry } from './team-reports'

const ENTRY_COLS = 'id, user_id, project_id, subproject_id, department_id, started_at, ended_at, duration_minutes, notes, created_at, needs_review'

/** Local midnight of a day key, as an ISO instant. */
function startOfDay(k: string): string {
  const [y, m, d] = k.split('-').map(Number)
  return new Date(y, m - 1, d, 0, 0, 0).toISOString()
}

export async function loadEntries(orgId: string, from: string, to: string, userIds?: string[]): Promise<RangeEntry[]> {
  const out: RangeEntry[] = []
  const run = async (cols: string, page: number) => {
    let q = supabase.from('time_entries').select(cols).eq('org_id', orgId)
      .gte('started_at', startOfDay(from)).lt('started_at', startOfDay(addDays(to, 1)))
      .order('started_at', { ascending: true }).range(page, page + 999)
    if (userIds) q = q.in('user_id', userIds.length ? userIds : ['00000000-0000-0000-0000-000000000000'])
    return (await q) as unknown as { data: RangeEntry[] | null; error: { code?: string; message?: string } | null }
  }
  for (let page = 0; ; page += 1000) {
    let res = await run(ENTRY_COLS, page)
    // Pre-127 there's no needs_review column.
    if (res.error && String(res.error.code) === '42703') res = await run(ENTRY_COLS.replace(', needs_review', ''), page)
    if (res.error) throw new Error(res.error.message || 'Couldn’t load time entries.')
    out.push(...(res.data || []))
    if (!res.data || res.data.length < 1000) break
  }
  return out
}

export async function loadOverrides(orgId: string, from: string, to: string): Promise<DayOverride[]> {
  const { data, error } = await supabase
    .from('capacity_overrides')
    .select('override_date, team_member_id, department_id, hours_reduction, is_full_day, reason')
    .eq('org_id', orgId)
    .gte('override_date', from)
    .lte('override_date', to)
  if (error) throw error
  return (data || []) as DayOverride[]
}

export async function loadProjectNames(ids: Array<string | null>): Promise<Record<string, string>> {
  const uniq = [...new Set(ids.filter(Boolean))] as string[]
  if (!uniq.length) return {}
  const out: Record<string, string> = {}
  for (let i = 0; i < uniq.length; i += 200) {
    const { data } = await supabase.from('projects').select('id, name').in('id', uniq.slice(i, i + 200))
    for (const p of (data || []) as Array<{ id: string; name: string }>) out[p.id] = p.name
  }
  return out
}

/** Company holidays (no member, no department) as a set of day keys. */
export function holidaySet(overrides: DayOverride[]): Set<string> {
  return new Set(overrides.filter((o) => !o.team_member_id && !o.department_id).map((o) => o.override_date))
}
