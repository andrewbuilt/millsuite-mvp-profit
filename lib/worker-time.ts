// ============================================================================
// lib/worker-time.ts — worker clock-in/out + scheduled jobs (chunk D)
// ============================================================================
// The running timer is a time_entries row with ended_at IS NULL (no separate
// active_timers table). Clock-out stamps ended_at + duration_minutes. One
// active row per worker; clocking in elsewhere closes the current one.
//
// A worker's "scheduled jobs" are the department_allocations for the depts
// they're assigned to (team_members.dept_assignments) in a given week —
// MillSuite schedules at the dept level, not per person.
// ============================================================================

import { supabase } from './supabase'
import { loadShopRateSetup, type TeamMember } from './shop-rate-setup'
import { clockInRow, needsMigration140, type TimeKind } from './shop-work'

export interface TimeEntry {
  id: string
  org_id: string
  user_id: string
  /** NULL on a shop-work entry (140) — see lib/shop-work. */
  project_id: string | null
  /** 140. Absent on a pre-140 database; every reader keys off project_id. */
  kind?: TimeKind
  subproject_id: string | null
  department_id: string | null
  started_at: string | null
  ended_at: string | null
  duration_minutes: number
  notes: string | null
  created_at: string
  edited_by?: string | null
  edited_at?: string | null
  /** 127 — a worker's own edit a manager hasn't acknowledged yet. */
  needs_review?: boolean
  edit_before?: EntrySnapshot | null
  /** 140 — runaway-clock "Got it" stamps, one per side. See lib/runaway-ack. */
  runaway_ack_manager_at?: string | null
  runaway_ack_worker_at?: string | null
}

/** The fields a self-edit can change — and what edit_before remembers. */
export interface EntrySnapshot {
  duration_minutes: number
  project_id: string | null
  subproject_id: string | null
  department_id: string | null
}

export interface ScheduledJob {
  allocationId: string
  subprojectId: string
  subprojectName: string
  projectId: string
  projectName: string
  departmentId: string
  scheduledDate: string
  estimatedHours: number
  completed: boolean
}

/** The team_members entry linked to this login (user_id bridge), or null. */
export async function loadMyMember(orgId: string, userId: string): Promise<TeamMember | null> {
  const setup = await loadShopRateSetup(orgId)
  return setup.team.find((m) => m.user_id === userId) || null
}

/** The currently-running entry for a worker (ended_at IS NULL), or null. */
export async function loadActiveEntry(userId: string): Promise<TimeEntry | null> {
  const { data } = await supabase
    .from('time_entries')
    .select('*')
    .eq('user_id', userId)
    .is('ended_at', null)
    .order('started_at', { ascending: false })
    .limit(1)
  return ((data || [])[0] as TimeEntry) || null
}

/** A worker's completed entries between two dates (inclusive), newest first. */
export async function loadEntriesInRange(
  userId: string,
  startISO: string,
  endISO: string,
): Promise<TimeEntry[]> {
  const { data } = await supabase
    .from('time_entries')
    .select('*')
    .eq('user_id', userId)
    .not('ended_at', 'is', null)
    .gte('started_at', `${startISO}T00:00:00`)
    .lte('started_at', `${endISO}T23:59:59`)
    .order('started_at', { ascending: false })
  return (data || []) as TimeEntry[]
}

/** A worker's most recent completed entries (for the History screen). */
export async function loadRecentEntries(userId: string, limit = 30): Promise<TimeEntry[]> {
  const { data } = await supabase
    .from('time_entries')
    .select('*')
    .eq('user_id', userId)
    .not('ended_at', 'is', null)
    .order('started_at', { ascending: false })
    .limit(limit)
  return (data || []) as TimeEntry[]
}

/** Dept-level scheduled jobs for the given depts in [weekStart, weekEnd]. */
export async function loadScheduledJobs(
  deptIds: string[],
  weekStartISO: string,
  weekEndISO: string,
): Promise<ScheduledJob[]> {
  if (deptIds.length === 0) return []
  const { data: allocs } = await supabase
    .from('department_allocations')
    .select('id, subproject_id, department_id, estimated_hours, scheduled_date, completed')
    .in('department_id', deptIds)
    .not('scheduled_date', 'is', null)
    .gte('scheduled_date', weekStartISO)
    .lte('scheduled_date', weekEndISO)
  const rows = (allocs || []) as Array<{
    id: string
    subproject_id: string
    department_id: string
    estimated_hours: number | null
    scheduled_date: string
    completed: boolean | null
  }>
  if (rows.length === 0) return []

  const subIds = Array.from(new Set(rows.map((r) => r.subproject_id).filter(Boolean)))
  const { data: subs } = await supabase
    .from('subprojects')
    .select('id, name, project_id')
    .in('id', subIds)
  const subById = new Map(
    ((subs || []) as Array<{ id: string; name: string; project_id: string }>).map((s) => [s.id, s]),
  )
  const projIds = Array.from(
    new Set(Array.from(subById.values()).map((s) => s.project_id).filter(Boolean)),
  )
  const { data: projs } = await supabase.from('projects').select('id, name').in('id', projIds)
  const projById = new Map(
    ((projs || []) as Array<{ id: string; name: string }>).map((p) => [p.id, p.name]),
  )

  return rows.map((r) => {
    const sub = subById.get(r.subproject_id)
    return {
      allocationId: r.id,
      subprojectId: r.subproject_id,
      subprojectName: sub?.name || 'Subproject',
      projectId: sub?.project_id || '',
      projectName: sub ? projById.get(sub.project_id) || 'Project' : 'Project',
      departmentId: r.department_id,
      scheduledDate: r.scheduled_date,
      estimatedHours: Number(r.estimated_hours) || 0,
      completed: !!r.completed,
    }
  })
}

/** Clock in on a job — or on Shop work (projectId null, migration 140).
 *  Closes any currently-running entry first (switch), then inserts a new
 *  running row (ended_at NULL). Returns the new entry.
 *
 *  ⛔ ONE PATH FOR BOTH. Shop work is this same function with no project, so
 *  "switching closes the other timer" can't drift between the two. */
export async function clockIn(args: {
  orgId: string
  userId: string
  projectId: string | null
  subprojectId?: string | null
  departmentId?: string | null
  notes?: string | null
}): Promise<TimeEntry> {
  const row = clockInRow({ ...args, startedAt: new Date().toISOString() })
  const active = await loadActiveEntry(args.userId)
  if (active) await clockOut(active)

  const { data, error } = await supabase.from('time_entries').insert(row).select('*').single()
  if (error) {
    if (!args.projectId && needsMigration140(error)) throw new Error('Shop work needs migration 140.')
    throw error
  }
  return data as TimeEntry
}

/** Is this entry still running? A board left open can show a clock that was
 *  already stopped on the phone; stopping it again would stretch it to now.
 *  A failed read says yes, so Stop still tries (and reports its own error). */
export async function isStillRunning(entryId: string): Promise<boolean> {
  const { data, error } = await supabase.from('time_entries').select('ended_at').eq('id', entryId).maybeSingle()
  return error ? true : !!data && !data.ended_at
}

/** Stamp ended_at + duration_minutes on a running entry. */
export async function clockOut(entry: TimeEntry, notes?: string | null): Promise<void> {
  const started = entry.started_at ? new Date(entry.started_at).getTime() : Date.now()
  const minutes = Math.max(0, Math.round((Date.now() - started) / 60000))
  const patch: Record<string, unknown> = {
    ended_at: new Date().toISOString(),
    duration_minutes: minutes,
  }
  if (notes !== undefined) patch.notes = notes
  const { error } = await supabase.from('time_entries').update(patch).eq('id', entry.id)
  if (error) throw error
}

// ── Crew self-edits (Nov batch 2 #7, migration 127) ──
//
// ⛔ NOTHING SILENT. /me's History used to let a worker change hours or
// delete an entry with no trace. Now every self-edit stamps edited_by +
// needs_review and remembers the pre-edit values (edit_before — only the
// FIRST unreviewed edit's, so three edits in a row still show the manager
// the original). "Remove" zeroes the hours and flags it; the row is only
// really deleted when a manager acknowledges it on /time.

export function snapshotOf(e: TimeEntry): EntrySnapshot {
  return {
    duration_minutes: e.duration_minutes,
    project_id: e.project_id,
    subproject_id: e.subproject_id ?? null,
    department_id: e.department_id ?? null,
  }
}

/** The patch a worker's self-edit writes. Pure. */
export function selfEditPatch(
  entry: TimeEntry,
  change: Partial<EntrySnapshot>,
  userId: string,
  nowISO = new Date().toISOString(),
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    ...change,
    edited_by: userId,
    edited_at: nowISO,
    needs_review: true,
    edit_before: entry.needs_review && entry.edit_before ? entry.edit_before : snapshotOf(entry),
  }
  if (change.duration_minutes != null) {
    const mins = Math.max(0, Math.round(change.duration_minutes))
    patch.duration_minutes = mins
    // Keep the span consistent with the hours (same as the /time edit).
    if (entry.started_at) patch.ended_at = new Date(new Date(entry.started_at).getTime() + mins * 60000).toISOString()
  }
  return patch
}

export async function selfEditEntry(entry: TimeEntry, change: Partial<EntrySnapshot>, userId: string): Promise<void> {
  const { data, error } = await supabase
    .from('time_entries')
    .update(selfEditPatch(entry, change, userId))
    .eq('id', entry.id)
    .select('id')
  if (error) {
    if (String((error as { code?: string }).code) === '42703') throw new Error('Editing your time needs migration 127.')
    throw error
  }
  if (!data || data.length === 0) throw new Error('That edit didn’t save.')
}

/** A worker "removing" an entry: hours to 0, flagged. A manager deletes it. */
export function selfRemoveEntry(entry: TimeEntry, userId: string): Promise<void> {
  return selfEditEntry(entry, { duration_minutes: 0 }, userId)
}

/** Every unacknowledged crew edit in the org, newest edit first. */
export async function loadCrewEdits(orgId: string): Promise<TimeEntry[]> {
  const { data, error } = await supabase
    .from('time_entries')
    .select('*')
    .eq('org_id', orgId)
    .eq('needs_review', true)
    .order('edited_at', { ascending: false })
  if (error) return [] // pre-127: nothing to review
  return (data || []) as TimeEntry[]
}

/** Manager acknowledges a crew edit: clears the flag. A crew REMOVAL (0h)
 *  is deleted for real at this point. */
export async function acknowledgeCrewEdit(entry: TimeEntry): Promise<void> {
  if ((entry.duration_minutes || 0) === 0) {
    const { error } = await supabase.from('time_entries').delete().eq('id', entry.id)
    if (error) throw error
    return
  }
  const { data, error } = await supabase
    .from('time_entries')
    .update({ needs_review: false, edit_before: null })
    .eq('id', entry.id)
    .select('id')
  if (error) throw error
  if (!data || data.length === 0) throw new Error('That didn’t save.')
}

// ── Week helpers ──
//
// ⛔ THESE MOVED TO lib/time-filters AND ARE RE-EXPORTED HERE. They're pure,
// but this module builds a Supabase client at import time, so nothing could
// test them from a script while they lived here. Every existing call site
// (/me, components/me/tabs) keeps working through the re-export.
export { mondayOf, isoDate } from './time-filters'
