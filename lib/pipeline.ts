// ============================================================================
// lib/pipeline.ts — the Pipeline page's data layer (/pipeline)
// ============================================================================
// Reads only what already exists, through the engineering board's loader:
//   · est hours per dept   ← loadEngBoard().laborByProject (the same rollup
//                            capacity and the board read)
//   · eng tracked / who / done / PTO ← loadEngBoard (eng_assignments 129/131)
//   · due date             ← projects.due_date (141)
//   · route, order, crew   ← projects.route / pipeline_rank, orgs.pipeline_crew (142)
//   · chart history        ← pipeline_snapshots (142), one row a day
// Writes only those 142/141 columns. The board, capacity and the schedule
// are untouched; the math is pure in lib/pipeline-math.
// ============================================================================

import { supabase } from './supabase'
import { loadEngBoard, isEngDeptName } from './eng-board'
import { stripBudget, dateKey, shiftWorkdays } from './eng-board-math'
import { loadShopRateSetup, memberDailyHours } from './shop-rate-setup'
import { asRoute, learnPace, type PipeEngineer, type PipeJob, type Route } from './pipeline-math'

export interface PipelineData {
  jobs: Record<string, PipeJob>
  /** Current order (ranked, then unranked by due date). */
  ranks: Record<string, number | null>
  engineers: PipeEngineer[]
  crew: number
  shopDailyHours: number
  snaps: Array<{ snap_date: string; ready_days: number; backlog_weeks: number }>
  /** null = ok; otherwise what's missing (pre-142 / pre-141). */
  setupError: string | null
  boardError: string | null
}

const isInstallName = (n: string) => /install/i.test(n || '')

async function pagedEntries(orgId: string, projectIds: string[], deptIds: string[]) {
  const out: Array<{ project_id: string; started_at: string | null; ended_at: string | null; duration_minutes: number | null }> = []
  if (!projectIds.length || !deptIds.length) return out
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('time_entries').select('project_id, started_at, ended_at, duration_minutes')
      .eq('org_id', orgId).in('project_id', projectIds).in('department_id', deptIds).order('id').range(from, from + 999)
    if (error) throw error
    out.push(...((data || []) as typeof out))
    if (!data || data.length < 1000) break
  }
  return out
}

export async function loadPipeline(orgId: string): Promise<PipelineData> {
  const today = dateKey(new Date())
  const horizon = shiftWorkdays(today, 260)
  const board = await loadEngBoard(orgId, today, horizon)
  const ids = board.projects.map((p) => p.id)

  // 142 columns, with a fallback to 141 (due date only) and to nothing.
  let setupError: string | null = null
  let extra: Array<{ id: string; due_date?: string | null; route?: number | null; pipeline_rank?: number | null }> = []
  if (ids.length) {
    const full = await supabase.from('projects').select('id, due_date, route, pipeline_rank').in('id', ids)
    if (!full.error) extra = (full.data || []) as typeof extra
    else {
      setupError = 'Routes and the priority order need migration 142 on the database.'
      const dueOnly = await supabase.from('projects').select('id, due_date').in('id', ids)
      if (!dueOnly.error) extra = (dueOnly.data || []) as typeof extra
      else setupError = 'Pipeline needs migrations 141 and 142 on the database.'
    }
  }
  const extraById = new Map(extra.map((e) => [e.id, e]))

  const [{ data: depts }, orgRes, snapsRes] = await Promise.all([
    supabase.from('departments').select('id, name, active').eq('org_id', orgId),
    supabase.from('orgs').select('pipeline_crew').eq('id', orgId).maybeSingle(),
    supabase.from('pipeline_snapshots').select('snap_date, ready_days, backlog_weeks').eq('org_id', orgId)
      .gte('snap_date', dateKey(new Date(Date.now() - 70 * 86400000))).order('snap_date'),
  ])
  const deptList = ((depts || []) as Array<{ id: string; name: string; active: boolean | null }>).filter((d) => d.active !== false)
  const shopDeptIds = deptList.filter((d) => !isEngDeptName(d.name) && !isInstallName(d.name)).map((d) => d.id)
  const shopSet = new Set(shopDeptIds)
  const engSet = new Set(board.engDeptIds)

  const shopRows = await pagedEntries(orgId, ids, shopDeptIds)
  const now = Date.now()
  const shopTracked: Record<string, number> = {}
  for (const r of shopRows) {
    const min = !r.ended_at && r.started_at ? Math.max(0, (now - new Date(r.started_at).getTime()) / 60000) : Number(r.duration_minutes) || 0
    shopTracked[r.project_id] = (shopTracked[r.project_id] || 0) + min / 60
  }

  // Assignments: the open one says who; a done one says engineering is done.
  const byProject = new Map<string, { open?: (typeof board.assignments)[number]; done?: (typeof board.assignments)[number] }>()
  for (const a of board.assignments) {
    const cur = byProject.get(a.project_id) || {}
    if (a.done_at) cur.done = a
    else if (!cur.open || a.priority < cur.open.priority) cur.open = a
    byProject.set(a.project_id, cur)
  }

  const jobs: Record<string, PipeJob> = {}
  const ranks: Record<string, number | null> = {}
  for (const p of board.projects) {
    const labor = board.laborByProject?.[p.id]?.byDept || {}
    const a = byProject.get(p.id) || {}
    const engBudget = stripBudget(p.estHours, (a.open || a.done)?.board_hours ?? null)
    const x = extraById.get(p.id)
    jobs[p.id] = {
      id: p.id,
      name: p.name,
      clientName: p.clientName,
      stage: p.stage,
      due: x?.due_date ?? null,
      route: asRoute(x?.route),
      engBudget,
      engTracked: p.trackedMinutes / 60,
      shopHours: (labor.cnc || 0) + (labor.assembly || 0) + (labor.finish || 0),
      shopTracked: shopTracked[p.id] || 0,
      installHours: labor.install || 0,
      engineerId: a.done ? null : a.open?.member_id ?? null,
      // Done on the board — or there was never any engineering to do.
      engDone: !!a.done || (!a.open && engBudget <= 0),
    }
    ranks[p.id] = x?.pipeline_rank != null ? Number(x.pipeline_rank) : null
  }

  // Engineers + their pace from jobs they finished.
  const trackedById = new Map(board.projects.map((p) => [p.id, p.trackedMinutes / 60]))
  const estById = new Map(board.projects.map((p) => [p.id, p.estHours]))
  const engineers: PipeEngineer[] = board.engineers.map((e) => {
    const samples = board.assignments.filter((a) => a.member_id === e.member.id && a.done_at && trackedById.has(a.project_id))
      .map((a) => ({ planned: stripBudget(estById.get(a.project_id) || 0, a.board_hours), tracked: trackedById.get(a.project_id) || 0 }))
    const { pace, jobs: n } = learnPace(samples)
    return { id: e.member.id, name: e.member.name, dailyHours: e.dailyHours, pace, paceJobs: n, outByDay: board.outByMember[e.member.id] || {} }
  })

  // Shop capacity: active billable people in a shop dept (not engineering, not install-only).
  const engMemberIds = new Set(board.engineers.map((e) => e.member.id))
  const setup = await loadShopRateSetup(orgId)
  const shopDailyHours = (setup.team || [])
    .filter((m) => m.active !== false && m.billable !== false && !engMemberIds.has(m.id))
    .filter((m) => (m.dept_assignments || []).some((d) => shopSet.has(d) && !engSet.has(d)))
    .reduce((s, m) => s + memberDailyHours(m), 0)

  const crewRaw = orgRes.error ? null : (orgRes.data as { pipeline_crew?: number | null } | null)?.pipeline_crew
  return {
    jobs,
    ranks,
    engineers,
    crew: Math.max(1, Number(crewRaw) || 2),
    shopDailyHours,
    snaps: snapsRes.error ? [] : ((snapsRes.data || []) as PipelineData['snaps']).map((s) => ({ ...s, ready_days: Number(s.ready_days), backlog_weeks: Number(s.backlog_weeks) })),
    setupError,
    boardError: board.planError,
  }
}

async function mustUpdate(table: 'projects' | 'orgs', id: string, patch: Record<string, unknown>, what: string) {
  const { data, error } = await supabase.from(table).update(patch).eq('id', id).select('id')
  if (error) {
    if (String((error as { code?: string }).code) === '42703') throw new Error(`Saving the ${what} needs migration ${what === 'due date' ? '141' : '142'} on the database.`)
    throw error
  }
  if (!data?.length) throw new Error(`The database didn’t save the ${what}.`)
}

export const setRoute = (projectId: string, route: Route) => mustUpdate('projects', projectId, { route }, 'route')
export const setDueDate = (projectId: string, due: string | null) => mustUpdate('projects', projectId, { due_date: due }, 'due date')
export const setCrew = (orgId: string, crew: number) => mustUpdate('orgs', orgId, { pipeline_crew: Math.max(1, Math.min(20, Math.round(crew))) }, 'crew size')

/** Save the whole order as ranks 10, 20, 30… (a drag on a short list). */
export async function saveOrder(order: string[]): Promise<void> {
  const results = await Promise.all(order.map((id, i) => supabase.from('projects').update({ pipeline_rank: (i + 1) * 10 }).eq('id', id).select('id')))
  const bad = results.find((r) => r.error || !r.data?.length)
  if (bad) {
    if (bad.error && String((bad.error as { code?: string }).code) === '42703') throw new Error('Saving the order needs migration 142 on the database.')
    throw bad.error || new Error('The database didn’t save the new order.')
  }
}

/** Today's chart point. Best effort: pre-142 it quietly does nothing. */
export async function saveSnapshot(orgId: string, readyDays: number, backlogWeeks: number): Promise<void> {
  await supabase.from('pipeline_snapshots').upsert(
    { org_id: orgId, snap_date: dateKey(new Date()), ready_days: readyDays, backlog_weeks: backlogWeeks, updated_at: new Date().toISOString() },
    { onConflict: 'org_id,snap_date' },
  )
}
