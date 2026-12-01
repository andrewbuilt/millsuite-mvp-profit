'use client'

// ============================================================================
// ClockOutFix — set the clock-out on a clock left running (2026-11-30)
// ============================================================================
// A runaway clock (lib/team-reports isRunaway: still open from an earlier day,
// or running > 12h) counts 0 hours everywhere until someone fixes it here.
// Pick the time they actually left; lib/runaway-ack fixRunawayClock writes
// ended_at + duration_minutes, stamps edited_by/edited_at (117) and the
// FIXER's side of the dual acknowledgment (140) — never the other side's.
//
// One UI for both sides: a manager fixes someone's clock on /team, a worker
// fixes their own on /me (`side` + the wording props are the only difference).
// ============================================================================

import { useState } from 'react'
import { triggerPhaseAdvance, triggerProjectRollup } from '@/lib/phase-client'
import { errorText } from '@/lib/error-text'
import { defaultClockOut, type AckSide } from '@/lib/team-reports'
import { fixRunawayClock } from '@/lib/runaway-ack'

export interface RunawayEntry { id: string; started_at: string; project_id: string | null }

export default function ClockOutFix({
  entry, editorId, onDone, side = 'manager', label = 'Clocked out at', button = 'Clock out', save = fixRunawayClock,
}: {
  entry: RunawayEntry
  editorId: string | null
  onDone: () => void
  /** Whose fix this is — that side's acknowledgment is stamped with it. */
  side?: AckSide
  label?: string
  button?: string
  /** The write. Swapped for an in-memory one on the dev fixture. */
  save?: typeof fixRunawayClock
}) {
  const [time, setTime] = useState(() => defaultClockOut(entry.started_at))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const startLabel = new Date(entry.started_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

  async function run() {
    setErr(null)
    setBusy(true)
    try {
      const closed = await save(entry, time, side, editorId)
      if (!closed) { setErr('That clock was already closed. Refreshing.'); onDone(); return }
      if (entry.project_id) { void triggerProjectRollup(entry.project_id); void triggerPhaseAdvance(entry.project_id) }
      onDone()
    } catch (e) {
      if (e instanceof Error && e.message === 'BAD_TIME') setErr(`Pick a time after ${side === 'worker' ? 'you' : 'they'} clocked in (${startLabel}).`)
      else setErr(errorText(e, 'The clock-out didn’t save.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <label htmlFor={`co-${entry.id}`} className="text-[13px] text-[#52525B]">{label}</label>
      <input id={`co-${entry.id}`} type="time" value={time} onChange={(e) => setTime(e.target.value)}
        className="h-9 border border-[#D4D4D8] rounded-lg px-2 text-[14px] bg-white" />
      <button disabled={busy} onClick={() => void run()}
        className="h-9 px-3 rounded-lg bg-[#18181B] text-white text-[13px] font-semibold disabled:opacity-50">{button}</button>
      {err && <span className="text-[13px] text-[#B91C1C] w-full">{err}</span>}
    </div>
  )
}
