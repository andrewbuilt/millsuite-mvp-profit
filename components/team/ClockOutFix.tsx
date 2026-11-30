'use client'

// ============================================================================
// ClockOutFix — set the clock-out on a clock left running (2026-11-30)
// ============================================================================
// A runaway clock (lib/team-reports isRunaway: still open from an earlier day,
// or running > 12h) counts 0 hours everywhere until someone fixes it here.
// Pick the time they actually left; we write ended_at + duration_minutes and
// stamp edited_by/edited_at (117; skipped if the columns aren't there).
// ============================================================================

import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { triggerPhaseAdvance, triggerProjectRollup } from '@/lib/phase-client'
import { errorText } from '@/lib/error-text'
import { clockOutAt, defaultClockOut } from '@/lib/team-reports'

export interface RunawayEntry { id: string; started_at: string; project_id: string | null }

export default function ClockOutFix({ entry, editorId, onDone }: { entry: RunawayEntry; editorId: string | null; onDone: () => void }) {
  const [time, setTime] = useState(() => defaultClockOut(entry.started_at))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const startLabel = new Date(entry.started_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

  async function save() {
    setErr(null)
    const end = clockOutAt(entry.started_at, time)
    if (!end) { setErr(`Pick a time after they clocked in (${startLabel}).`); return }
    setBusy(true)
    const minutes = Math.round((end.getTime() - new Date(entry.started_at).getTime()) / 60000)
    const patch: Record<string, unknown> = { ended_at: end.toISOString(), duration_minutes: minutes, edited_by: editorId, edited_at: new Date().toISOString() }
    // Only close it if it's still open — don't stomp on a clock-out that landed meanwhile.
    let { data, error } = await supabase.from('time_entries').update(patch).eq('id', entry.id).is('ended_at', null).select('id')
    if (error && String((error as { code?: string }).code) === '42703') {
      const { edited_by: _b, edited_at: _a, ...rest } = patch
      ;({ data, error } = await supabase.from('time_entries').update(rest).eq('id', entry.id).is('ended_at', null).select('id'))
    }
    setBusy(false)
    if (error) { setErr(errorText(error, 'The clock-out didn’t save.')); return }
    if (!data?.length) { setErr('That clock was already closed. Refreshing.'); onDone(); return }
    if (entry.project_id) { void triggerProjectRollup(entry.project_id); void triggerPhaseAdvance(entry.project_id) }
    onDone()
  }

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <label htmlFor={`co-${entry.id}`} className="text-[13px] text-[#52525B]">Clocked out at</label>
      <input id={`co-${entry.id}`} type="time" value={time} onChange={(e) => setTime(e.target.value)}
        className="h-9 border border-[#D4D4D8] rounded-lg px-2 text-[14px] bg-white" />
      <button disabled={busy} onClick={() => void save()}
        className="h-9 px-3 rounded-lg bg-[#18181B] text-white text-[13px] font-semibold disabled:opacity-50">Clock out</button>
      {err && <span className="text-[13px] text-[#B91C1C] w-full">{err}</span>}
    </div>
  )
}
