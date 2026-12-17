'use client'

// ============================================================================
// components/engineering/ClockBar.tsx — one clock, several departments
// ============================================================================
// Sits on top of an engineer's page when they also work a shop department
// (lib/eng-clock decides who — today that's Trent). Tap a department to switch
// on the same job; pick another job first to move to it. Every start goes
// through the board's startTimer → lib/worker-time clockIn, which closes the
// running entry and opens the next, so there's no gap and nothing to type in.
//
// ⛔ PICKING A JOB DOESN'T START ANYTHING. A mis-scrolled dropdown would write a
// real time entry; the department tap is the one thing that moves the clock.
// ============================================================================

import { useEffect, useState } from 'react'
import { MONO, UI_FONT } from '@/lib/schedule-style'
import { tapDept, type ClockDept } from '@/lib/eng-clock'
import { SHOP_WORK_LABEL } from '@/lib/shop-work'
import { fmtH } from '@/lib/eng-board-math'
import { entryDay, entryMinutes, type BoardEntry, type BoardProject } from '@/lib/eng-board'

const INK = '#18181B'
const MUTED = '#52525B'
const FAINT = '#71717A'
const LINE = '#E4E4E7'

export default function ClockBar({
  depts, running, entries, listIds, projects, subsByProject, today, clockMs, clockText, canRun, noLoginNote, busy, onStart, onStop, onRefresh,
}: {
  depts: ClockDept[]
  running: BoardEntry | null
  /** This person's entries, every department (today's are totalled). */
  entries: BoardEntry[]
  /** Their engineering list, in order — offered first. */
  listIds: string[]
  projects: BoardProject[]
  subsByProject: Record<string, Array<{ id: string; name: string }>>
  today: string
  clockMs: number
  clockText: string
  canRun: boolean
  noLoginNote: string | null
  busy: boolean
  onStart: (projectId: string, subprojectId: string | null, departmentId: string) => void
  onStop: (entry: BoardEntry) => void
  onRefresh: () => void
}) {
  const nameOf = (id: string | null) => projects.find((p) => p.id === id)?.name || null
  const lastToday = [...entries].filter((e) => e.project_id && entryDay(e) === today).sort((a, b) => (b.started_at || '').localeCompare(a.started_at || ''))[0]
  const firstJob = [running?.project_id, lastToday?.project_id, listIds[0]].find((id) => id && nameOf(id)) || ''
  const [jobId, setJobId] = useState<string>(firstJob)
  /** The department waiting on "which part?". */
  const [asking, setAsking] = useState<ClockDept | null>(null)

  // The clock moved (here, on a list row, or on the phone) → follow it.
  const runningId = running?.id ?? null
  useEffect(() => {
    setAsking(null)
    if (running?.project_id && nameOf(running.project_id)) setJobId(running.project_id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runningId])

  // Clocked from the phone at the router, then back at the desk: re-read.
  useEffect(() => {
    const look = () => { if (document.visibilityState === 'visible') onRefresh() }
    window.addEventListener('focus', look)
    document.addEventListener('visibilitychange', look)
    return () => { window.removeEventListener('focus', look); document.removeEventListener('visibilitychange', look) }
  }, [onRefresh])

  const subs = subsByProject[jobId] || []
  const onJob = !!running && running.project_id === jobId
  const runDept = depts.find((d) => d.id === running?.department_id) || null
  const runSubs = running?.project_id ? subsByProject[running.project_id] || [] : []
  const runPart = runSubs.find((s) => s.id === running?.subproject_id)?.name || null
  const runName = running ? (running.project_id ? nameOf(running.project_id) || 'Other work' : SHOP_WORK_LABEL) : null

  function tap(d: ClockDept) {
    if (!jobId) return
    const t = tapDept({ dept: d, projectId: jobId, subs, running })
    if (t.kind === 'ask') return setAsking(d)
    setAsking(null)
    if (t.kind === 'start') onStart(jobId, t.subprojectId, d.id)
  }
  function pickPart(subId: string | null) {
    const d = asking!
    setAsking(null)
    if (onJob && running!.department_id === d.id && (running!.subproject_id ?? null) === subId) return
    onStart(jobId, subId, d.id)
  }

  const mine = listIds.map((id) => projects.find((p) => p.id === id)).filter(Boolean) as BoardProject[]
  const others = projects.filter((p) => !listIds.includes(p.id)).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  const totals = depts.map((d) => ({
    d,
    h: entries.filter((e) => e.department_id === d.id && entryDay(e) === today).reduce((s, e) => s + entryMinutes(e, clockMs), 0) / 60,
  }))
  const off = !canRun || busy
  const btn = (on: boolean): React.CSSProperties => ({
    flex: '1 1 120px', minHeight: 48, padding: '0 14px', borderRadius: 10, fontSize: 15, fontWeight: 600, fontFamily: UI_FONT,
    border: `1px solid ${on ? '#16A34A' : LINE}`, background: on ? '#DCFCE7' : '#FFF', color: on ? '#166534' : canRun && jobId ? INK : '#A1A1AA',
    cursor: off || !jobId ? 'not-allowed' : 'pointer',
  })

  return (
    <section aria-label="Clock" style={{ background: '#FFF', border: `1px solid ${LINE}`, borderRadius: 12, padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0, flex: '1 1 240px' }}>
          <div style={{ fontSize: 13, color: FAINT }}>{running ? 'On the clock' : 'Not on the clock'}</div>
          <div data-testid="clock-now" style={{ fontSize: 16, fontWeight: 600, marginTop: 2 }}>
            {running ? [runName, runDept?.name, runPart].filter(Boolean).join(' · ') : 'Pick a job, then tap a department to start'}
          </div>
        </div>
        {running && (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, height: 44, padding: '0 14px', borderRadius: 8, background: '#DCFCE7', color: '#166534', fontSize: 17, fontWeight: 600 }}>
              <span className="eng-pulse" aria-hidden="true" style={{ width: 10, height: 10, borderRadius: '50%', background: '#16A34A' }} />
              <span style={{ fontFamily: MONO }}>{clockText}</span>
            </span>
            <button disabled={off} onClick={() => onStop(running)}
              style={{ height: 44, minWidth: 76, padding: '0 14px', border: 'none', background: INK, color: '#FFF', borderRadius: 8, fontWeight: 600, fontSize: 14, cursor: 'pointer', fontFamily: UI_FONT }}>
              Stop
            </button>
          </div>
        )}
      </div>

      <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: MUTED }}>
        Job
        <select aria-label="Job to clock" value={jobId} onChange={(e) => { setJobId(e.target.value); setAsking(null) }}
          style={{ flex: 1, minWidth: 0, height: 44, border: '1px solid #D4D4D8', borderRadius: 8, padding: '0 10px', fontSize: 14, background: '#FFF', color: INK, fontFamily: UI_FONT }}>
          {!jobId && <option value="">Pick a job</option>}
          {mine.length > 0 && <optgroup label="On the list">{mine.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>}
          {others.length > 0 && <optgroup label="Other active jobs">{others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>}
        </select>
      </label>

      <div role="group" aria-label="Department" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {depts.map((d) => {
          const on = onJob && running!.department_id === d.id
          return (
            <button key={d.id} aria-pressed={on} disabled={off || !jobId} onClick={() => tap(d)}
              style={{ ...btn(on), ...(asking?.id === d.id && !on ? { border: '1px solid #2563EB', background: '#EFF6FF', color: '#1D4ED8' } : {}) }}>
              {d.name}
            </button>
          )
        })}
      </div>
      {running && !onJob && jobId && !asking && (
        <div style={{ fontSize: 13, color: MUTED }}>Tap a department to stop {runName} and start {nameOf(jobId)}.</div>
      )}

      {asking ? (
        <div role="group" aria-label="Part of the job">
          <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 8 }}>{asking.name} on which part?</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {[...subs, { id: '', name: 'Whole job' }].map((s) => (
              <button key={s.id || 'whole'} disabled={off} onClick={() => pickPart(s.id || null)}
                style={{ minHeight: 44, padding: '0 14px', borderRadius: 8, border: `1px solid ${LINE}`, background: '#FFF', color: s.id ? INK : MUTED, fontSize: 14, fontWeight: 500, cursor: 'pointer', fontFamily: UI_FONT }}>
                {s.name}
              </button>
            ))}
            <button onClick={() => setAsking(null)} style={{ minHeight: 44, padding: '0 8px', border: 'none', background: 'none', color: FAINT, fontSize: 13, cursor: 'pointer', fontFamily: UI_FONT }}>Cancel</button>
          </div>
        </div>
      ) : onJob && runDept && !runDept.eng && subs.length > 1 ? (
        <div>
          <button disabled={off} onClick={() => setAsking(runDept)} style={{ border: 'none', background: 'none', padding: 0, color: '#1D4ED8', fontWeight: 500, fontSize: 13, cursor: 'pointer', fontFamily: UI_FONT }}>
            Switch to another part
          </button>
        </div>
      ) : null}

      <div data-testid="clock-today" style={{ fontSize: 13, color: MUTED }}>
        Today: {totals.map(({ d, h }) => `${d.name} ${fmtH(h)}h`).join(' · ')}
      </div>
      {noLoginNote && <div style={{ fontSize: 13, color: '#92400E' }}>{noLoginNote}</div>}
    </section>
  )
}
