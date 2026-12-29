'use client'

// ============================================================================
// /team/reports — Team reports (2026-11-30 redesign)
// ============================================================================
// Pick a period (this week · last week · this month · this quarter · custom)
// and whole shop or one person:
//   · Where the time went — the ring is available hours, slices are jobs;
//     click one for its clock-ins
//   · Call-outs — last 12 months: by weekday, after long weekends, unpaid
//     + Working from home (145): the same weekday + per-person breakdown
//   · Hours tracked vs available, per person
// Math: lib/team-reports (pure). Reads: lib/team-data.
// ============================================================================

import { SHOP_WORK_LABEL } from '@/lib/shop-work'
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { isActiveMember } from '@/lib/team-lifecycle'
import {
  addDays, availableHours, callOutStats, clampToToday, entryDay, entryHours, hoursByProject, isRunaway, keyOf,
  periodRange, topSlices, type DayOverride, type PeriodKind, type RangeEntry,
} from '@/lib/team-reports'
import { holidaySet, loadEntries, loadOverrides, loadProjectNames } from '@/lib/team-data'
import { useTeamWorkspace } from '@/components/team/TeamWorkspace'
import HoursPie, { type PieSlice } from '@/components/team/HoursPie'

const PERIODS: Array<{ k: PeriodKind; label: string }> = [
  { k: 'this_week', label: 'This week' },
  { k: 'last_week', label: 'Last week' },
  { k: 'this_month', label: 'This month' },
  { k: 'this_quarter', label: 'This quarter' },
  { k: 'custom', label: 'Custom' },
]
const card = 'bg-white border border-[#E4E4E7] rounded-xl'
const fmtH = (n: number) => `${Math.round(n * 10) / 10}h`
const fmtDay = (k: string) => new Date(k + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
const fmtShort = (k: string) => new Date(k + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
const fmtTime = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '')

export default function TeamReports() {
  const { org, team, billable, ptoRequests } = useTeamWorkspace()
  const today = keyOf(new Date())
  const [period, setPeriod] = useState<PeriodKind>('this_week')
  const [custom, setCustom] = useState({ from: addDays(today, -13), to: today })
  const [who, setWho] = useState<string>('shop')
  const [entries, setEntries] = useState<RangeEntry[]>([])
  const [overrides, setOverrides] = useState<DayOverride[]>([])
  const [yearOverrides, setYearOverrides] = useState<DayOverride[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [picked, setPicked] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const hrs = Number(billable?.hrs_per_week) || 40

  const range = useMemo(() => periodRange(period, today, custom), [period, today, custom])
  const people = useMemo(() => team.filter(isActiveMember).filter((m) => m.billable !== false).sort((a, b) => (a.name || '').localeCompare(b.name || '')), [team])
  const memberByUser = useMemo(() => new Map(team.filter((m) => m.user_id).map((m) => [m.user_id!, m])), [team])

  useEffect(() => {
    if (!org?.id) return
    let alive = true
    setLoading(true); setErr(null)
    ;(async () => {
      try {
        const [es, ov] = await Promise.all([loadEntries(org.id, range.from, range.to), loadOverrides(org.id, range.from, range.to)])
        const nm = await loadProjectNames(es.map((e) => e.project_id))
        if (!alive) return
        setEntries(es); setOverrides(ov); setNames(nm); setPicked(null)
      } catch (e) {
        if (alive) setErr(e instanceof Error ? e.message : 'Couldn’t load the report.')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [org?.id, range.from, range.to])

  // Holidays for the last 12 months (call-out patterns).
  const yearFrom = addDays(today, -365)
  useEffect(() => {
    if (!org?.id) return
    loadOverrides(org.id, yearFrom, today).then(setYearOverrides).catch(() => setYearOverrides([]))
  }, [org?.id, yearFrom, today])

  const availRange = clampToToday(range, today)
  const selPeople = who === 'shop' ? people : people.filter((m) => m.id === who)
  const selUserIds = new Set(selPeople.map((m) => m.user_id).filter(Boolean) as string[])
  const selEntries = entries.filter((e) => e.user_id && selUserIds.has(e.user_id))
  const available = availRange.to < availRange.from ? 0 : selPeople.reduce((s, m) => s + availableHours(m, availRange.from, availRange.to, overrides, hrs), 0)
  const byProject = hoursByProject(selEntries)
  const { top, otherHours } = topSlices(byProject, 7)
  const slices: PieSlice[] = [
    ...top.map((r) => ({ key: r.projectId || 'shop', label: r.projectId ? names[r.projectId] || 'A project' : SHOP_WORK_LABEL, hours: r.hours })),
    ...(otherHours > 0.05 ? [{ key: 'other', label: 'Other jobs', hours: otherHours }] : []),
  ]
  const topKeys = new Set(top.map((r) => r.projectId || 'shop'))
  const drill = picked
    ? selEntries.filter((e) => (picked === 'other' ? !topKeys.has(e.project_id || 'shop') : (e.project_id || 'shop') === picked))
    : []

  const co = callOutStats(ptoRequests, holidaySet(yearOverrides), yearFrom, today)
  // 145: the same breakdown for days worked from home.
  const wfh = callOutStats(ptoRequests, holidaySet(yearOverrides), yearFrom, today, 'wfh')
  const nameOf = (id: string) => team.find((m) => m.id === id)?.name || 'Former team member'

  return (
    <div>
      <div className="flex gap-3 items-center flex-wrap mb-5">
        <div className="flex gap-1 bg-[#F4F4F5] p-1 rounded-xl flex-wrap">
          {PERIODS.map((p) => (
            <button key={p.k} onClick={() => setPeriod(p.k)}
              className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold ${period === p.k ? 'bg-white text-[#18181B] shadow-sm' : 'text-[#52525B]'}`}>
              {p.label}
            </button>
          ))}
        </div>
        {period === 'custom' ? (
          <div className="flex items-center gap-2 text-[13px]">
            <label className="sr-only" htmlFor="rf">From</label>
            <input id="rf" type="date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className="h-9 border border-[#D4D4D8] rounded-lg px-2" />
            <span>to</span>
            <label className="sr-only" htmlFor="rt">To</label>
            <input id="rt" type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className="h-9 border border-[#D4D4D8] rounded-lg px-2" />
          </div>
        ) : (
          <span className="font-semibold">{fmtShort(range.from)} – {fmtShort(range.to)}</span>
        )}
        <span className="flex-1" />
        <label htmlFor="who" className="text-[13px] text-[#52525B]">Show</label>
        <select id="who" value={who} onChange={(e) => { setWho(e.target.value); setPicked(null) }} className="h-10 border border-[#D4D4D8] rounded-lg px-2.5 text-[14px] bg-white">
          <option value="shop">Whole shop</option>
          {people.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </div>
      {err && <div className="mb-4 text-[13px] text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">{err}</div>}

      <div className="flex flex-wrap gap-5 items-start">
        <section className={`${card} flex-[1_1_520px] min-w-0 p-5`}>
          <h2 className="text-[16px] font-semibold">Where the time went</h2>
          <p className="text-[13px] text-[#52525B] mt-1 mb-4">The full ring is available hours{availRange.to < range.to ? ' so far' : ''}. Click a job to see the clock-ins.</p>
          {entries.some((e) => isRunaway(e)) && (
            <div className="mb-4 text-[13px] text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">
              {entries.filter((e) => isRunaway(e)).length === 1 ? 'A clock was' : `${entries.filter((e) => isRunaway(e)).length} clocks were`} left running and {entries.filter((e) => isRunaway(e)).length === 1 ? 'isn’t' : 'aren’t'} counted here. Fix it on the <Link href="/team" className="font-semibold underline">Today</Link> page.
            </div>
          )}
          {loading ? <div className="text-[13px] text-[#71717A]">Loading…</div> : (
            <HoursPie available={available} slices={slices} selected={picked} onSelect={(k) => setPicked((p) => (p === k ? null : k))} />
          )}
          {picked && (
            <div className="mt-4 pt-3.5 border-t border-[#F4F4F5]">
              <div className="font-semibold mb-2">{slices.find((s) => s.key === picked)?.label} · clock-ins</div>
              <div className="max-h-[360px] overflow-y-auto">
                {drill.map((e) => (
                  <div key={e.id} className="grid grid-cols-[110px_130px_minmax(0,1fr)_60px] gap-2.5 py-1.5 text-[13px] border-t border-[#FAFAF9]">
                    <span className="text-[#52525B]">{fmtDay(entryDay(e))}</span>
                    <span className="font-mono">{fmtTime(e.started_at)}{e.ended_at ? ` – ${fmtTime(e.ended_at)}` : isRunaway(e) ? ' – left running' : ' – now'}</span>
                    <span className="text-[#52525B] truncate">{(e.user_id && memberByUser.get(e.user_id)?.name) || 'Former team member'}{picked === 'other' && e.project_id ? ` · ${names[e.project_id] || ''}` : ''}</span>
                    <span className="text-right font-semibold">{fmtH(entryHours(e))}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        <section className={`${card} flex-[1_1_420px] min-w-0 p-5`}>
          <h2 className="text-[16px] font-semibold">Call-outs</h2>
          <p className="text-[13px] text-[#52525B] mt-1 mb-4">Time off that wasn’t requested ahead. Last 12 months.</p>
          <div className="flex gap-6 mb-4 flex-wrap">
            <div><div className="text-[24px] font-bold">{co.total}</div><div className="text-[12px] text-[#71717A]">call-outs</div></div>
            <div><div className="text-[24px] font-bold">{co.unpaid}</div><div className="text-[12px] text-[#71717A]">unpaid</div></div>
            <div><div className="text-[24px] font-bold">{co.afterLong}</div><div className="text-[12px] text-[#71717A]">day after a long weekend</div></div>
          </div>
          <WeekdayBars counts={co.byWeekday} label="Call-out days by day of the week" />
          <div className="text-[13px] font-semibold mt-4 mb-1.5">By person</div>
          {co.byPerson.size === 0 && <div className="text-[13px] text-[#71717A]">No call-outs logged yet.</div>}
          {[...co.byPerson.entries()].sort((a, b) => b[1].total - a[1].total).map(([id, p]) => (
            <div key={id} className="grid grid-cols-[minmax(0,1fr)_70px_80px] gap-2.5 py-1.5 border-t border-[#F4F4F5] text-[13px]">
              <Link href={`/team/people/${id}?tab=off`} className="font-medium hover:underline truncate">{nameOf(id)}</Link>
              <span className="text-right">{p.total}</span>
              <span className="text-right text-[#9A3412]">{p.unpaid ? `${p.unpaid} unpaid` : ''}</span>
            </div>
          ))}

          <div className="mt-6 pt-5 border-t border-[#E4E4E7]">
            <h3 className="text-[15px] font-semibold">Working from home</h3>
            <p className="text-[13px] text-[#52525B] mt-1 mb-4">Days logged as WFH — paid as normal, no PTO used. Last 12 months.</p>
            <div className="flex gap-6 mb-4 flex-wrap">
              <div><div className="text-[24px] font-bold">{wfh.byWeekday.reduce((a, b) => a + b, 0)}</div><div className="text-[12px] text-[#71717A]">WFH days</div></div>
              <div><div className="text-[24px] font-bold">{wfh.byPerson.size}</div><div className="text-[12px] text-[#71717A]">{wfh.byPerson.size === 1 ? 'person' : 'people'}</div></div>
              <div><div className="text-[24px] font-bold">{wfh.afterLong}</div><div className="text-[12px] text-[#71717A]">day after a long weekend</div></div>
            </div>
            <WeekdayBars counts={wfh.byWeekday} label="WFH days by day of the week" />
            <div className="text-[13px] font-semibold mt-4 mb-1.5">By person</div>
            {wfh.byPerson.size === 0 && <div className="text-[13px] text-[#71717A]">No WFH days logged yet.</div>}
            {[...wfh.byPerson.entries()].sort((a, b) => b[1].total - a[1].total).map(([id, p]) => (
              <div key={id} className="grid grid-cols-[minmax(0,1fr)_110px] gap-2.5 py-1.5 border-t border-[#F4F4F5] text-[13px]">
                <Link href={`/team/people/${id}?tab=off`} className="font-medium hover:underline truncate">{nameOf(id)}</Link>
                <span className="text-right">{p.total} {p.total === 1 ? 'time' : 'times'}</span>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className={`${card} mt-5 overflow-hidden`}>
        <h2 className="px-5 py-4 text-[16px] font-semibold border-b border-[#F4F4F5]">Hours tracked vs available</h2>
        <div className="overflow-x-auto">
          <div className="min-w-[720px]">
            <div className="grid grid-cols-[minmax(0,1.4fr)_100px_100px_minmax(0,2fr)_90px] gap-3 px-5 py-2.5 text-[12px] text-[#71717A] font-medium">
              <span>Person</span><span className="text-right">Available</span><span className="text-right">Tracked</span><span /><span className="text-right">Off</span>
            </div>
            {people.map((m) => {
              const daily = (Number(m.hours_per_week) > 0 ? Number(m.hours_per_week) : hrs) / 5
              const avail = availRange.to < availRange.from ? 0 : availableHours(m, availRange.from, availRange.to, overrides, hrs)
              const full = availRange.to < availRange.from ? 0 : daily * (availRange.from <= availRange.to ? countWd(availRange.from, availRange.to) : 0)
              const tracked = entries.filter((e) => e.user_id && e.user_id === m.user_id).reduce((s, e) => s + entryHours(e), 0)
              const pct = avail > 0 ? Math.round((tracked / avail) * 100) : 0
              return (
                <div key={m.id} className="grid grid-cols-[minmax(0,1.4fr)_100px_100px_minmax(0,2fr)_90px] gap-3 px-5 py-2.5 border-t border-[#F4F4F5] items-center">
                  <Link href={`/team/people/${m.id}`} className="font-semibold truncate hover:underline">{m.name}</Link>
                  <span className="text-right">{fmtH(avail)}</span>
                  <span className="text-right font-semibold">{fmtH(tracked)}</span>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 h-2 bg-[#F4F4F5] rounded-full overflow-hidden"><div className="h-full rounded-full" style={{ width: `${Math.min(100, pct)}%`, background: pct < 70 ? '#EA580C' : '#2563EB' }} /></div>
                    <span className="text-[12px] text-[#52525B] w-10 text-right">{avail > 0 ? `${pct}%` : '—'}</span>
                  </div>
                  <span className="text-right text-[#52525B]">{full - avail > 0.05 ? fmtH(full - avail) : '—'}</span>
                </div>
              )
            })}
          </div>
        </div>
      </section>
    </div>
  )
}

/** Mon–Fri bars; the busiest day is orange, so a heavy Monday lights up. */
function WeekdayBars({ counts, label }: { counts: number[]; label: string }) {
  const max = Math.max(1, ...counts)
  return (
    <>
      <div className="text-[13px] font-semibold mb-2">{label}</div>
      <div className="grid grid-cols-5 gap-2.5 items-end h-[130px]">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((d, i) => (
          <div key={d} className="flex flex-col items-center justify-end h-full gap-1.5">
            <span className="text-[12px] font-semibold">{counts[i]}</span>
            <div className="w-full max-w-[48px] rounded-t-md" style={{ height: Math.round((counts[i] / max) * 88), background: counts[i] === max && counts[i] > 0 ? '#EA580C' : '#BFDBFE' }} />
            <span className="text-[12px] text-[#52525B]">{d}</span>
          </div>
        ))}
      </div>
    </>
  )
}

function countWd(from: string, to: string): number {
  let n = 0
  for (let k = from; k <= to; k = addDays(k, 1)) { const g = new Date(k + 'T12:00:00').getDay(); if (g >= 1 && g <= 5) n++ }
  return n
}
