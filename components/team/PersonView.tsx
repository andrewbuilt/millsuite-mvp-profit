'use client'

// ============================================================================
// PersonView — one person's page (2026-11-30 team redesign)
// ============================================================================
// Tabs: Overview · Time · Time off · Reviews & notes · Settings (?tab=…)
//   Overview  — this week, PTO left, call-outs, next review; where the time
//               went (any week or custom dates); tracked vs available by week
//   Time      — every clock-in for a week; add time by hand, fix or delete
//               an entry (what /time used to do, for one person)
//   Time off  — balance; every request / call-out / WFH day with ONE status
//               chip; add past time off
//   Reviews   — components/team/ReviewsAndNotes (unchanged)
//   Settings  — everything the old team card held (TeamSections.MemberSettings)
// ============================================================================

import { SHOP_WORK_LABEL } from '@/lib/shop-work'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { triggerPhaseAdvance, triggerProjectRollup } from '@/lib/phase-client'
import { listReviews } from '@/lib/employee-reviews'
import {
  CALL_OUT_WHY, computeBalance, countWeekdays, logTimeOff, overlappingTimeOff, rowStatus, setTimeOffPay, timeOffWhat,
  type PtoReason, type PtoRequest, type TimeOffKind,
} from '@/lib/pto'
import TimeOffChip from './TimeOffChip'
import { errorText } from '@/lib/error-text'
import type { TeamMember } from '@/lib/shop-rate-setup'
import {
  addDays, availableHours, clampToToday, entryDay, entryHours, hoursByProject, isRunaway, keyOf, mondayOf,
  topSlices, weeklyTrend, type DayOverride, type RangeEntry, type RunawayRow,
} from '@/lib/team-reports'
import { loadEntries, loadOverrides, loadProjectNames } from '@/lib/team-data'
import ReviewsAndNotes from './ReviewsAndNotes'
import HoursPie, { type PieSlice } from './HoursPie'
import { MemberSettings } from './TeamSections'
import { useTeamWorkspace } from './TeamWorkspace'
import { useCallOut } from './TeamShell'
import RunawayCard from './RunawayCard'
import { loadRunawayRows } from '@/lib/runaway-ack'

type Tab = 'overview' | 'time' | 'off' | 'reviews' | 'settings'
const TABS: Array<{ k: Tab; label: string }> = [
  { k: 'overview', label: 'Overview' },
  { k: 'time', label: 'Time' },
  { k: 'off', label: 'Time off' },
  { k: 'reviews', label: 'Reviews & notes' },
  { k: 'settings', label: 'Settings' },
]
const card = 'bg-white border border-[#E4E4E7] rounded-xl'
const fmtH = (n: number) => `${Math.round(n * 10) / 10}h`
const fmtDay = (k: string) => new Date(k + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
const fmtShort = (k: string) => new Date(k + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
const fmtTime = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '')

export default function PersonView({ member }: { member: TeamMember }) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const tab = (TABS.find((t) => t.k === params.get('tab'))?.k || 'overview') as Tab
  const { org, user, departments, clockedIn, callerRole } = useTeamWorkspace()
  const live = clockedIn[member.id]
  const depts = (member.dept_assignments || []).map((id) => departments.find((d) => d.id === id)?.name).filter(Boolean).join(' · ')
  const sub = [member.title, depts, member.hours_per_week ? `${member.hours_per_week}h a week` : null, member.start_date ? `started ${new Date(member.start_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}` : null]
    .filter(Boolean).join(' · ')

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-4 flex-wrap">
        <div className="flex-[1_1_300px] min-w-0">
          <div className="text-[24px] font-bold">{member.name || 'Unnamed'}</div>
          <div className="text-[14px] text-[#52525B] mt-1">{sub || 'No title or department yet'}</div>
        </div>
        {live && <span className="px-3 py-1.5 bg-[#DCFCE7] text-[#166534] rounded-full font-medium text-[13px]">On the clock{live.project ? ` · ${live.project}` : ''}</span>}
        {!member.user_id && <span className="px-3 py-1.5 bg-[#F4F4F5] text-[#52525B] rounded-full text-[13px]">No login</span>}
      </div>
      <div role="tablist" className="flex gap-1 bg-[#F4F4F5] p-1 rounded-xl flex-wrap self-start">
        {TABS.filter((t) => t.k !== 'reviews' || callerRole !== 'member').map((t) => (
          <button key={t.k} role="tab" aria-selected={tab === t.k}
            onClick={() => router.replace(`${pathname}?tab=${t.k}`, { scroll: false })}
            className={`h-10 px-4 rounded-lg text-[14px] font-semibold ${tab === t.k ? 'bg-white text-[#18181B] shadow-sm' : 'text-[#52525B]'}`}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'overview' && <Overview member={member} />}
      {tab === 'time' && <TimeTab member={member} />}
      {tab === 'off' && <TimeOffTab member={member} />}
      {tab === 'reviews' && org?.id && (
        <div className={`${card} p-5`}>
          <ReviewsAndNotes orgId={org.id} memberId={member.id} memberName={member.name || ''} authorId={user?.id ?? null} />
        </div>
      )}
      {tab === 'settings' && <MemberSettings member={member} />}
    </div>
  )
}

// ── Overview ────────────────────────────────────────────────────────────────

function Overview({ member }: { member: TeamMember }) {
  const { org, billable, ptoRequests, ptoPolicy, todayISO } = useTeamWorkspace()
  const today = keyOf(new Date())
  const hrs = Number(billable?.hrs_per_week) || 40
  const [weekStart, setWeekStart] = useState(mondayOf(today))
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(null)
  const range = custom || { from: weekStart, to: addDays(weekStart, 6) }
  const trendFrom = addDays(mondayOf(today), -7 * 11)
  const [entries, setEntries] = useState<RangeEntry[]>([])
  const [trendEntries, setTrendEntries] = useState<RangeEntry[]>([])
  const [overrides, setOverrides] = useState<DayOverride[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [nextReview, setNextReview] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)

  useEffect(() => {
    if (!org?.id || !member.user_id) { setEntries([]); return }
    let alive = true
    const from = range.from < trendFrom ? range.from : trendFrom
    const to = range.to > today ? range.to : today
    Promise.all([loadEntries(org.id, from, to, [member.user_id]), loadOverrides(org.id, from, to)]).then(async ([es, ov]) => {
      const nm = await loadProjectNames(es.map((e) => e.project_id))
      if (!alive) return
      setTrendEntries(es)
      setEntries(es.filter((e) => { const d = entryDay(e); return d >= range.from && d <= range.to }))
      setOverrides(ov); setNames(nm); setPicked(null)
    }).catch(() => {})
    return () => { alive = false }
  }, [org?.id, member.user_id, range.from, range.to, trendFrom, today])

  useEffect(() => {
    if (!org?.id) return
    listReviews(org.id, member.id).then((rs) => {
      const up = rs.filter((r) => r.scheduled_at && !r.held_at && r.scheduled_at.slice(0, 10) >= today).map((r) => r.scheduled_at!.slice(0, 10)).sort()
      setNextReview(up[0] || null)
    }).catch(() => setNextReview(null))
  }, [org?.id, member.id, today])

  const avRange = clampToToday(range, today)
  const available = avRange.to < avRange.from ? 0 : availableHours(member, avRange.from, avRange.to, overrides, hrs)
  const thisWeek = { from: mondayOf(today), to: today }
  const weekTracked = trendEntries.filter((e) => { const d = entryDay(e); return d >= thisWeek.from && d <= thisWeek.to }).reduce((s, e) => s + entryHours(e), 0)
  const weekAvail = availableHours(member, thisWeek.from, thisWeek.to, overrides, hrs)
  const bal = ptoPolicy ? computeBalance(member, ptoPolicy, ptoRequests, todayISO) : null
  const yearStart = `${today.slice(0, 4)}-01-01`
  const mineCo = ptoRequests.filter((r) => r.team_member_id === member.id && r.kind === 'call_out' && r.start_date >= yearStart)
  const { top, otherHours } = topSlices(hoursByProject(entries), 7)
  const slices: PieSlice[] = [
    ...top.map((r) => ({ key: r.projectId || 'shop', label: r.projectId ? names[r.projectId] || 'A project' : SHOP_WORK_LABEL, hours: r.hours })),
    ...(otherHours > 0.05 ? [{ key: 'other', label: 'Other jobs', hours: otherHours }] : []),
  ]
  const topKeys = new Set(top.map((r) => r.projectId || 'shop'))
  const drill = picked ? entries.filter((e) => (picked === 'other' ? !topKeys.has(e.project_id || 'shop') : (e.project_id || 'shop') === picked)) : []
  const trend = weeklyTrend(member, trendEntries, overrides, mondayOf(today), 12, hrs)

  if (!member.user_id) {
    return <div className={`${card} p-5 text-[14px] text-[#52525B]`}>{member.name || 'This person'} has no login, so there’s no tracked time. Give them one on the Settings tab.</div>
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
        <Tile label="Tracked this week" value={`${fmtH(weekTracked)} of ${fmtH(weekAvail)}`} />
        <Tile label="PTO left" value={bal ? `${Math.round(bal.remaining * 10) / 10} days` : '—'} />
        <Tile label="Call-outs this year" value={String(mineCo.length)} extra={mineCo.filter((r) => r.pay === 'unpaid').length ? `${mineCo.filter((r) => r.pay === 'unpaid').length} unpaid` : undefined} />
        <Tile label="Next review" value={nextReview ? fmtShort(nextReview) : 'None set'} />
      </div>
      <div className="flex gap-4 flex-wrap">
        <section className={`${card} flex-[1_1_380px] min-w-0 p-5`}>
          <div className="flex justify-between items-center gap-2.5 flex-wrap mb-3.5">
            <h2 className="text-[16px] font-semibold">Where the time went</h2>
            <div className="flex items-center gap-1.5 flex-wrap">
              {custom ? (
                <>
                  <label className="sr-only" htmlFor="ov-from">From</label>
                  <input id="ov-from" type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} className="h-9 border border-[#D4D4D8] rounded-lg px-2 text-[13px]" />
                  <label className="sr-only" htmlFor="ov-to">To</label>
                  <input id="ov-to" type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} className="h-9 border border-[#D4D4D8] rounded-lg px-2 text-[13px]" />
                  <button onClick={() => setCustom(null)} className="h-9 px-2.5 text-[13px] text-[#1D4ED8]">By week</button>
                </>
              ) : (
                <>
                  <button aria-label="Previous week" onClick={() => setWeekStart((w) => addDays(w, -7))} className="w-9 h-9 border border-[#E4E4E7] rounded-lg">‹</button>
                  <span className="text-[13px] font-semibold px-1">{fmtShort(range.from)} – {fmtShort(addDays(range.from, 4))}</span>
                  <button aria-label="Next week" onClick={() => setWeekStart((w) => addDays(w, 7))} className="w-9 h-9 border border-[#E4E4E7] rounded-lg">›</button>
                  <button onClick={() => setCustom({ from: addDays(today, -13), to: today })} className="h-9 px-2.5 text-[13px] text-[#1D4ED8]">Custom dates</button>
                </>
              )}
            </div>
          </div>
          <HoursPie available={available} slices={slices} selected={picked} onSelect={(k) => setPicked((p) => (p === k ? null : k))} size={180} />
          {picked && (
            <div className="mt-4 pt-3 border-t border-[#F4F4F5]">
              {drill.map((e) => (
                <div key={e.id} className="grid grid-cols-[110px_140px_minmax(0,1fr)_60px] gap-2.5 py-1.5 text-[13px]">
                  <span className="text-[#52525B]">{fmtDay(entryDay(e))}</span>
                  <span className="font-mono">{fmtTime(e.started_at)}{e.ended_at ? ` – ${fmtTime(e.ended_at)}` : isRunaway(e) ? ' – left running' : ' – now'}</span>
                  <span className="text-[#52525B] truncate">{e.notes || ''}</span>
                  <span className="text-right font-semibold">{fmtH(entryHours(e))}</span>
                </div>
              ))}
            </div>
          )}
        </section>
        <section className={`${card} flex-[1_1_320px] min-w-0 p-5`}>
          <h2 className="text-[16px] font-semibold">Tracked vs available, by week</h2>
          <p className="text-[13px] text-[#52525B] mt-1 mb-3.5">Last 12 weeks</p>
          <div className="grid grid-cols-12 gap-1.5 items-end h-[120px]">
            {trend.map((w, i) => {
              const pct = w.available > 0 ? Math.min(120, (w.tracked / w.available) * 100) : 0
              return <div key={w.week} title={`Week of ${fmtShort(w.week)}: ${fmtH(w.tracked)} of ${fmtH(w.available)}`} className="rounded-t" style={{ height: Math.max(2, Math.round(pct)), background: i === trend.length - 1 ? '#2563EB' : '#BFDBFE' }} />
            })}
          </div>
          <div className="flex justify-between text-[11px] text-[#71717A] mt-1.5"><span>{fmtShort(trend[0]?.week || today)}</span><span>{fmtShort(trend[trend.length - 1]?.week || today)}</span></div>
        </section>
      </div>
    </div>
  )
}

function Tile({ label, value, extra }: { label: string; value: string; extra?: string }) {
  return (
    <div className="bg-white border border-[#E4E4E7] rounded-xl px-4 py-3.5">
      <div className="text-[12px] text-[#71717A]">{label}</div>
      <div className="text-[22px] font-bold mt-0.5">{value} {extra && <span className="text-[13px] font-medium text-[#9A3412]">{extra}</span>}</div>
    </div>
  )
}

// ── Time ────────────────────────────────────────────────────────────────────

interface ProjectOpt { id: string; name: string }

function TimeTab({ member }: { member: TeamMember }) {
  const { org, user } = useTeamWorkspace()
  const today = keyOf(new Date())
  const [weekStart, setWeekStart] = useState(mondayOf(today))
  const [entries, setEntries] = useState<RangeEntry[]>([])
  const [runaway, setRunaway] = useState<RunawayRow[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [projects, setProjects] = useState<ProjectOpt[]>([])
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ date: today, hours: '', projectId: '', notes: '' })
  const [editing, setEditing] = useState<string | null>(null)
  const [edit, setEdit] = useState({ hours: '', projectId: '' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const weekEnd = addDays(weekStart, 6)

  const load = useCallback(async () => {
    if (!org?.id || !member.user_id) return
    const [es, left] = await Promise.all([
      loadEntries(org.id, weekStart, weekEnd, [member.user_id]),
      // Any clock they left running, whatever week it started in — plus fixed
      // ones that one side hasn't pressed Got it on yet (140).
      loadRunawayRows(org.id, [member.user_id]),
    ])
    setEntries(es)
    setRunaway(left)
    setNames(await loadProjectNames([...es.map((e) => e.project_id), ...left.map((e) => e.project_id)]))
  }, [org?.id, member.user_id, weekStart, weekEnd])
  useEffect(() => { void load().catch((e) => setErr(errorText(e, 'Couldn’t load the time.'))) }, [load])
  useEffect(() => {
    if (!org?.id) return
    supabase.from('projects').select('id, name, stage').eq('org_id', org.id).order('name').then(({ data }) => {
      setProjects(((data || []) as Array<{ id: string; name: string; stage: string }>).filter((p) => p.stage !== 'lost'))
    })
  }, [org?.id])

  if (!member.user_id) {
    return <div className={`${card} p-5 text-[14px] text-[#52525B]`}>{member.name || 'This person'} has no login, so time can’t be tracked for them. Give them one on the Settings tab.</div>
  }

  const rollup = (ids: Array<string | null>) => { for (const id of new Set(ids)) if (id) { void triggerProjectRollup(id); void triggerPhaseAdvance(id) } }

  async function addTime() {
    setErr(null)
    const h = parseFloat(form.hours)
    if (!form.projectId) { setErr('Pick the job.'); return }
    if (!(h > 0)) { setErr('How many hours?'); return }
    setBusy(true)
    const minutes = Math.round(h * 60)
    const start = new Date(form.date + 'T09:00:00')
    const { error } = await supabase.from('time_entries').insert({
      org_id: org!.id, user_id: member.user_id, project_id: form.projectId, duration_minutes: minutes,
      notes: form.notes.trim() || null, started_at: start.toISOString(), ended_at: new Date(start.getTime() + minutes * 60000).toISOString(),
    })
    setBusy(false)
    if (error) { setErr(errorText(error, 'That time didn’t save.')); return }
    rollup([form.projectId])
    setForm({ date: form.date, hours: '', projectId: form.projectId, notes: '' }); setAdding(false)
    void load()
  }

  async function saveEdit(e: RangeEntry) {
    setErr(null)
    const minutes = Math.round(parseFloat(edit.hours) * 60)
    // A shop-work entry (no project, 140) can stay shop work: hours only. Giving it a job flips kind with it.
    const staysShop = !e.project_id && !edit.projectId
    if (!(minutes > 0) || (!edit.projectId && !staysShop)) { setErr('Hours and a job are both needed.'); return }
    const patch: Record<string, unknown> = { duration_minutes: minutes, edited_by: user?.id ?? null, edited_at: new Date().toISOString() }
    if (!staysShop) { patch.project_id = edit.projectId; if (!e.project_id) patch.kind = 'project' }
    if (e.started_at) patch.ended_at = new Date(new Date(e.started_at).getTime() + minutes * 60000).toISOString()
    let { data, error } = await supabase.from('time_entries').update(patch).eq('id', e.id).select('id')
    if (error && String((error as { code?: string }).code) === '42703') {
      const { edited_by: _b, edited_at: _a, ...rest } = patch
      ;({ data, error } = await supabase.from('time_entries').update(rest).eq('id', e.id).select('id'))
    }
    if (error || !data?.length) { setErr(errorText(error, 'The database refused the edit.')); return }
    rollup([e.project_id, edit.projectId])
    setEditing(null); void load()
  }

  async function remove(e: RangeEntry) {
    setErr(null)
    const { data, error } = await supabase.from('time_entries').delete().eq('id', e.id).select('id')
    if (error || !data?.length) { setErr(errorText(error, 'That entry wasn’t deleted.')); return }
    rollup([e.project_id]); void load()
  }

  const total = entries.reduce((s, e) => s + entryHours(e), 0)
  const input = 'h-10 border border-[#D4D4D8] rounded-lg px-2.5 text-[14px] bg-white'

  return (
    <section className={`${card} overflow-hidden`}>
      <div className="flex justify-between items-center gap-2.5 px-5 py-3.5 border-b border-[#F4F4F5] flex-wrap">
        <div className="flex items-center gap-2">
          <button aria-label="Previous week" onClick={() => setWeekStart((w) => addDays(w, -7))} className="w-9 h-9 border border-[#E4E4E7] rounded-lg">‹</button>
          <h2 className="text-[16px] font-semibold">Week of {fmtShort(weekStart)} · {fmtH(total)}</h2>
          <button aria-label="Next week" onClick={() => setWeekStart((w) => addDays(w, 7))} className="w-9 h-9 border border-[#E4E4E7] rounded-lg">›</button>
        </div>
        <button onClick={() => setAdding((a) => !a)} className="h-10 px-3.5 rounded-lg bg-[#18181B] text-white text-[14px] font-semibold">+ Add time</button>
      </div>
      {adding && (
        <div className="px-5 py-3.5 border-b border-[#F4F4F5] bg-[#FAFAF9] flex gap-2 flex-wrap items-end">
          <div><label htmlFor="at-date" className="block text-[12px] text-[#52525B] mb-1">Day</label><input id="at-date" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className={input} /></div>
          <div><label htmlFor="at-h" className="block text-[12px] text-[#52525B] mb-1">Hours</label><input id="at-h" type="number" min={0.25} step={0.25} value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} className={`${input} w-24 text-right`} /></div>
          <div className="flex-[1_1_220px]"><label htmlFor="at-p" className="block text-[12px] text-[#52525B] mb-1">Job</label>
            <select id="at-p" value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })} className={`${input} w-full`}>
              <option value="">Pick a job</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></div>
          <div className="flex-[1_1_200px]"><label htmlFor="at-n" className="block text-[12px] text-[#52525B] mb-1">Note</label><input id="at-n" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className={`${input} w-full`} /></div>
          <button disabled={busy} onClick={() => void addTime()} className="h-10 px-4 rounded-lg bg-[#18181B] text-white text-[14px] font-semibold disabled:opacity-50">Save</button>
        </div>
      )}
      {err && <div className="px-5 py-2 text-[13px] text-[#B91C1C] bg-[#FEF2F2]">{err}</div>}
      {runaway.map((r) => (
        <div key={r.id} className="px-5 py-3.5 border-b border-[#FEE2E2] bg-[#FEF2F2]">
          <div className="text-[14px] font-semibold text-[#991B1B] mb-0.5">{r.ended_at ? 'Clock left running · clock-out set' : 'Clock left running'}</div>
          <RunawayCard
            entry={r}
            side="manager"
            jobName={(r.project_id && names[r.project_id]) || SHOP_WORK_LABEL}
            workerName={member.name || 'them'}
            editorId={user?.id ?? null}
            onChanged={() => void load()}
          />
        </div>
      ))}
      {entries.length === 0 && <div className="px-5 py-6 text-[13px] text-[#71717A]">No time tracked this week.</div>}
      {entries.map((e) => editing === e.id ? (
        <div key={e.id} className="flex gap-2 items-center px-5 py-2.5 border-t border-[#F4F4F5] flex-wrap bg-[#FAFAF9]">
          <span className="text-[13px] text-[#52525B] w-[110px]">{fmtDay(entryDay(e))}</span>
          <label className="sr-only" htmlFor={`eh-${e.id}`}>Hours</label>
          <input id={`eh-${e.id}`} type="number" min={0.25} step={0.25} value={edit.hours} onChange={(x) => setEdit({ ...edit, hours: x.target.value })} className={`${input} w-24 text-right`} />
          <label className="sr-only" htmlFor={`ep-${e.id}`}>Job</label>
          <select id={`ep-${e.id}`} value={edit.projectId} onChange={(x) => setEdit({ ...edit, projectId: x.target.value })} className={`${input} flex-1 min-w-[200px]`}>
            {!e.project_id && <option value="">{SHOP_WORK_LABEL}</option>}
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button onClick={() => void saveEdit(e)} className="h-9 px-3 rounded-lg bg-[#18181B] text-white text-[13px] font-semibold">Save</button>
          <button onClick={() => setEditing(null)} className="h-9 px-3 rounded-lg border border-[#E4E4E7] text-[13px]">Cancel</button>
        </div>
      ) : (
        <div key={e.id} className="grid grid-cols-[110px_140px_minmax(0,1fr)_60px_auto] gap-2.5 px-5 py-2.5 border-t border-[#F4F4F5] items-center text-[13px]">
          <span className="text-[#52525B]">{fmtDay(entryDay(e))}</span>
          <span className="font-mono">{fmtTime(e.started_at)}{e.ended_at ? ` – ${fmtTime(e.ended_at)}` : isRunaway(e) ? ' – left running' : ' – now'}</span>
          <span className="truncate">
            {(e.project_id && names[e.project_id]) || SHOP_WORK_LABEL}
            {e.notes ? <span className="text-[#71717A]"> · {e.notes}</span> : null}
            {e.needs_review && <span className="ml-1.5 text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[#FEF3C7] text-[#854D0E]">their own edit · needs approval</span>}
          </span>
          <span className="text-right font-semibold">{isRunaway(e) ? <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[#FEE2E2] text-[#991B1B]">left running</span> : fmtH(entryHours(e))}</span>
          <span className="flex gap-1.5 justify-end">
            {e.ended_at && <button onClick={() => { setEditing(e.id); setEdit({ hours: ((Number(e.duration_minutes) || 0) / 60).toFixed(2), projectId: e.project_id || '' }) }} className="h-8 px-2.5 rounded-lg border border-[#E4E4E7] text-[13px]">Edit</button>}
            {e.ended_at && <button onClick={() => void remove(e)} className="h-8 px-2.5 rounded-lg border border-[#E4E4E7] text-[13px] text-[#B91C1C]">Delete</button>}
          </span>
        </div>
      ))}
    </section>
  )
}

// ── Time off ────────────────────────────────────────────────────────────────
// One chip per row (TimeOffChip → lib/pto rowStatus). Use PTO / Unpaid show
// only while a call-out is undecided. "Add past time off" backfills a missed
// day through the same lib/pto logTimeOff insert the call-out modal uses.

function TimeOffTab({ member }: { member: TeamMember }) {
  const { ptoRequests, ptoPolicy, todayISO, reloadPto, removeRequest, callerRole } = useTeamWorkspace()
  const callOut = useCallOut()
  const [err, setErr] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const rows = useMemo(() => ptoRequests.filter((r) => r.team_member_id === member.id).sort((a, b) => b.start_date.localeCompare(a.start_date)), [ptoRequests, member.id])
  const bal = ptoPolicy ? computeBalance(member, ptoPolicy, ptoRequests, todayISO) : null
  const range = (r: PtoRequest) => (r.start_date === r.end_date ? fmtDay(r.start_date) : `${fmtShort(r.start_date)} – ${fmtShort(r.end_date)}`)
  const isManager = callerRole !== 'member'
  async function pay(r: PtoRequest, p: 'pto' | 'unpaid') {
    setErr(null)
    try { await setTimeOffPay(r, p); await reloadPto() } catch (e) { setErr(errorText(e, 'That didn’t save.')) }
  }
  return (
    <section className={`${card} overflow-hidden`}>
      <div className="flex justify-between items-center gap-2.5 px-5 py-3.5 border-b border-[#F4F4F5] flex-wrap">
        <h2 className="text-[16px] font-semibold">
          Time off{bal ? ` · ${Math.round(bal.remaining * 10) / 10} of ${bal.allowed} PTO days left` : ''}{bal && bal.pending > 0 ? ` · ${bal.pending} pending` : ''}
        </h2>
        <div className="flex gap-2 flex-wrap">
          {isManager && <button onClick={() => setAdding((v) => !v)} aria-expanded={adding} className="h-10 px-3.5 rounded-lg border border-[#E4E4E7] bg-white text-[14px] font-semibold">Add past time off</button>}
          <button onClick={() => callOut.open(member.id)} className="h-10 px-3.5 rounded-lg bg-[#18181B] text-white text-[14px] font-semibold">Log time off / WFH</button>
        </div>
      </div>
      {adding && isManager && <AddPastTimeOff member={member} onDone={() => setAdding(false)} />}
      {err && <div className="px-5 py-2 text-[13px] text-[#B91C1C] bg-[#FEF2F2]">{err}</div>}
      {rows.length === 0 && <div className="px-5 py-6 text-[13px] text-[#71717A]">No time off yet. Planned time off is requested from the app, or added on Setup → Holidays &amp; PTO.</div>}
      {rows.map((r) => {
        const st = rowStatus(r)
        return (
          <div key={r.id} className="flex items-center gap-x-3 gap-y-1.5 px-5 py-3 border-t border-[#F4F4F5] text-[13px] flex-wrap">
            <span className="w-[150px] flex-none">{range(r)}{r.hours ? ` · ${fmtH(Number(r.hours))}` : ''}</span>
            <span className="flex-[1_1_160px] min-w-0 text-[#52525B] truncate">{timeOffWhat(r)}{r.notes ? ` · ${r.notes}` : ''}</span>
            <TimeOffChip row={r} />
            <span className="flex gap-1.5 justify-end ml-auto">
              {st.settle && <button onClick={() => void pay(r, 'pto')} className="h-8 px-2.5 rounded-lg border border-[#16A34A] text-[#15803D] text-[12px] font-semibold">Use PTO</button>}
              {st.settle && <button onClick={() => void pay(r, 'unpaid')} className="h-8 px-2.5 rounded-lg border border-[#E4E4E7] text-[12px]">Unpaid</button>}
              <button onClick={() => void removeRequest(r)} className="h-8 px-2.5 rounded-lg border border-[#E4E4E7] text-[12px] text-[#B91C1C]">Delete</button>
            </span>
          </div>
        )
      })}
      <div className="px-5 py-3 border-t border-[#F4F4F5] text-[12px] text-[#71717A]">
        See every request and the time-off policy on <Link href="/team/setup" className="underline">Setup</Link>.
      </div>
    </section>
  )
}

// "Add past time off" — a day (or range) that was missed at the time. Saved
// approved, on past dates only; everything but WFH also writes the capacity
// rows so Reports' history is right. Refuses days the person already has.
function AddPastTimeOff({ member, onDone }: { member: TeamMember; onDone: () => void }) {
  const { org, user, billable, ptoRequests, reloadPto } = useTeamWorkspace()
  const today = keyOf(new Date())
  const yesterday = addDays(today, -1)
  const [start, setStart] = useState(yesterday)
  const [end, setEnd] = useState(yesterday)
  const [partDay, setPartDay] = useState(false)
  const [hours, setHours] = useState('4')
  const [kind, setKind] = useState<TimeOffKind>('call_out')
  const [pay, setPay] = useState<'pto' | 'unpaid' | 'later'>('pto')
  const [why, setWhy] = useState<string>('Sick')
  const [reason, setReason] = useState<PtoReason>('PTO')
  const [note, setNote] = useState('')
  const [told, setTold] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const wfh = kind === 'wfh'
  // A request has no "undecided" — no pay value already means paid from PTO.
  const payValue: 'pto' | 'unpaid' | null = wfh ? null : pay === 'later' ? (kind === 'call_out' ? null : 'pto') : pay

  async function save() {
    setErr(null)
    if (!org?.id || !user?.id) { setErr('Your login isn’t linked to a user record.'); return }
    if (!start || !end || end < start) { setErr('Check the days — the last day can’t be before the first.'); return }
    if (end > today) { setErr('This is for days that already happened. For today or later use “Log time off / WFH”, or a time-off request.'); return }
    if (countWeekdays(start, end) === 0) { setErr('Those days are a weekend — nothing to add.'); return }
    const h = partDay ? Number(hours) : null
    if (partDay && !(h && h > 0)) { setErr('How many hours each day?'); return }
    const clash = overlappingTimeOff(ptoRequests, member.id, start, end)
    if (clash.length) {
      const c = clash[0]
      setErr(`${member.name || 'They'} already ${clash.length === 1 ? 'has a row' : `have ${clash.length} rows`} on those days (${c.start_date === c.end_date ? fmtShort(c.start_date) : `${fmtShort(c.start_date)} – ${fmtShort(c.end_date)}`}). Delete it first, or pick other days.`)
      return
    }
    setBusy(true)
    try {
      await logTimeOff({
        orgId: org.id, member, startDate: start, endDate: end, hours: h, kind, pay: payValue,
        why: kind === 'call_out' ? why : null, reason, notes: note,
        loggedBy: user.id, orgHrsPerWeek: Number(billable?.hrs_per_week) || 40,
        accountantTold: payValue === 'unpaid' && told,
      })
      await reloadPto()
      onDone()
    } catch (e) {
      setErr(errorText(e, 'That didn’t save.'))
      setBusy(false)
    }
  }

  const input = 'h-10 border border-[#D4D4D8] rounded-lg px-2.5 text-[14px] bg-white'
  const lbl = 'block text-[12px] text-[#52525B] mb-1'
  const payChoices: Array<{ v: 'pto' | 'unpaid' | 'later'; label: string }> = [
    { v: 'pto', label: 'PTO' }, { v: 'unpaid', label: 'Unpaid' },
    ...(kind === 'call_out' ? [{ v: 'later' as const, label: 'Decide later' }] : []),
  ]
  return (
    <div className="px-5 py-4 border-b border-[#F4F4F5] bg-[#FAFAFA]">
      <div className="text-[14px] font-semibold mb-3">Add past time off for {member.name || 'this person'}</div>
      <div className="flex gap-3 flex-wrap items-end">
        <div><label htmlFor="pt-start" className={lbl}>First day</label>
          <input id="pt-start" type="date" max={today} value={start} onChange={(e) => { setStart(e.target.value); if (end < e.target.value) setEnd(e.target.value) }} className={input} /></div>
        <div><label htmlFor="pt-end" className={lbl}>Last day</label>
          <input id="pt-end" type="date" min={start} max={today} value={end} onChange={(e) => setEnd(e.target.value)} className={input} /></div>
        <div><label htmlFor="pt-len" className={lbl}>How long</label>
          <select id="pt-len" value={partDay ? 'part' : 'all'} onChange={(e) => setPartDay(e.target.value === 'part')} className={input}>
            <option value="all">All day</option><option value="part">Part of the day</option>
          </select></div>
        {partDay && <div><label htmlFor="pt-h" className={lbl}>Hours each day</label>
          <input id="pt-h" type="number" min={0.5} step={0.5} value={hours} onChange={(e) => setHours(e.target.value)} className={`${input} w-24 text-right`} /></div>}
        <div><label htmlFor="pt-kind" className={lbl}>What it was</label>
          <select id="pt-kind" value={kind} onChange={(e) => { const k = e.target.value as TimeOffKind; setKind(k); if (k !== 'call_out' && pay === 'later') setPay('pto') }} className={input}>
            <option value="call_out">Called out</option><option value="request">Requested</option><option value="wfh">Working from home</option>
          </select></div>
        {!wfh && <div><label htmlFor="pt-pay" className={lbl}>Paid as</label>
          <select id="pt-pay" value={pay} onChange={(e) => setPay(e.target.value as 'pto' | 'unpaid' | 'later')} className={input}>
            {payChoices.map((c) => <option key={c.v} value={c.v}>{c.label}</option>)}
          </select></div>}
        {kind === 'call_out' && <div><label htmlFor="pt-why" className={lbl}>Reason</label>
          <select id="pt-why" value={why} onChange={(e) => setWhy(e.target.value)} className={input}>
            {CALL_OUT_WHY.map((w) => <option key={w} value={w}>{w}</option>)}
          </select></div>}
        {kind === 'request' && <div><label htmlFor="pt-reason" className={lbl}>Reason</label>
          <select id="pt-reason" value={reason} onChange={(e) => setReason(e.target.value as PtoReason)} className={input}>
            {(['PTO', 'Sick', 'Personal', 'Other'] as PtoReason[]).map((r) => <option key={r} value={r}>{r}</option>)}
          </select></div>}
        <div className="flex-[1_1_200px] min-w-0"><label htmlFor="pt-note" className={lbl}>Note (optional)</label>
          <input id="pt-note" value={note} onChange={(e) => setNote(e.target.value)} className={`${input} w-full`} /></div>
      </div>
      {!wfh && pay === 'unpaid' && (
        <label className="flex items-center gap-2 mt-3 text-[13px]">
          <input type="checkbox" checked={told} onChange={(e) => setTold(e.target.checked)} className="w-4 h-4" />
          The accountant was already told (keeps it off “Tell the accountant”)
        </label>
      )}
      <div className="text-[12px] text-[#71717A] mt-2">
        {wfh ? 'Working from home is paid as normal: no PTO used, nothing off their hours.'
          : payValue === 'pto' ? 'Comes out of their PTO balance and off their available hours for those days.'
          : payValue === 'unpaid' ? 'No PTO used. Comes off their available hours for those days.'
          : 'Comes off their available hours. It waits under “Needs you” on Today until someone picks PTO or unpaid.'}
      </div>
      {err && <div className="text-[13px] text-[#B91C1C] mt-2">{err}</div>}
      <div className="flex gap-2 mt-3">
        <button disabled={busy} onClick={() => void save()} className="h-10 px-4 rounded-lg bg-[#18181B] text-white text-[14px] font-semibold disabled:opacity-50">{busy ? 'Saving…' : 'Add it'}</button>
        <button onClick={onDone} className="h-10 px-4 rounded-lg border border-[#E4E4E7] bg-white text-[14px]">Cancel</button>
      </div>
    </div>
  )
}
