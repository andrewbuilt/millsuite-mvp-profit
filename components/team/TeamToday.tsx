'use client'

// ============================================================================
// /team — Today (2026-11-30 redesign): the shop manager's page (Evan)
// ============================================================================
// Left: who's out, who hasn't clocked in, who's on the clock, the week so far.
// Right, "Needs you": call-outs to settle (PTO or unpaid), the accountant list,
// time-off requests, crew time edits, reviews coming up.
// Every write is an existing one: approvePtoRequest / denyPtoRequest (lib/pto,
// with 139's pay), setTimeOffPay, markAccountantSent, CrewEdits, ClockOutFix.
// 2026-12-29: a time-off row's state is ONE chip (TimeOffChip → lib/pto
// rowStatus). The accountant list is copied as plain text (no mailto) and each
// row has its own Sent; "Mark all sent" marks what's listed, nothing else.
// A clock left running (isRunaway: open from an earlier day or > 12h) is pulled
// out of "On the clock now" and flagged at the top with a one-step clock-out.
// 140: the worker sees the same card on /me; each side presses its own Got it
// and the card stays here until BOTH have (RunawayCard / lib/runaway-ack).
// ============================================================================

import { SHOP_WORK_LABEL } from '@/lib/shop-work'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { isActiveMember } from '@/lib/team-lifecycle'
import { memberDailyHours } from '@/lib/shop-rate-setup'
import CrewEdits from '@/components/time/CrewEdits'
import {
  accountantList, accountantText, approvePtoRequest, markAccountantSent, setTimeOffPay,
  undecidedCallOuts, computeBalance, type PtoRequest,
} from '@/lib/pto'
import TimeOffChip from '@/components/team/TimeOffChip'
import { errorText } from '@/lib/error-text'
import { useTeamWorkspace } from '@/components/team/TeamWorkspace'
import { UpcomingReviewsSection } from '@/components/team/TeamSections'
import { useCallOut } from '@/components/team/TeamShell'
import RunawayCard from '@/components/team/RunawayCard'
import { loadRunawayRows } from '@/lib/runaway-ack'
import { isRunaway, runawayAlert, type RunawayRow } from '@/lib/team-reports'

interface OpenEntry { id: string; user_id: string; project_id: string | null; started_at: string | null; ended_at: string | null; duration_minutes: number | null }
interface Override { team_member_id: string | null; reason: string | null; hours_reduction: number | null; is_full_day: boolean | null }

const card = 'bg-white border border-[#E4E4E7] rounded-xl'
const btnGreen = 'h-9 px-3 rounded-lg border border-[#16A34A] bg-white text-[#15803D] text-[13px] font-semibold disabled:opacity-50'
const btnPlain = 'h-9 px-3 rounded-lg border border-[#E4E4E7] bg-white text-[13px] font-medium disabled:opacity-50'

function localISO(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function fmtDay(iso: string): string {
  return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}
function fmtRange(r: Pick<PtoRequest, 'start_date' | 'end_date'>): string {
  return r.start_date === r.end_date ? fmtDay(r.start_date) : `${fmtDay(r.start_date)} – ${fmtDay(r.end_date)}`
}
function fmtTime(iso: string | null): string {
  return iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : ''
}
function fmtH(n: number): string { const r = Math.round(n * 10) / 10; return `${r}h` }

export default function TeamToday() {
  const router = useRouter()
  const callOut = useCallOut()
  const {
    org, user, team, billable, ptoRequests, ptoPolicy, pendingPto, weekMinutesByMember, todayISO,
    denyRequest, reloadPto, ptoError, setPtoError,
  } = useTeamWorkspace()
  const today = localISO()
  const [entries, setEntries] = useState<OpenEntry[]>([])
  const [runawayRows, setRunawayRows] = useState<RunawayRow[]>([])
  const [overrides, setOverrides] = useState<Override[]>([])
  const [projectNames, setProjectNames] = useState<Record<string, string>>({})
  const [depts, setDepts] = useState<Record<string, string>>({})
  const [orgInfo, setOrgInfo] = useState<{ name: string; anchor: string | null; days: number | null } | null>(null)
  const [copied, setCopied] = useState<'ok' | 'manual' | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)

  const load = useCallback(async () => {
    if (!org?.id) return
    const midnight = new Date(); midnight.setHours(0, 0, 0, 0)
    const [{ data: es }, { data: ov }, { data: ds }, orgRes] = await Promise.all([
      supabase.from('time_entries').select('id, user_id, project_id, started_at, ended_at, duration_minutes')
        .eq('org_id', org.id).or(`started_at.gte.${midnight.toISOString()},ended_at.is.null`),
      supabase.from('capacity_overrides').select('team_member_id, reason, hours_reduction, is_full_day')
        .eq('org_id', org.id).eq('override_date', today),
      supabase.from('departments').select('id, name').eq('org_id', org.id),
      supabase.from('orgs').select('name, pay_period_anchor, pay_period_days').eq('id', org.id).maybeSingle(),
    ])
    const list = (es || []) as OpenEntry[]
    setEntries(list)
    // Clocks still running + fixed ones someone hasn't seen yet (140).
    setRunawayRows(await loadRunawayRows(org.id).catch(() => list.filter((e) => isRunaway(e) && e.started_at) as RunawayRow[]))
    setOverrides((ov || []) as Override[])
    setDepts(Object.fromEntries(((ds || []) as Array<{ id: string; name: string }>).map((d) => [d.id, d.name])))
    // Pre-139 the pay-period columns aren't there yet: fall back to the name.
    if (orgRes.error) {
      const { data: o } = await supabase.from('orgs').select('name').eq('id', org.id).maybeSingle()
      setOrgInfo({ name: (o as { name?: string } | null)?.name || 'Our shop', anchor: null, days: null })
    } else {
      const o = orgRes.data as { name?: string; pay_period_anchor?: string | null; pay_period_days?: number | null } | null
      setOrgInfo({ name: o?.name || 'Our shop', anchor: o?.pay_period_anchor ?? null, days: o?.pay_period_days ?? null })
    }
    // Every project's name: the crew-edit list can point at any job.
    const { data: ps } = await supabase.from('projects').select('id, name').eq('org_id', org.id)
    setProjectNames(Object.fromEntries(((ps || []) as Array<{ id: string; name: string }>).map((p) => [p.id, p.name])))
  }, [org?.id, today])

  useEffect(() => { void load() }, [load, refresh])
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load() }, 60000)
    return () => clearInterval(t)
  }, [load])

  const active = useMemo(() => team.filter(isActiveMember), [team])
  const memberByUser = useMemo(() => new Map(active.filter((m) => m.user_id).map((m) => [m.user_id!, m])), [active])
  const nameOf = (id: string) => team.find((m) => m.id === id)?.name || 'Former team member'
  const isWeekday = [1, 2, 3, 4, 5].includes(new Date().getDay())
  const holiday = overrides.find((o) => !o.team_member_id) || null

  const outToday = useMemo(() => {
    const out: Array<{ id: string; name: string; label: string; req: PtoRequest | null; partHours: number | null }> = []
    for (const o of overrides) {
      if (!o.team_member_id) continue
      const m = active.find((x) => x.id === o.team_member_id)
      if (!m) continue
      const req = ptoRequests.find((r) => r.team_member_id === m.id && r.status === 'approved' && r.start_date <= today && r.end_date >= today) || null
      out.push({ id: m.id, name: m.name || 'Unnamed', label: o.reason || 'Time off', req, partHours: o.is_full_day === false ? Number(o.hours_reduction) || null : null })
    }
    return out
  }, [overrides, active, ptoRequests, today])

  const runaway = useMemo(() => runawayRows.filter((e) => runawayAlert(e))
    .map((e) => ({ m: (e.user_id && memberByUser.get(e.user_id)) || null, e })), [runawayRows, memberByUser])
  const stillRunning = runaway.filter(({ e }) => !e.ended_at).length
  const onClock = useMemo(() => entries.filter((e) => !e.ended_at && !isRunaway(e) && memberByUser.has(e.user_id))
    .map((e) => ({ m: memberByUser.get(e.user_id)!, e })).sort((a, b) => (a.m.name || '').localeCompare(b.m.name || '')), [entries, memberByUser])

  const notIn = useMemo(() => {
    if (!isWeekday || holiday) return []
    // A clock left on from an earlier day doesn't count as being in today.
    const tracked = new Set(entries.filter((e) => !isRunaway(e)).map((e) => e.user_id))
    const out = new Set(outToday.filter((o) => o.partHours == null).map((o) => o.id))
    return active.filter((m) => m.user_id && m.billable !== false && !tracked.has(m.user_id) && !out.has(m.id))
  }, [active, entries, outToday, isWeekday, holiday])

  const undecided = useMemo(() => undecidedCallOuts(ptoRequests), [ptoRequests])
  const toAccountant = useMemo(() => accountantList(ptoRequests), [ptoRequests])
  const hrs = Number(billable?.hrs_per_week) || 40

  async function act(id: string, fn: () => Promise<void>) {
    setPtoError(null); setBusy(id)
    try { await fn(); await reloadPto() } catch (e) { setPtoError(errorText(e, 'That didn’t save.')) } finally { setBusy(null) }
  }
  function approve(req: PtoRequest, pay: 'pto' | 'unpaid') {
    if (!user?.id) { setPtoError('Your login isn’t linked to a user record, so the approval can’t be recorded.'); return }
    const member = team.find((m) => m.id === req.team_member_id)
    if (!member) { setPtoError('That request belongs to someone who is no longer on the roster.'); return }
    // Plain approve sends no pay value, so it still works before migration 139.
    void act(req.id, () => approvePtoRequest(req, user.id, member, hrs, pay === 'unpaid' ? 'unpaid' : undefined))
  }
  const acctText = accountantText({
    orgName: orgInfo?.name || 'Our shop',
    payPeriodAnchor: orgInfo?.anchor ?? null,
    payPeriodDays: orgInfo?.days ?? null,
    rows: toAccountant.map((r) => {
      const m = team.find((x) => x.id === r.team_member_id)
      return { name: m?.name || 'Former team member', start_date: r.start_date, end_date: r.end_date, hours: r.hours ?? null, why: r.why ?? r.reason, dailyHours: m ? memberDailyHours(m, hrs) : hrs / 5 }
    }),
  })
  async function copyForAccountant() {
    try {
      await navigator.clipboard.writeText(acctText)
      setCopied('ok')
      setTimeout(() => setCopied((c) => (c === 'ok' ? null : c)), 2500)
    } catch {
      // The browser refused the clipboard: show the text to copy by hand.
      setCopied('manual')
    }
  }
  // Who has a WFH day logged for today (they're working — not "out").
  const wfhToday = useMemo(() => new Set(ptoRequests.filter((r) => r.kind === 'wfh' && r.status === 'approved' && r.start_date <= today && r.end_date >= today).map((r) => r.team_member_id)), [ptoRequests, today])

  const weekRows = active.filter((m) => m.billable !== false).sort((a, b) => (a.name || '').localeCompare(b.name || ''))

  return (
    <div>
      <div className="flex gap-2.5 flex-wrap mb-5 text-[14px]">
        <span className="px-3 py-1.5 bg-white border border-[#E4E4E7] rounded-full font-medium">{fmtDay(today)}</span>
        {holiday && <span className="px-3 py-1.5 bg-[#F4F4F5] rounded-full">Holiday{holiday.reason ? ` · ${holiday.reason}` : ''}</span>}
        <span className="px-3 py-1.5 bg-white border border-[#E4E4E7] rounded-full">{onClock.length} clocked in</span>
        <span className="px-3 py-1.5 bg-white border border-[#E4E4E7] rounded-full">{outToday.length} out</span>
        {notIn.length > 0 && <span className="px-3 py-1.5 bg-[#FFEDD5] text-[#9A3412] rounded-full font-medium">{notIn.length} not clocked in</span>}
        {stillRunning > 0 && <span className="px-3 py-1.5 bg-[#FEE2E2] text-[#991B1B] rounded-full font-medium">{stillRunning} {stillRunning === 1 ? 'clock' : 'clocks'} left running</span>}
      </div>

      <div className="flex flex-wrap gap-6 items-start">
        <div className="flex-[999_1_560px] min-w-0 flex flex-col gap-5">
          {runaway.length > 0 && (
            <section className="bg-white border border-[#FCA5A5] rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[#FEE2E2] bg-[#FEF2F2]">
                <h2 className="text-[16px] font-semibold text-[#991B1B]">Clock left running</h2>
                <div className="text-[13px] text-[#7F1D1D] mt-0.5">Hours aren’t counted until the clock-out is set. Each one stays here until you and the person have both pressed Got it.</div>
              </div>
              {runaway.map(({ m, e }) => (
                <div key={e.id} className="px-5 py-3.5 border-t border-[#F4F4F5] first:border-t-0">
                  <div className="flex items-baseline gap-2 flex-wrap mb-0.5">
                    {m ? <Link href={`/team/people/${m.id}?tab=time`} className="font-semibold hover:underline">{m.name}</Link> : <span className="font-semibold">Former team member</span>}
                    {e.ended_at && <span className="text-[12px] font-semibold px-2 py-0.5 rounded-md bg-[#DCFCE7] text-[#166534]">Clock-out set</span>}
                  </div>
                  <RunawayCard
                    entry={e}
                    side="manager"
                    jobName={(e.project_id && projectNames[e.project_id]) || SHOP_WORK_LABEL}
                    workerName={m?.name || 'them'}
                    editorId={user?.id ?? null}
                    onChanged={() => setRefresh((n) => n + 1)}
                  />
                </div>
              ))}
            </section>
          )}
          {outToday.length > 0 && (
            <section className={`${card} overflow-hidden`}>
              <h2 className="px-5 py-4 text-[16px] font-semibold border-b border-[#F4F4F5]">Out today</h2>
              {outToday.map((o) => {
                return (
                  <div key={o.id} className="flex items-center gap-3 px-5 py-3.5 border-t border-[#F4F4F5] first:border-t-0 flex-wrap">
                    <div className="flex-[1_1_200px] min-w-0">
                      <Link href={`/team/people/${o.id}`} className="font-semibold hover:underline">{o.name}</Link>
                      <div className="text-[13px] text-[#52525B] mt-0.5">
                        {o.req ? fmtRange(o.req) : 'Today'}{o.partHours ? ` · ${fmtH(o.partHours)} out` : ' · all day'}{o.req?.why ? ` · ${o.req.why}` : ''}
                      </div>
                    </div>
                    {/* One chip. A day added by hand on Setup has no request row — it shows its own label. */}
                    {o.req ? <TimeOffChip row={o.req} /> : <span className="text-[12px] font-semibold px-2 py-0.5 rounded-md bg-[#F4F4F5] text-[#52525B]">{o.label}</span>}
                  </div>
                )
              })}
            </section>
          )}

          {notIn.length > 0 && (
            <section className={`${card} overflow-hidden`}>
              <h2 className="px-5 py-4 text-[16px] font-semibold border-b border-[#F4F4F5]">Not clocked in</h2>
              {notIn.map((m) => (
                <div key={m.id} className="flex items-center gap-3 px-5 py-3.5 border-t border-[#F4F4F5] first:border-t-0 flex-wrap">
                  <div className="flex-[1_1_200px] min-w-0">
                    <Link href={`/team/people/${m.id}`} className="font-semibold hover:underline">{m.name}</Link>
                    <div className="text-[13px] text-[#52525B] mt-0.5">{wfhToday.has(m.id) ? 'Working from home today · nothing tracked yet' : 'Nothing tracked today'}</div>
                  </div>
                  <button onClick={() => callOut.open(m.id)} className={btnPlain}>Log time off / WFH</button>
                </div>
              ))}
            </section>
          )}

          <section className={`${card} overflow-hidden`}>
            <div className="flex justify-between items-baseline px-5 py-4 border-b border-[#F4F4F5]">
              <h2 className="text-[16px] font-semibold">On the clock now</h2>
              <span className="text-[13px] text-[#71717A]">{onClock.length} {onClock.length === 1 ? 'person' : 'people'}</span>
            </div>
            {onClock.length === 0 && <div className="px-5 py-5 text-[13px] text-[#71717A]">Nobody is clocked in right now.</div>}
            {onClock.map(({ m, e }) => (
              <div key={m.id} className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,2fr)_90px] gap-3 px-5 py-3 border-t border-[#F4F4F5] first:border-t-0 items-center">
                <Link href={`/team/people/${m.id}`} className="font-semibold truncate hover:underline">{m.name}</Link>
                <span className="text-[#52525B] truncate">{(e.project_id && projectNames[e.project_id]) || SHOP_WORK_LABEL}</span>
                <span className="font-mono text-[13px] text-[#166534] text-right">since {fmtTime(e.started_at)}</span>
              </div>
            ))}
          </section>

          <section className={`${card} overflow-hidden`}>
            <div className="flex justify-between items-baseline px-5 py-4 border-b border-[#F4F4F5] gap-2 flex-wrap">
              <h2 className="text-[16px] font-semibold">This week so far</h2>
              <Link href="/team/reports" className="text-[13px] font-medium text-[#1D4ED8] hover:underline">Open reports</Link>
            </div>
            {weekRows.map((m) => {
              const h = (weekMinutesByMember[m.id] || 0) / 60
              const day = new Date().getDay()
              const daysIn = Math.min(5, Math.max(1, day === 0 || day === 6 ? 5 : day))
              const expect = memberDailyHours(m, hrs) * daysIn
              const pct = expect > 0 ? Math.min(100, (h / expect) * 100) : 0
              return (
                <div key={m.id} className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,2fr)_120px] gap-3 px-5 py-2.5 border-t border-[#F4F4F5] first:border-t-0 items-center">
                  <Link href={`/team/people/${m.id}`} className="font-semibold truncate hover:underline">{m.name}</Link>
                  <div className="h-2 bg-[#F4F4F5] rounded-full overflow-hidden">
                    <div className="h-full rounded-full" style={{ width: `${pct}%`, background: pct < 50 ? '#EA580C' : '#2563EB' }} />
                  </div>
                  <span className="text-[13px] text-[#52525B] text-right">{fmtH(h)} of {fmtH(expect)}</span>
                </div>
              )
            })}
          </section>
        </div>

        <div className="flex-[1_1_380px] max-w-[460px] min-w-[300px] flex flex-col gap-4">
          <h2 className="text-[18px] font-bold">Needs you</h2>
          {ptoError && <div className="text-[13px] text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">{ptoError}</div>}

          {undecided.length > 0 && (
            <section className={`${card} p-4`}>
              <div className="font-semibold mb-2">Settle {undecided.length === 1 ? 'a call-out' : `${undecided.length} call-outs`}</div>
              {undecided.map((r) => {
                const m = team.find((x) => x.id === r.team_member_id)
                const bal = m && ptoPolicy ? computeBalance(m, ptoPolicy, ptoRequests, todayISO) : null
                return (
                  <div key={r.id} className="py-2.5 border-t border-[#F4F4F5] first:border-t-0">
                    <div className="text-[14px]">{nameOf(r.team_member_id)} · {fmtRange(r)}{r.hours ? ` · ${fmtH(Number(r.hours))}` : ''}{r.why ? ` · ${r.why.toLowerCase()}` : ''}</div>
                    <TimeOffChip row={r} className="mt-1" />
                    {bal && <div className="text-[13px] text-[#52525B] mt-0.5">Has {Math.round(bal.remaining * 10) / 10} PTO days left</div>}
                    <div className="flex gap-2 mt-2">
                      <button disabled={busy === r.id} onClick={() => void act(r.id, () => setTimeOffPay(r, 'pto'))} className={btnGreen}>Use PTO</button>
                      <button disabled={busy === r.id} onClick={() => void act(r.id, () => setTimeOffPay(r, 'unpaid'))} className={btnPlain}>Unpaid</button>
                    </div>
                  </div>
                )
              })}
            </section>
          )}

          {toAccountant.length > 0 && (
            <section className={`${card} p-4`}>
              <div className="font-semibold">Tell the accountant</div>
              <div className="text-[13px] text-[#52525B] mt-1 mb-2">Unpaid time off to take out of their hours</div>
              {toAccountant.map((r) => (
                <div key={r.id} className="flex items-center gap-2 py-2 border-t border-[#F4F4F5] text-[14px]">
                  <div className="flex-1 min-w-0">
                    <div>{nameOf(r.team_member_id)} · {fmtRange(r)}</div>
                    <div className="text-[13px] text-[#52525B]">{r.hours ? fmtH(Number(r.hours)) : 'all day'}{r.why ? ` · ${r.why.toLowerCase()}` : ''}</div>
                    <TimeOffChip row={r} className="mt-1" />
                  </div>
                  {/* This row only — the rest stay on the list. */}
                  <button disabled={busy === r.id || busy === 'acct'} onClick={() => void act(r.id, () => markAccountantSent([r.id]))} className={btnPlain} aria-label={`Mark ${nameOf(r.team_member_id)} ${fmtRange(r)} as sent`}>✓ Sent</button>
                </div>
              ))}
              <div className="flex gap-2 mt-3 flex-wrap items-center">
                <button onClick={() => void copyForAccountant()} className="h-9 px-3 rounded-lg bg-[#18181B] text-white text-[13px] font-semibold">{copied === 'ok' ? 'Copied ✓' : 'Copy for accountant'}</button>
                <button disabled={busy === 'acct'} onClick={() => void act('acct', () => markAccountantSent(toAccountant.map((r) => r.id)))} className={btnPlain}>Mark all sent</button>
              </div>
              <div className="text-[12px] text-[#71717A] mt-2">Copy, paste it to your accountant, then mark what you sent.</div>
              {copied === 'manual' && (
                <div className="mt-2">
                  <label htmlFor="acct-text" className="block text-[12px] text-[#92400E] mb-1">Your browser blocked the copy — select this and copy it:</label>
                  <textarea id="acct-text" readOnly value={acctText} rows={Math.min(12, acctText.split('\n').length + 1)} onFocus={(e) => e.currentTarget.select()} className="w-full border border-[#D4D4D8] rounded-lg p-2 text-[12px] font-mono" />
                </div>
              )}
            </section>
          )}

          {pendingPto.length > 0 && (
            <section className={`${card} p-4`}>
              <div className="font-semibold mb-1">Time-off requests · {pendingPto.length}</div>
              {pendingPto.map((r) => (
                <div key={r.id} className="py-2.5 border-t border-[#F4F4F5] first:border-t-0">
                  <div className="text-[14px]">{nameOf(r.team_member_id)} · {fmtRange(r)}{r.reason && r.reason !== 'PTO' ? ` · ${r.reason.toLowerCase()}` : ''}</div>
                  <TimeOffChip row={r} className="mt-1" />
                  {r.notes && <div className="text-[12px] text-[#71717A] truncate">{r.notes}</div>}
                  <div className="flex gap-2 mt-2 flex-wrap">
                    <button disabled={busy === r.id} onClick={() => approve(r, 'pto')} className={btnGreen}>Approve</button>
                    <button disabled={busy === r.id} onClick={() => approve(r, 'unpaid')} className={btnPlain}>Approve unpaid</button>
                    <button disabled={busy === r.id} onClick={() => void denyRequest(r)} className={btnPlain}>Deny</button>
                  </div>
                </div>
              ))}
            </section>
          )}

          {org?.id && (
            <CrewEdits
              orgId={org.id}
              nameByUserId={(id) => memberByUser.get(id)?.name || team.find((m) => m.user_id === id)?.name || 'Former team member'}
              projectNameById={projectNames}
              deptNameById={depts}
              onChanged={() => setRefresh((n) => n + 1)}
              refreshKey={refresh}
            />
          )}

          <UpcomingReviewsSection onOpen={(id) => router.push(`/team/people/${id}?tab=reviews`)} />

          {undecided.length === 0 && toAccountant.length === 0 && pendingPto.length === 0 && (
            <div className="text-[13px] text-[#71717A]">Nothing waiting on time off.</div>
          )}
        </div>
      </div>
    </div>
  )
}
