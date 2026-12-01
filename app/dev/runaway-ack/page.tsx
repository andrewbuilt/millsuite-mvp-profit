'use client'

// ============================================================================
// /dev/runaway-ack — fixture for the runaway clock's DUAL acknowledgment (140)
// ============================================================================
// The real RunawayCard twice over ONE in-memory time entry: the manager's side
// (Team Today) on the left, the worker's side (/me) on the right. The writes
// are swapped for in-memory ones that apply the REAL patches from
// lib/team-reports (runawayFixPatch / runawayAckPatch), so what's clicked here
// is the production rule: the card leaves both sides only when BOTH have
// pressed Got it, and setting the clock-out never clears the other side.
//
// (project_id is null here so the fix fires no project rollup; the job name is passed in.)
// Dev-only: production builds 404 it. It talks to no database.
// ============================================================================

import { useState } from 'react'
import { notFound } from 'next/navigation'
import RunawayCard from '@/components/team/RunawayCard'
import { runawayAckPatch, runawayAlert, runawayFixPatch, type AckSide, type RunawayRow } from '@/lib/team-reports'

// "Now" is Tue Dec 1 2026, 9:40 AM; Austin clocked in Mon Nov 30 at 7:02 AM and never clocked out.
const NOW = new Date(2026, 11, 1, 9, 40).getTime()
const fresh = (): RunawayRow => ({
  id: 'e1', user_id: 'u-austin', project_id: null, started_at: new Date(2026, 10, 30, 7, 2).toISOString(), ended_at: null, duration_minutes: 0,
  runaway_ack_manager_at: null, runaway_ack_worker_at: null,
})

export default function RunawayAckFixture() {
  if (process.env.NODE_ENV === 'production') notFound()
  const [entry, setEntry] = useState<RunawayRow>(fresh)
  const [log, setLog] = useState<string[]>([])
  const say = (m: string) => setLog((l) => [...l, m])

  const api = {
    fix: async (e: { id: string; started_at: string }, time: string, side: AckSide, editorId: string | null) => {
      const patch = runawayFixPatch(e.started_at, time, side, editorId, new Date(NOW).toISOString())
      if (!patch) throw new Error('BAD_TIME')
      if (entry.ended_at) return false
      setEntry((cur) => ({ ...cur, ...patch }))
      say(`${side} set the clock-out to ${time}`)
      return true
    },
    ack: async (_id: string, side: AckSide) => {
      setEntry((cur) => ({ ...cur, ...runawayAckPatch(side, new Date(NOW).toISOString()) }))
      say(`${side} pressed Got it`)
    },
  }
  const alert = runawayAlert(entry, NOW)

  const pane = (side: AckSide, title: string) => (
    <section className="flex-1 min-w-[300px] bg-white border border-[#E4E4E7] rounded-xl overflow-hidden" data-side={side}>
      <h2 className="px-4 py-3 text-[14px] font-semibold border-b border-[#F4F4F5]">{title}</h2>
      {alert ? (
        <div className="p-4 bg-[#FEF2F2]">
          <div className="text-[15px] font-semibold text-[#991B1B] mb-1">
            {side === 'manager' ? 'Austin Reyes · clock left running' : entry.ended_at ? 'Your clock-out was set' : 'You left a clock running'}
          </div>
          <RunawayCard entry={entry} side={side} jobName="Hunt - Pajot Millwork" workerName="Austin Reyes" editorId={side === 'manager' ? 'u-evan' : 'u-austin'} onChanged={() => {}} api={api} nowMs={NOW} />
        </div>
      ) : (
        <div className="p-4 text-[13px] text-[#71717A]" data-empty>No card — nothing left to see here.</div>
      )}
    </section>
  )

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 bg-[#FAFAF9] min-h-screen text-[#18181B]">
      <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
        <h1 className="text-[18px] font-bold">Runaway clock · both sides</h1>
        <button onClick={() => { setEntry(fresh()); setLog([]) }} className="h-9 px-3 rounded-lg border border-[#E4E4E7] bg-white text-[13px]">Start over</button>
      </div>
      <div className="flex gap-4 flex-wrap items-start">
        {pane('manager', 'Evan — Team Today')}
        {pane('worker', 'Austin — worker app (/me)')}
      </div>
      <pre className="mt-4 text-[12px] text-[#52525B] bg-white border border-[#E4E4E7] rounded-xl p-3 whitespace-pre-wrap" data-state>
{`ended_at: ${entry.ended_at ? new Date(entry.ended_at).toLocaleString('en-US') : 'null (still open)'} · minutes: ${entry.duration_minutes}
manager ack: ${entry.runaway_ack_manager_at ? 'yes' : 'no'} · worker ack: ${entry.runaway_ack_worker_at ? 'yes' : 'no'}
${log.join('\n')}`}
      </pre>
    </div>
  )
}
