// ============================================================================
// lib/runaway-ack.ts — the runaway-clock card's reads + writes (migration 140)
// ============================================================================
// The rules live in lib/team-reports (runawayAlert / runawayFixPatch /
// runawayAckPatch — pure, pinned by scripts/verify-team-reports.mjs). This
// file is only the database side, shared by the three places the card shows:
// Team Today, a person's Time tab, and the worker's own /me.
//
// Every write reads back and treats zero rows as a failure (the standing
// rule): a "Got it" that didn't land must not look like it did.
// ============================================================================

import { supabase } from './supabase'
import {
  ACK_COLUMN, isRunaway, runawayAckPatch, runawayAlert, runawayFixPatch,
  type AckSide, type RunawayRow,
} from './team-reports'

const BASE_COLS = 'id, user_id, project_id, started_at, ended_at, duration_minutes'
const ACK_COLS = `${BASE_COLS}, ${ACK_COLUMN.manager}, ${ACK_COLUMN.worker}`
const missingColumn = (e: { code?: string | null } | null) => { const c = String(e?.code || ''); return c === '42703' || c === 'PGRST204' }

/** Every entry that should show a runaway card: clocks still open from an
 *  earlier day (or > 12h), plus fixed ones one side hasn't seen yet. Oldest
 *  first. `userIds` narrows it to those logins (a person's tab, /me).
 *
 *  Pre-140 the ack columns don't exist: it falls back to open clocks only,
 *  which is exactly what the card showed before. */
export async function loadRunawayRows(orgId: string, userIds?: string[]): Promise<RunawayRow[]> {
  if (userIds && userIds.length === 0) return []
  const scope = (cols: string) => {
    let q = supabase.from('time_entries').select(cols).eq('org_id', orgId)
    if (userIds) q = q.in('user_id', userIds)
    return q
  }
  let open = await scope(ACK_COLS).is('ended_at', null)
  const pre140 = !!open.error && missingColumn(open.error)
  if (pre140) open = await scope(BASE_COLS).is('ended_at', null)
  if (open.error) throw new Error(open.error.message || 'Couldn’t load the clocks left running.')
  const rows = ((open.data || []) as unknown as RunawayRow[]).filter((e) => e.started_at && isRunaway(e))

  if (!pre140) {
    // Fixed, and exactly one side has pressed Got it.
    const half = await scope(ACK_COLS)
      .not('ended_at', 'is', null)
      .or(`and(${ACK_COLUMN.manager}.not.is.null,${ACK_COLUMN.worker}.is.null),and(${ACK_COLUMN.manager}.is.null,${ACK_COLUMN.worker}.not.is.null)`)
    if (half.error) throw new Error(half.error.message || 'Couldn’t load the clocks left running.')
    rows.push(...((half.data || []) as unknown as RunawayRow[]).filter((e) => e.started_at && runawayAlert(e)))
  }
  return rows.sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)))
}

/** "Got it" for one side. */
export async function ackRunaway(entryId: string, side: AckSide): Promise<void> {
  const { data, error } = await supabase.from('time_entries').update(runawayAckPatch(side)).eq('id', entryId).select('id')
  if (error) throw new Error(missingColumn(error) ? '“Got it” needs migration 140.' : error.message || 'That didn’t save.')
  if (!data?.length) throw new Error('That didn’t save.')
}

/** Set the clock-out on a clock that is STILL OPEN, stamping the fixer's own
 *  side. Returns false when it was already closed (someone beat you to it).
 *  Throws with a plain message when the time is bad or the write fails. */
export async function fixRunawayClock(
  entry: { id: string; started_at: string },
  time: string,
  side: AckSide,
  editorId: string | null,
): Promise<boolean> {
  const patch = runawayFixPatch(entry.started_at, time, side, editorId)
  if (!patch) throw new Error('BAD_TIME')
  // Only close it if it's still open — don't stomp on a clock-out that landed meanwhile.
  const run = (body: Record<string, unknown>) => supabase.from('time_entries').update(body).eq('id', entry.id).is('ended_at', null).select('id')
  let { data, error } = await run(patch)
  // Pre-140: no ack columns — the clock-out still has to save.
  if (error && missingColumn(error)) {
    const { [ACK_COLUMN.manager]: _m, [ACK_COLUMN.worker]: _w, ...noAck } = patch
    ;({ data, error } = await run(noAck))
    // Pre-117: no edit stamps either.
    if (error && missingColumn(error)) {
      const { edited_by: _b, edited_at: _a, ...rest } = noAck
      ;({ data, error } = await run(rest))
    }
  }
  if (error) throw error
  return !!data?.length
}
