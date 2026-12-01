'use client'

// ============================================================================
// RunawayCard — one "clock left running" row, for either side (migration 140)
// ============================================================================
// The SAME row on three surfaces: Team Today and a person's Time tab
// (side = 'manager'), and the worker's own /me (side = 'worker').
//
//   still open  → the one-step clock-out fix (ClockOutFix) + this side's Got it
//   fixed       → what it was set to + this side's Got it
//   either way  → who hasn't seen it yet ("Waiting on Austin to see this")
//
// The row is only rendered while lib/team-reports runawayAlert says there is
// something to show — i.e. until BOTH sides have pressed Got it (and the clock
// is closed). The fix stamps the fixer's own side; it never clears the other.
// ============================================================================

import { useState } from 'react'
import ClockOutFix from '@/components/team/ClockOutFix'
import { errorText } from '@/lib/error-text'
import { ackRunaway, fixRunawayClock } from '@/lib/runaway-ack'
import { keyOf, runawayAlert, type AckSide, type RunawayRow } from '@/lib/team-reports'

function fmtDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}
function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}
function fmtSpan(minutes: number): string {
  const h = Math.floor(minutes / 60), m = Math.round(minutes % 60)
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`
}

/** "Waiting on …" for the side that's looking. Null when nobody else is owed. */
export function waitingLine(waitingOn: AckSide[], side: AckSide, workerFirstName: string): string | null {
  const other: AckSide = side === 'manager' ? 'worker' : 'manager'
  if (!waitingOn.includes(other)) return null
  return side === 'manager' ? `Waiting on ${workerFirstName} to see this` : 'Waiting on your manager to see this'
}

export default function RunawayCard({
  entry, side, jobName, workerName, editorId, onChanged, api = { fix: fixRunawayClock, ack: ackRunaway }, nowMs,
}: {
  entry: RunawayRow
  side: AckSide
  /** The project's name, or "Shop work". */
  jobName: string
  /** The worker's name — the manager's row says who it's waiting on. */
  workerName: string
  /** users.id of whoever is looking (stamped as edited_by on a fix). */
  editorId: string | null
  onChanged: () => void
  /** The writes. Swapped for in-memory ones on the dev fixture. */
  api?: { fix: typeof fixRunawayClock; ack: typeof ackRunaway }
  nowMs?: number
}) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const now = nowMs ?? Date.now()
  const alert = runawayAlert(entry, now)
  if (!alert || !entry.started_at) return null

  const first = (workerName || '').trim().split(/\s+/)[0] || 'them'
  const mine = side === 'worker'
  const started = new Date(entry.started_at)
  const days = Math.floor((now - started.getTime()) / 86400000)
  const running = days >= 1 ? `${days} ${days === 1 ? 'day' : 'days'}` : `${Math.floor((now - started.getTime()) / 3600000)}h`
  const waiting = waitingLine(alert.waitingOn, side, first)
  const iAcked = alert.acked[side]
  const otherSeen = alert.acked[mine ? 'manager' : 'worker']

  async function gotIt() {
    setErr(null); setBusy(true)
    try { await api.ack(entry.id, side); onChanged() } catch (e) { setErr(errorText(e, 'That didn’t save.')) } finally { setBusy(false) }
  }

  return (
    <div>
      <div className="text-[13px] text-[#52525B] mb-2">
        {alert.open ? (
          <>
            Clocked in {fmtDay(entry.started_at)} at {fmtTime(entry.started_at)} on {jobName} · still running {running}.{' '}
            {mine ? 'These hours don’t count until you set when you left.' : 'Not counted until you set when they left.'}
          </>
        ) : (
          <>
            {fmtDay(entry.started_at)} on {jobName}: the clock-out was set to {fmtTime(entry.ended_at!)}
            {keyOf(new Date(entry.ended_at!)) !== keyOf(started) ? ` (${fmtDay(entry.ended_at!)})` : ''} · {fmtSpan(Number(entry.duration_minutes) || 0)} counted.
            {!iAcked && (mine ? ' Your manager set it.' : ` ${first} set it.`)}
          </>
        )}
      </div>
      {alert.open && (
        <ClockOutFix
          entry={{ id: entry.id, started_at: entry.started_at, project_id: entry.project_id }}
          editorId={editorId}
          side={side}
          label={mine ? 'I clocked out at' : 'Clocked out at'}
          button={mine ? 'Set my clock-out' : 'Clock out'}
          save={api.fix}
          onDone={onChanged}
        />
      )}
      <div className="flex items-center gap-2.5 flex-wrap mt-2">
        {!iAcked && (
          <button disabled={busy} onClick={() => void gotIt()}
            className="h-9 px-3 rounded-lg border border-[#FCA5A5] bg-white text-[13px] font-semibold text-[#991B1B] disabled:opacity-50">
            Got it
          </button>
        )}
        {iAcked && alert.open && <span className="text-[12px] text-[#52525B]">You’ve seen this. It still needs a clock-out.</span>}
        {waiting && <span className="text-[12px] font-semibold px-2 py-0.5 rounded-md bg-[#FEF3C7] text-[#854D0E]">{waiting}</span>}
        {!waiting && otherSeen && <span className="text-[12px] text-[#52525B]">{mine ? 'Your manager has seen this.' : `${first} has seen this.`}</span>}
      </div>
      {err && <div className="text-[13px] text-[#B91C1C] mt-1.5">{err}</div>}
    </div>
  )
}
