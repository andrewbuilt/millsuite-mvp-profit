'use client'

// ============================================================================
// PipelineBoard — /pipeline (2026-12-02), built to Andrew's Cowork canvas
// "Millsuite Pipeline Page"
// ============================================================================
// ONE order for every sold job, a route per job, and the dates that follow,
// in three groups: In production (engineering done + shop time) · Ready to build (the
// buffer) · In engineering (one shared line — no assignments; Andrew 12-02).
// Priority, route and people-on-the-job are decided here; due date can also
// be set next to the project name (same field). "Engineering done" and the
// hours stay the engineering board's. Math: lib/pipeline-math. Data:
// lib/pipeline.
// ============================================================================

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { errorText } from '@/lib/error-text'
import { dateKey, parseKey } from '@/lib/eng-board-math'
import {
  ROUTES, ROUTE_DETAIL, ROUTE_NAMES, TIGHT_DAYS, plan, routeFix, sortOrder, weeklySeries, workdaysBetween,
  type JobPlan, type Phase, type Route,
} from '@/lib/pipeline-math'
import type { PipelineData } from '@/lib/pipeline'

export interface PipelineApi {
  load: () => Promise<PipelineData>
  setRoute: (projectId: string, route: Route) => Promise<void>
  setDue: (projectId: string, due: string | null) => Promise<void>
  saveOrder: (order: string[]) => Promise<void>
  setCrew: (crew: number) => Promise<void>
  setJobCrew: (projectId: string, crew: number | null) => Promise<void>
  snapshot: (readyDays: number, backlogWeeks: number) => Promise<void>
}

const card = 'bg-white border border-[#E4E4E7] rounded-xl'
const GRID = '44px minmax(150px,1fr) 132px 110px 72px 84px 100px 150px'

function fmt(k: string | null): string {
  if (!k) return '—'
  const d = parseKey(k)
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })
}
const fmtH = (n: number) => `${Math.round(n)}h`

function statusChip(p: JobPlan): { text: string; cls: string } {
  const m = p.margin ?? 0
  if (p.status === 'no_due') return { text: 'No due date', cls: 'bg-[#F4F4F5] text-[#71717A]' }
  if (p.phase === 'ready') {
    return p.status === 'late'
      ? { text: `Shop ${-m}d behind`, cls: 'bg-[#FEE2E2] text-[#991B1B]' }
      : { text: 'Ready to build', cls: 'bg-[#DCFCE7] text-[#166534]' }
  }
  if (p.status === 'late') return { text: p.phase === 'production' ? `Behind ${-m} ${m === -1 ? 'day' : 'days'}` : `Late ${-m} ${m === -1 ? 'day' : 'days'}`, cls: 'bg-[#FEE2E2] text-[#991B1B]' }
  if (p.status === 'tight') return { text: `Tight · ${m}d`, cls: 'bg-[#FEF3C7] text-[#854D0E]' }
  return { text: `${m}d early`, cls: 'bg-[#F4F4F5] text-[#3F3F46]' }
}

const GROUPS: Array<{ phase: Phase; title: string; cols: [string, string, string] }> = [
  { phase: 'production', title: 'In production', cols: ['Shop left', 'Shop done', 'Install starts'] },
  { phase: 'ready', title: 'Ready to build', cols: ['Shop', '', 'Shop starts by'] },
  { phase: 'engineering', title: 'In engineering', cols: ['Eng left', 'Eng done', 'Eng needed by'] },
]

function Bars({ series, unit, label }: { series: Array<{ weekOf: string; value: number | null; current: boolean }>; unit: string; label: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...series.map((s) => s.value ?? 0))
  const text = (i: number) => {
    const s = series[i]
    const when = s.current ? 'This week' : `Week of ${fmt(s.weekOf)}`
    return s.value == null ? `${when}: no reading yet` : `${when}: ${s.value} ${unit}`
  }
  return (
    <>
      <div className="flex items-end gap-1 h-[34px] mt-2" role="img" aria-label={`${label}, last 8 weeks`}>
        {series.map((s, i) => (
          <div key={s.weekOf} title={text(i)} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
            className="flex-1 rounded-[3px]"
            style={{
              height: s.value == null ? 3 : Math.max(3, Math.round((s.value / max) * 34)),
              background: hover === i ? '#18181B' : s.value == null ? '#F4F4F5' : s.current ? '#D97706' : '#D4D4D8',
            }} />
        ))}
      </div>
      <div className="text-[12px] text-[#3F3F46] mt-1.5 min-h-[16px] font-semibold">{hover != null ? text(hover) : ''}</div>
    </>
  )
}

export default function PipelineBoard({ api }: { api: PipelineApi }) {
  const [data, setData] = useState<PipelineData | null>(null)
  const [order, setOrder] = useState<string[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const snapped = useRef(false)
  const today = dateKey(new Date())

  const reload = useCallback(async () => {
    try {
      const d = await api.load()
      setData(d)
      setOrder(sortOrder(Object.values(d.jobs).map((j) => ({ id: j.id, rank: d.ranks[j.id], due: j.due, name: j.name }))))
    } catch (e) { setErr(errorText(e, 'The pipeline didn’t load.')) }
  }, [api])
  useEffect(() => { void reload() }, [reload])

  const args = useMemo(() => data && {
    order, jobs: data.jobs, engineers: data.engineers, pace: data.pace, crew: data.crew, shopDailyHours: data.shopDailyHours, today,
  }, [data, order, today])
  const p = useMemo(() => (args ? plan(args) : null), [args])

  // One chart point a day, once the page has worked it out.
  useEffect(() => {
    if (!p || !data || snapped.current) return
    snapped.current = true
    void api.snapshot(p.readyDays, p.backlogWeeks).catch(() => {})
  }, [p, data, api])

  if (err && !data) return <div className="p-8 text-[14px] text-[#B91C1C]">{err}</div>
  if (!data || !p || !args) return <div className="p-8 text-[14px] text-[#71717A]">Loading the pipeline…</div>

  const byPhase = (ph: Phase) => order.filter((id) => p.jobs[id]?.phase === ph)
  const firstEng = byPhase('engineering')[0]
  const sel = selected && data.jobs[selected] ? selected : firstEng || order[0] || null
  const poolDaily = Math.round(data.engineers.reduce((s, e) => s + e.dailyHours, 0) * 10) / 10

  async function run(fn: () => Promise<void>) {
    setErr(null)
    try { await fn() } catch (e) { setErr(errorText(e, 'That didn’t save.')); await reload() }
  }
  function patchJob(id: string, patch: Partial<PipelineData['jobs'][string]>) {
    setData((d) => d && { ...d, jobs: { ...d.jobs, [id]: { ...d.jobs[id], ...patch } } })
  }
  function changeRoute(id: string, r: Route) {
    setSelected(id); patchJob(id, { route: r })
    void run(() => api.setRoute(id, r))
  }
  function changeDue(id: string, due: string | null) {
    patchJob(id, { due })
    void run(() => api.setDue(id, due))
  }
  function changeJobCrew(id: string, crew: number | null) {
    patchJob(id, { crew })
    void run(() => api.setJobCrew(id, crew))
  }
  function changeCrew(n: number) {
    if (!(n >= 1)) return
    setData((d) => d && { ...d, crew: n })
    void run(() => api.setCrew(n))
  }
  function dropOn(target: string) {
    const id = dragging
    setDragging(null); setOver(null)
    if (!id || id === target) return
    const from = order.indexOf(id), to = order.indexOf(target)
    const next = order.filter((x) => x !== id)
    next.splice(next.indexOf(target) + (from < to ? 1 : 0), 0, id)
    setOrder(next)
    void run(() => api.saveOrder(next))
  }

  const readySeries = weeklySeries(data.snaps.map((s) => ({ snap_date: s.snap_date, value: s.ready_days })), today, p.readyDays)
  const backlogSeries = weeklySeries(data.snaps.map((s) => ({ snap_date: s.snap_date, value: s.backlog_weeks })), today, p.backlogWeeks)

  const row = (id: string, n: number) => {
    const j = data.jobs[id], jp = p.jobs[id]
    const chip = statusChip(jp)
    const fix = jp.status === 'late' && jp.phase === 'engineering' ? routeFix(args, id) : null
    const dueRel = j.due ? (() => { const w = workdaysBetween(today, j.due!); return w >= 0 ? `${w} work days out` : `${-w} work days past due` })() : j.clientName || ''
    const isOver = over === id && dragging && dragging !== id
    const below = isOver && order.indexOf(dragging!) < order.indexOf(id)
    const [c1, c2, c3] =
      jp.phase === 'production' ? [fmtH(jp.shopLeft), fmt(jp.shopDone), fmt(jp.installStart)]
        : jp.phase === 'ready' ? [fmtH(jp.shopHours), '', fmt(jp.shopStart)]
          : [fmtH(jp.engLeft), fmt(jp.engDone), fmt(jp.engNeededBy)]
    return (
      <div key={id} draggable
        onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); setDragging(id) }}
        onDragOver={(e) => { e.preventDefault(); if (over !== id) setOver(id) }}
        onDrop={(e) => { e.preventDefault(); dropOn(id) }}
        onDragEnd={() => { setDragging(null); setOver(null) }}
        className="grid gap-2.5 px-4 py-2.5 items-center border-b border-[#F4F4F5] cursor-grab"
        style={{
          gridTemplateColumns: GRID,
          background: id === sel ? '#EFF6FF' : '#fff',
          opacity: dragging === id ? 0.45 : 1,
          boxShadow: isOver ? (below ? 'inset 0 -3px 0 #2563EB' : 'inset 0 3px 0 #2563EB') : 'none',
        }}>
        <span className="flex items-center gap-2 text-[#A1A1AA]" title="Drag to reorder">
          <svg width="14" height="20" viewBox="0 0 14 20" aria-hidden="true">{[4, 10, 16].flatMap((y) => [4, 10].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.6" fill="currentColor" />))}</svg>
          <span className="text-[13px] font-semibold text-[#71717A]">{n}</span>
        </span>
        <button onClick={() => setSelected(id)} className="text-left min-w-0">
          <div className="font-semibold text-[14px] truncate">{j.name}</div>
          <div className="text-[12px] text-[#71717A] mt-0.5 truncate">{dueRel}</div>
        </button>
        <span>
          <label htmlFor={`due-${id}`} className="sr-only">Due date (install done) for {j.name}</label>
          <input id={`due-${id}`} type="date" defaultValue={j.due ?? ''} key={`${id}-${j.due ?? ''}`}
            onChange={(e) => { const v = e.target.value || null; if (v !== j.due && (!v || v.slice(0, 4) >= '2000')) changeDue(id, v) }}
            className="h-8 w-[126px] border border-[#D4D4D8] rounded-md px-1.5 text-[13px] bg-white" />
        </span>
        <span className="flex gap-1">
          {ROUTES.map((r) => (
            <button key={r} onClick={() => changeRoute(id, r)} title={`${r} · ${ROUTE_NAMES[r]} — ${ROUTE_DETAIL[r]}`}
              aria-label={`Route ${r}: ${ROUTE_NAMES[r]}`} aria-pressed={jp.route === r}
              className={`w-[30px] h-[30px] rounded-[7px] text-[13px] font-bold border ${jp.route === r ? 'bg-[#18181B] text-white border-[#18181B]' : 'bg-white text-[#52525B] border-[#E4E4E7] hover:border-[#A1A1AA]'}`}>{r}</button>
          ))}
        </span>
        <span className="text-[13px] text-right font-semibold">{c1}</span>
        <span className="text-[13px] text-[#3F3F46]">{c2}</span>
        <span className="text-[13px] text-[#3F3F46] font-semibold">{c3}</span>
        <span className="min-w-0">
          <span className={`inline-block whitespace-nowrap text-[12px] font-semibold px-2 py-0.5 rounded-md ${chip.cls}`}>{chip.text}</span>
          {fix && <button onClick={() => changeRoute(id, fix)} className="block text-[12px] text-[#1D4ED8] mt-0.5 hover:underline">Route {fix} makes it →</button>}
          {jp.status === 'late' && jp.phase === 'engineering' && !fix && <div className="text-[12px] text-[#71717A] mt-0.5">No route makes it — move it up, add people or talk dates</div>}
        </span>
      </div>
    )
  }

  // Side panel: the selected job.
  const side = (() => {
    if (!sel) return null
    const j = data.jobs[sel], jp = p.jobs[sel]
    const baseLate = p.late.filter((x) => x !== sel).length
    const people = `${jp.crew} ${jp.crew === 1 ? 'person' : 'people'}`
    const chain = !j.due
      ? 'Set a due date (install done) to work back from.'
      : jp.phase === 'production'
        ? `${fmtH(jp.shopLeft)} of shop left ÷ ${people} → shop done ${fmt(jp.shopDone)}. Install takes ${jp.installDays}d and has to start ${fmt(jp.installStart)} to finish ${fmt(j.due)}.`
        : jp.phase === 'ready'
          ? `Due ${fmt(j.due)} ← install ${jp.installDays}d ← shop ${fmtH(jp.shopHours)} ÷ ${people} = ${jp.shopDays} days → the shop should start by ${fmt(jp.shopStart)}.`
          : `Due ${fmt(j.due)} ← install ${jp.installDays}d ← shop ${fmtH(jp.shopHours)} ÷ ${people} = ${jp.shopDays} days ← engineering needed by ${fmt(jp.engNeededBy)}.`
    return (
      <div className={`${card} p-[18px]`}>
        <div className="flex justify-between gap-2 items-start">
          <div className="min-w-0">
            <div className="text-[18px] font-bold">{j.name}</div>
            <div className="text-[13px] text-[#52525B] mt-0.5">{j.due ? `Due ${fmt(j.due)} (install done)` : 'No due date yet'}{j.clientName ? ` · ${j.clientName}` : ''}</div>
          </div>
          <Link href={`/projects/${sel}`} className="text-[13px] text-[#1D4ED8] hover:underline shrink-0">Open job</Link>
        </div>
        <label className="flex items-center justify-between gap-2 mt-3 text-[13px] text-[#3F3F46]">
          <span>People on this job <span className="text-[#71717A]">(blank = shop’s {data.crew})</span></span>
          <input type="number" min={1} max={20} placeholder={String(data.crew)} defaultValue={j.crew ?? ''} key={`crew-${sel}-${j.crew ?? ''}`}
            onBlur={(e) => { const v = e.target.value.trim(); const n = v ? Math.round(Number(v)) : null; if (n !== j.crew && (n == null || n >= 1)) changeJobCrew(sel, n) }}
            className="h-8 w-16 border border-[#D4D4D8] rounded-md px-2 text-[14px] text-right bg-white" />
        </label>
        <div className="mt-2.5 px-3 py-2.5 bg-[#F4F4F5] rounded-lg text-[12px] text-[#3F3F46] leading-relaxed"><b>Working back:</b> {chain}</div>
        {jp.phase !== 'engineering' ? (
          <div className="mt-3 text-[13px] text-[#52525B]">
            {jp.phase === 'production'
              ? `In production: ${fmtH(j.shopTracked)} of ${fmtH(jp.shopHours)} tracked in the shop.`
              : 'Engineering is behind it, so the route only changes the shop hours.'}
          </div>
        ) : (
          <div className="flex flex-col gap-2 mt-3.5">
            {ROUTES.map((r) => {
              const q = plan({ ...args, routes: { [sel]: r } })
              const qj = q.jobs[sel]
              const chip = statusChip(qj)
              const others = q.late.filter((x) => x !== sel).length - baseLate
              const cur = jp.route === r
              return (
                <div key={r} className={`rounded-[10px] p-3 border ${cur ? 'border-[#18181B] bg-[#FAFAF9]' : 'border-[#E4E4E7] bg-white'}`}>
                  <div className="flex justify-between items-baseline gap-2">
                    <div className="font-bold text-[14px]">{r} · {ROUTE_NAMES[r]}{cur ? ' (current)' : ''}</div>
                    <span className={`whitespace-nowrap text-[12px] font-semibold px-2 py-0.5 rounded-md ${chip.cls}`}>{chip.text}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 mt-2 text-[12px] text-[#52525B]">
                    <div>Engineering<div className="text-[14px] font-semibold text-[#18181B]">{qj.phase === 'engineering' ? fmtH(qj.engLeft) : '—'}</div></div>
                    <div>Shop (plan)<div className="text-[14px] font-semibold text-[#18181B]">{fmtH(qj.shopHours)}</div></div>
                    <div>Eng done<div className="text-[14px] font-semibold text-[#18181B]">{qj.phase === 'engineering' ? fmt(qj.engDone) : 'Ready'}</div></div>
                  </div>
                  <div className="text-[12px] text-[#52525B] mt-1.5">
                    {ROUTE_DETAIL[r]} · {others > 0 ? `pushes ${others} other job${others > 1 ? 's' : ''} late` : others < 0 ? `frees up ${-others} late job${others < -1 ? 's' : ''}` : 'no other job moves late'}
                  </div>
                  {!cur && <button onClick={() => changeRoute(sel, r)} className="mt-2 h-[34px] px-3 rounded-lg bg-[#18181B] text-white text-[13px] font-semibold">Use route {r}</button>}
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  })()

  const groupSub: Record<Phase, string> = {
    production: `${p.productionDays} shop-days left`,
    ready: `${p.readyDays} shop-days · the buffer`,
    engineering: `in priority order · ${poolDaily}h of engineering a day across the team`,
  }

  return (
    <div className="max-w-[1400px] mx-auto px-6 pt-7 pb-12">
      <div className="flex justify-between items-end gap-4 flex-wrap mb-4">
        <div>
          <div className="text-[13px] text-[#71717A] mb-1">Projects ▸ Pipeline</div>
          <h1 className="text-[28px] font-bold tracking-tight">Pipeline</h1>
        </div>
        <label className="flex items-center gap-2 text-[13px] text-[#52525B]" title="Turns shop and install hours into days when working back from a due date. Override it per job in the side panel.">
          People on one job
          <input type="number" min={1} max={20} defaultValue={data.crew} key={data.crew}
            onBlur={(e) => { const n = Math.round(Number(e.target.value)); if (n !== data.crew) changeCrew(n) }}
            className="h-9 w-16 border border-[#D4D4D8] rounded-lg px-2 text-[14px] text-right bg-white" />
        </label>
      </div>

      {(data.setupError || data.boardError || err) && (
        <div className="mb-4 text-[13px] text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">{err || data.setupError || data.boardError}</div>
      )}

      <div className="grid gap-3.5 mb-5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))' }}>
        <div className={`${card} px-[18px] py-4`}>
          <div className="text-[13px] text-[#52525B] font-semibold">In production</div>
          <div className="flex items-baseline gap-2 mt-1.5"><span className="text-[30px] font-bold">{p.productionDays}</span><span className="text-[14px] text-[#52525B]">shop-days left</span></div>
          <div className="text-[13px] text-[#52525B] mt-2">{byPhase('production').length} jobs being built · {fmtH(p.productionShopHours)}</div>
        </div>
        <div className={`${card} px-[18px] py-4`}>
          <div className="text-[13px] text-[#52525B] font-semibold">Ready to build</div>
          <div className="flex items-baseline gap-2 mt-1.5"><span className="text-[30px] font-bold">{p.readyDays}</span><span className="text-[14px] text-[#52525B]">shop-days</span></div>
          <Bars series={readySeries} unit="shop-days ready" label="Ready to build" />
        </div>
        <div className={`${card} px-[18px] py-4`}>
          <div className="text-[13px] text-[#52525B] font-semibold">Engineering backlog</div>
          <div className="flex items-baseline gap-2 mt-1.5"><span className="text-[30px] font-bold">{p.backlogWeeks}</span><span className="text-[14px] text-[#52525B]">weeks</span></div>
          <Bars series={backlogSeries} unit="weeks of engineering in line" label="Engineering backlog" />
        </div>
        <div className={`${card} px-[18px] py-4`}>
          <div className="text-[13px] text-[#52525B] font-semibold">Won’t make install</div>
          <div className="flex items-baseline gap-2 mt-1.5"><span className="text-[30px] font-bold text-[#B91C1C]">{p.late.length}</span><span className="text-[14px] text-[#52525B]">on today’s plan</span></div>
          <div className="text-[13px] text-[#52525B] mt-2">{p.tight.length} more are tight ({TIGHT_DAYS} days or less)</div>
          <div className="text-[12px] text-[#71717A] mt-1">Engineering pace {data.pace}×{data.paceJobs >= 2 ? ` (from ${data.paceJobs} finished jobs)` : ' (not enough finished jobs yet)'}</div>
        </div>
      </div>

      <div className="flex flex-wrap gap-5 items-start">
        <div className={`${card} flex-[999_1_720px] min-w-0 overflow-x-auto`}>
          <div className="min-w-[940px]">
            {order.length === 0 && <div className="px-4 py-6 text-[13px] text-[#71717A]">No sold or in-production jobs yet.</div>}
            {GROUPS.map((g) => {
              const ids = byPhase(g.phase)
              if (!ids.length) return null
              return (
                <div key={g.phase}>
                  <div className="px-4 pt-3 pb-2 bg-[#FAFAF9] border-b border-[#F4F4F5]">
                    <div className="text-[12px] font-bold text-[#3F3F46] uppercase tracking-wide">{g.title} <span className="font-medium normal-case tracking-normal text-[#71717A]">· {groupSub[g.phase]}</span></div>
                    <div className="grid gap-2.5 mt-2 text-[11px] font-semibold text-[#71717A]" style={{ gridTemplateColumns: GRID }}>
                      <span>#</span><span>Job</span><span>Due · install done</span><span>Route</span><span className="text-right">{g.cols[0]}</span><span>{g.cols[1]}</span><span>{g.cols[2]}</span><span>Status</span>
                    </div>
                  </div>
                  {ids.map((id, i) => row(id, i + 1))}
                </div>
              )
            })}
          </div>
        </div>
        <div className="flex-[1_1_340px] max-w-[420px] min-w-[300px] self-start sticky top-[84px] max-h-[calc(100vh-100px)] overflow-y-auto">{side}</div>
      </div>
    </div>
  )
}
