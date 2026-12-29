'use client'

// ============================================================================
// components/me/tabs.tsx — the four /me tab bodies + the bottom tab bar.
// ============================================================================
// Extracted from app/(app)/me/page.tsx, unchanged in behaviour. The reason is
// narrow and worth knowing: NEXT.JS FORBIDS EXTRA NAMED EXPORTS FROM A PAGE
// FILE (it's a type error — "Property 'TodayTab' is incompatible with index
// signature"), so while these lived in page.tsx there was no way to render one
// against fixtures. /me is the phone app: it has to be checked at 375px and
// 320px, and the wave-2 lesson is that compile-checking a layout proves
// nothing. Now a dev harness can mount each tab directly.
// ============================================================================

import { useState, useMemo, useEffect } from 'react'
import ChangePassword from '@/components/change-password'
import { Clock, CalendarDays, Palmtree, ListChecks, Trash2 } from 'lucide-react'
import { ClockInFlow } from '@/components/me/clockin-flow'
import { supabase } from '@/lib/supabase'
import { triggerPhaseAdvance, triggerProjectRollup } from '@/lib/phase-client'
import {
  selfEditEntry,
  selfRemoveEntry,
  isoDate,
  type TimeEntry,
  type ScheduledJob,
} from '@/lib/worker-time'
import {
  createPtoRequest,
  deletePtoRequest,
  type PtoRequest,
  type PtoReason,
} from '@/lib/pto'
import { fmtActualHours } from '@/lib/actual-hours'
import { isShopEntry, jobLabel } from '@/lib/shop-work'

export type Tab = 'today' | 'week' | 'pto' | 'history'

// ── Today ──
// The clock-in redesign (2026-09-17): the tab body is the three-screen flow in
// components/me/clockin-flow.tsx — project select → subproject cards → timer
// modal. The scheduled-jobs list and the old "Other work" select are gone per
// Andrew's sketches (every project is one tap away now, and "Other work"
// lives at the bottom of the subproject screen). Today's logged entries stay
// below the flow.
export function TodayTab({
  active,
  now,
  orgId,
  myDeptIds,
  projects,
  todayEntries,
  onClockIn,
  onClockOut,
}: {
  active: TimeEntry | null
  now: number
  orgId: string
  myDeptIds: string[]
  projects: Array<{ id: string; name: string }>
  todayEntries: TimeEntry[]
  onClockIn: (projectId: string, subprojectId: string | null, departmentId: string | null) => Promise<void>
  onClockOut: () => Promise<void>
}) {
  // A shop-work entry (no project, 140) reads "Shop work", never "Job".
  const projName = (id: string | null) => jobLabel(id, (pid) => projects.find((p) => p.id === pid)?.name)
  const todayTotal = todayEntries.reduce((s, e) => s + (e.duration_minutes || 0), 0)

  return (
    <div className="space-y-5">
      <ClockInFlow
        orgId={orgId}
        projects={projects}
        active={active}
        now={now}
        myDeptIds={myDeptIds}
        onClockIn={onClockIn}
        onClockOut={onClockOut}
      />

      {todayEntries.length > 0 && (
        <div>
          <div className="flex items-center justify-between text-xs font-semibold text-[#6B7280] uppercase tracking-wide mb-2">
            <span>Today</span>
            <span className="font-mono">{fmtActualHours(todayTotal)}</span>
          </div>
          <div className="space-y-1">
            {todayEntries.map((e) => (
              <div key={e.id} className="flex items-center justify-between text-sm px-1 py-1">
                <span className="text-[#111] truncate">{projName(e.project_id)}</span>
                <span className="font-mono tabular-nums text-[#6B7280] flex-shrink-0 whitespace-nowrap ml-2">
                  {fmtActualHours(e.duration_minutes || 0)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// ── My week ──
export function WeekTab({
  weekDays,
  jobs,
  entries,
  ptoRequests,
  meId,
}: {
  weekDays: Date[]
  jobs: ScheduledJob[]
  entries: TimeEntry[]
  ptoRequests: PtoRequest[]
  meId: string
}) {
  const label = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
  const loggedByDay = useMemo(() => {
    const m: Record<string, number> = {}
    for (const e of entries) {
      if (!e.started_at) continue
      // ⛔ LOCAL DAY, NOT `.slice(0, 10)`. `started_at` is a timestamptz, so
      // slicing the ISO string takes the UTC date — an entry clocked at 8pm
      // Eastern buckets into TOMORROW, and Friday evening's hours land on a
      // Saturday the week view doesn't even render, so they vanish. Same trap
      // as payments and received_date.
      const key = isoDate(new Date(e.started_at))
      m[key] = (m[key] || 0) + (e.duration_minutes || 0)
    }
    return m
  }, [entries])
  // 145: a WFH day is a normal workday — it gets a tag, the jobs still show.
  const myPto = ptoRequests.filter((r) => r.team_member_id === meId && r.status !== 'denied' && r.kind !== 'wfh')
  const myWfh = ptoRequests.filter((r) => r.team_member_id === meId && r.status === 'approved' && r.kind === 'wfh')

  function isPto(iso: string) {
    return myPto.find((r) => iso >= r.start_date && iso <= r.end_date)
  }

  return (
    <div className="space-y-2">
      {weekDays.map((d) => {
        const iso = isoDate(d)
        const dayJobs = jobs.filter((j) => j.scheduledDate === iso)
        const logged = loggedByDay[iso] || 0
        const pto = isPto(iso)
        return (
          <div key={iso} className="rounded-xl border border-[#E5E7EB] bg-white p-3">
            <div className="flex items-center justify-between mb-1">
              <span className="text-sm font-medium text-[#111]">{label(d)}</span>
              <span className="text-[11px] font-mono text-[#6B7280]">
                {logged > 0 ? fmtActualHours(logged) : '—'}
              </span>
            </div>
            {!pto && myWfh.some((r) => iso >= r.start_date && iso <= r.end_date) && (
              <div className="text-[11px] text-[#1E40AF] bg-[#DBEAFE] rounded px-2 py-1 inline-block mb-1">Working from home</div>
            )}
            {pto ? (
              <div className="text-[11px] text-[#B45309] bg-[#FEF3C7] rounded px-2 py-1 inline-block">
                {pto.status === 'approved' ? 'PTO' : 'PTO (pending)'} · {pto.reason}
              </div>
            ) : dayJobs.length === 0 ? (
              <div className="text-[11px] text-[#9CA3AF]">No jobs scheduled</div>
            ) : (
              <div className="space-y-0.5">
                {dayJobs.map((j) => (
                  <div key={j.allocationId} className="text-[12px] text-[#374151] truncate">
                    {j.projectName} · <span className="text-[#9CA3AF]">{j.subprojectName}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

// ── PTO ──
export function PtoTab({
  orgId,
  meId,
  balance,
  requests,
  onChanged,
}: {
  orgId: string
  meId: string
  balance: { allowed: number; used: number; pending: number; remaining: number } | null
  requests: PtoRequest[]
  onChanged: () => Promise<void>
}) {
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [reason, setReason] = useState<PtoReason>('PTO')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function submit() {
    if (!start) {
      setErr('Pick a date')
      return
    }
    setBusy(true)
    setErr(null)
    try {
      await createPtoRequest({
        orgId,
        teamMemberId: meId,
        startDate: start,
        endDate: end || start,
        reason,
        notes: notes.trim() || null,
      })
      setStart('')
      setEnd('')
      setNotes('')
      await onChanged()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not submit')
    } finally {
      setBusy(false)
    }
  }

  const fmt = (iso: string) =>
    new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

  return (
    <div className="space-y-5">
      {balance && (
        <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4">
          <div className="flex items-center justify-between text-sm mb-2">
            <span className="font-medium text-[#111]">Time off</span>
            <span className="font-mono tabular-nums text-[#6B7280]">
              {balance.remaining} of {balance.allowed} days left
            </span>
          </div>
          <div className="h-2 bg-[#E5E7EB] rounded-full overflow-hidden">
            <div
              className="h-full bg-[#10B981] rounded-full"
              style={{
                width: `${balance.allowed > 0 ? Math.min(100, (balance.used / balance.allowed) * 100) : 0}%`,
              }}
            />
          </div>
          <div className="text-[11px] text-[#9CA3AF] mt-1">
            {balance.used} used{balance.pending > 0 ? ` · ${balance.pending} pending` : ''} · resets
            on your work anniversary
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-2">
        <div className="text-xs font-semibold text-[#6B7280] uppercase tracking-wide">Request time off</div>
        {/* min-w-0 for the same reason as the project select above: a date
            input's intrinsic width is wide, and flex items won't shrink below
            it by default, so the To field ran off the edge at 320px. */}
        <div className="flex gap-2">
          <label className="flex-1 min-w-0 text-[11px] text-[#9CA3AF]">
            From
            <input
              type="date"
              value={start}
              onChange={(e) => setStart(e.target.value)}
              className="mt-0.5 w-full px-2 py-1.5 text-sm border border-[#E5E7EB] rounded-lg outline-none focus:border-[#2563EB]"
            />
          </label>
          <label className="flex-1 min-w-0 text-[11px] text-[#9CA3AF]">
            To (optional)
            <input
              type="date"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              className="mt-0.5 w-full px-2 py-1.5 text-sm border border-[#E5E7EB] rounded-lg outline-none focus:border-[#2563EB]"
            />
          </label>
        </div>
        <select
          value={reason}
          onChange={(e) => setReason(e.target.value as PtoReason)}
          className="w-full px-2 py-1.5 text-sm border border-[#E5E7EB] rounded-lg bg-white outline-none focus:border-[#2563EB]"
        >
          {(['PTO', 'Sick', 'Personal', 'Other'] as PtoReason[]).map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <input
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Notes (optional)"
          className="w-full px-2 py-1.5 text-sm border border-[#E5E7EB] rounded-lg outline-none focus:border-[#2563EB]"
        />
        {err && <div className="text-[11px] text-[#DC2626]">{err}</div>}
        <button
          onClick={submit}
          disabled={busy}
          className="w-full py-2.5 rounded-xl bg-[#2563EB] text-white text-sm font-semibold disabled:opacity-60"
        >
          {busy ? 'Submitting…' : 'Submit request'}
        </button>
      </div>

      {requests.length > 0 && (
        <div>
          <div className="text-xs font-semibold text-[#6B7280] uppercase tracking-wide mb-2">
            My requests
          </div>
          <div className="space-y-1.5">
            {requests.filter((r) => r.kind !== 'wfh').map((r) => (
              <div
                key={r.id}
                className="flex items-center justify-between rounded-xl border border-[#E5E7EB] bg-white px-3 py-2"
              >
                <div className="text-sm text-[#111]">
                  {r.start_date === r.end_date ? fmt(r.start_date) : `${fmt(r.start_date)} – ${fmt(r.end_date)}`}
                  <span className="text-[11px] text-[#9CA3AF]"> · {r.reason}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[11px] font-medium ${
                      r.status === 'approved'
                        ? 'text-[#065F46]'
                        : r.status === 'denied'
                          ? 'text-[#991B1B]'
                          : 'text-[#B45309]'
                    }`}
                  >
                    {r.status}
                  </span>
                  {r.status === 'pending' && (
                    <button
                      onClick={async () => {
                        await deletePtoRequest(r)
                        await onChanged()
                      }}
                      aria-label="Cancel request"
                      className="text-[#D1D5DB] hover:text-[#DC2626] min-h-[44px] min-w-[44px] -my-2 inline-flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// ── History ──
export function HistoryTab({
  entries,
  onChanged,
  email,
  projects,
  orgId,
  userId,
  focusDay,
}: {
  entries: TimeEntry[]
  onChanged: () => Promise<void>
  /** Set when the list is narrowed to ONE day (the morning greeting's
   *  "review your time" link): `entries` is that day's, and the header says
   *  which day with a way back to everything. */
  focusDay?: { label: string; onShowAll: () => void } | null
  email: string | null
  /** Names each row, and the project picker when a row is edited. */
  projects: Array<{ id: string; name: string }>
  orgId: string
  /** Who's editing — every self-edit is stamped + flagged (127). */
  userId: string
}) {
  // Departments for the edit picker — loaded once, only for this tab.
  const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>([])
  useEffect(() => {
    let cancelled = false
    void supabase
      .from('departments')
      .select('id, name')
      .eq('org_id', orgId)
      .eq('active', true)
      .order('display_order')
      .then(({ data }) => {
        if (!cancelled) setDepartments((data || []) as Array<{ id: string; name: string }>)
      })
    return () => {
      cancelled = true
    }
  }, [orgId])
  const projName = (id: string | null) => jobLabel(id, (pid) => projects.find((p) => p.id === pid)?.name, 'Other work')
  const fmt = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''
  return (
    <div className="space-y-1.5">
      {focusDay ? (
        <div className="flex items-center justify-between gap-2 mb-1">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[#6B7280] uppercase tracking-wide">{focusDay.label}</div>
            <div className="text-[13px] font-mono text-[#111]">
              {fmtActualHours(entries.reduce((s, e) => s + (e.duration_minutes || 0), 0))} tracked
            </div>
          </div>
          <button
            onClick={focusDay.onShowAll}
            className="flex-shrink-0 min-h-[44px] px-3 text-xs font-semibold text-[#2563EB]"
          >
            Show all recent
          </button>
        </div>
      ) : (
        <div className="text-xs font-semibold text-[#6B7280] uppercase tracking-wide mb-1">
          Recent entries
        </div>
      )}
      <div className="text-[11px] text-[#9CA3AF] -mt-0.5 mb-1">
        Fix your own time here — every change is shown to your manager.
      </div>
      {entries.length === 0 ? (
        <div className="text-xs text-[#9CA3AF] py-2">{focusDay ? 'Nothing tracked that day.' : 'No time logged yet.'}</div>
      ) : (
        entries.map((e) => (
          <HistoryRow
            key={e.id}
            entry={e}
            fmtDate={fmt}
            onChanged={onChanged}
            projectName={projName(e.project_id)}
            projects={projects}
            departments={departments}
            userId={userId}
          />
        ))
      )}

      {/* Account — the only settings surface a worker has; /settings is
          owner-only and the rest of the app is off-limits to them. */}
      <div className="pt-4 mt-4 border-t border-[#E5E7EB]">
        <div className="text-xs font-semibold text-[#6B7280] uppercase tracking-wide mb-2">
          Account
        </div>
        <ChangePassword email={email} />
      </div>
    </div>
  )
}

export function HistoryRow({
  entry,
  fmtDate,
  onChanged,
  projectName,
  projects,
  departments,
  userId,
}: {
  entry: TimeEntry
  fmtDate: (iso: string | null) => string
  onChanged: () => Promise<void>
  projectName: string
  projects: Array<{ id: string; name: string }>
  departments: Array<{ id: string; name: string }>
  userId: string
}) {
  // ⛔ SELF-EDITS ARE FLAGGED, NEVER SILENT (Nov batch 2 #7, 127). Hours,
  // project, sub and dept are all editable; each save stamps edited_by and
  // needs_review, and the manager acknowledges it on /time. "Remove" zeroes
  // the entry for the manager to confirm rather than deleting it here.
  //
  // ⛔ A SHOP-WORK ENTRY (no project, 140) EDITS HOURS ONLY. It has no
  // project, sub or dept to change, and turning shop time into job time is
  // a manager's call, not a self-edit — so the three pickers don't render.
  const shop = isShopEntry(entry)
  const [editing, setEditing] = useState(false)
  const [hours, setHours] = useState((entry.duration_minutes / 60).toFixed(2))
  const [projectId, setProjectId] = useState(entry.project_id || '')
  const [subId, setSubId] = useState(entry.subproject_id || '')
  const [deptId, setDeptId] = useState(entry.department_id || '')
  const [subs, setSubs] = useState<Array<{ id: string; name: string }>>([])
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!editing || !projectId) return
    let cancelled = false
    void supabase
      .from('subprojects')
      .select('id, name')
      .eq('project_id', projectId)
      .order('sort_order')
      .then(({ data }) => {
        if (!cancelled) setSubs((data || []) as Array<{ id: string; name: string }>)
      })
    return () => {
      cancelled = true
    }
  }, [editing, projectId])

  function open() {
    setHours((entry.duration_minutes / 60).toFixed(2))
    setProjectId(entry.project_id || '')
    setSubId(entry.subproject_id || '')
    setDeptId(entry.department_id || '')
    setErr(null)
    setEditing(true)
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setErr(null)
    try {
      await fn()
      for (const pid of new Set([entry.project_id, projectId])) {
        if (pid) {
          void triggerProjectRollup(pid)
          void triggerPhaseAdvance(pid)
        }
      }
      setEditing(false)
      await onChanged()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'That didn’t save.')
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    const mins = Math.round((parseFloat(hours) || 0) * 60)
    if (mins <= 0) {
      setErr('Hours must be more than 0 — use Remove to take the entry out.')
      return
    }
    const change: Record<string, unknown> = {}
    if (mins !== entry.duration_minutes) change.duration_minutes = mins
    if (!shop) {
      if (projectId !== entry.project_id) change.project_id = projectId
      if ((subId || null) !== (entry.subproject_id ?? null)) change.subproject_id = subId || null
      if ((deptId || null) !== (entry.department_id ?? null)) change.department_id = deptId || null
    }
    if (Object.keys(change).length === 0) {
      setEditing(false)
      return
    }
    await run(() => selfEditEntry(entry, change, userId))
  }

  const removed = entry.needs_review && (entry.duration_minutes || 0) === 0
  const sel =
    'w-full px-2 py-2 text-sm border border-[#E5E7EB] rounded-lg bg-white outline-none focus:border-[#2563EB]'

  return (
    <div className="rounded-xl border border-[#E5E7EB] bg-white px-3 py-2">
      <div className="flex items-center justify-between">
        <div className="text-sm text-[#111] min-w-0 flex-1">
          <div className={`truncate ${removed ? 'line-through text-[#9CA3AF]' : ''}`}>{projectName}</div>
          <div className="text-[11px] text-[#9CA3AF] font-mono">
            {fmtDate(entry.started_at)}
            {entry.needs_review && (
              <span className="ml-1.5 font-sans text-[#B45309]">
                · {removed ? 'removed — waiting on your manager' : 'edited — your manager will see it'}
              </span>
            )}
          </div>
        </div>
        {!editing && (
          <div className="flex items-center gap-2 flex-shrink-0 ml-3">
            <span className="font-mono tabular-nums text-[#6B7280]">
              {fmtActualHours(entry.duration_minutes || 0)}
            </span>
            {!removed && (
              <button
                onClick={open}
                className="text-xs text-[#2563EB] min-h-[44px] min-w-[44px] -my-2 inline-flex items-center justify-center"
              >
                Edit
              </button>
            )}
          </div>
        )}
      </div>

      {editing && (
        <div className="mt-2 space-y-2">
          <div className="flex items-center gap-2">
            <input
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              inputMode="decimal"
              className="w-20 px-2 py-2 text-sm font-mono border border-[#E5E7EB] rounded-lg outline-none focus:border-[#2563EB]"
            />
            <span className="text-[11px] text-[#9CA3AF]">hours</span>
          </div>
          {!shop && (
            <>
            <select
              value={projectId}
              onChange={(e) => {
                setProjectId(e.target.value)
                setSubId('')
              }}
              className={sel}
            >
              {!projects.some((p) => p.id === projectId) && <option value={projectId}>{projectName}</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select value={subId} onChange={(e) => setSubId(e.target.value)} className={sel}>
              <option value="">Other work (no subproject)</option>
              {subs.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <select value={deptId} onChange={(e) => setDeptId(e.target.value)} className={sel}>
              <option value="">No department</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
            </>
          )}
          {err && <div className="text-[11.5px] text-[#B91C1C]">{err}</div>}
          <div className="flex items-center justify-between pt-1">
            <button
              disabled={busy}
              onClick={() => void run(() => selfRemoveEntry(entry, userId))}
              className="inline-flex items-center gap-1 text-xs text-[#DC2626] min-h-[44px] disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" /> Remove
            </button>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setEditing(false)}
                className="text-xs text-[#6B7280] min-h-[44px] min-w-[44px] px-2"
              >
                Cancel
              </button>
              <button
                disabled={busy}
                onClick={() => void save()}
                className="text-xs font-semibold text-white bg-[#2563EB] rounded-lg px-4 py-2 disabled:opacity-50"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Bottom tab bar ──
export function BottomTabs({
  tab,
  setTab,
  clockedIn,
}: {
  tab: Tab
  setTab: (t: Tab) => void
  clockedIn: boolean
}) {
  const items: Array<{ key: Tab; label: string; Icon: typeof Clock }> = [
    { key: 'today', label: 'Today', Icon: Clock },
    { key: 'week', label: 'Week', Icon: CalendarDays },
    { key: 'pto', label: 'Time off', Icon: Palmtree },
    { key: 'history', label: 'History', Icon: ListChecks },
  ]
  return (
    <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white border-t border-[#E5E7EB]">
      <div className="max-w-md mx-auto grid grid-cols-4">
        {items.map(({ key, label, Icon }) => {
          const on = tab === key
          return (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={`flex flex-col items-center gap-0.5 py-2.5 text-[10px] font-medium relative ${
                on ? 'text-[#2563EB]' : 'text-[#9CA3AF]'
              }`}
            >
              <Icon className="w-5 h-5" />
              {label}
              {key === 'today' && clockedIn && (
                <span className="absolute top-1.5 right-1/2 translate-x-3 w-1.5 h-1.5 rounded-full bg-[#10B981]" />
              )}
            </button>
          )
        })}
      </div>
    </nav>
  )
}
