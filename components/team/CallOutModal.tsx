'use client'

// ============================================================================
// CallOutModal — "Log time off / WFH" (2026-11-30 redesign; WFH 2026-12-29)
// ============================================================================
// Two kinds, picked at the top:
//   Called out        — last-minute or unpaid time off nobody requested ahead.
//                       Approved on the spot, comes off capacity right away.
//                       Paid: Use PTO · Unpaid (goes on "Tell the accountant")
//                       · Decide later.
//   Working from home — migration 145. They ARE working: paid as normal, no
//                       PTO spent, nothing off capacity, nothing to settle,
//                       never on the accountant list. Logged so Reports can
//                       show which days people work from home.
// ============================================================================

import { useEffect, useMemo, useState } from 'react'
import { X } from 'lucide-react'
import { CALL_OUT_WHY, computeBalance, logTimeOff } from '@/lib/pto'
import { isActiveMember } from '@/lib/team-lifecycle'
import { useTeamWorkspace } from './TeamWorkspace'

function localToday(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export default function CallOutModal({ memberId, onClose }: { memberId: string | null; onClose: () => void }) {
  const { org, user, team, billable, ptoRequests, ptoPolicy, reloadPto } = useTeamWorkspace()
  const people = useMemo(() => team.filter(isActiveMember).sort((a, b) => (a.name || '').localeCompare(b.name || '')), [team])
  const [who, setWho] = useState(memberId || '')
  const [kind, setKind] = useState<'call_out' | 'wfh'>('call_out')
  const wfh = kind === 'wfh'
  const [start, setStart] = useState(localToday())
  const [end, setEnd] = useState(localToday())
  const [partDay, setPartDay] = useState(false)
  const [hours, setHours] = useState('4')
  const [why, setWhy] = useState<string>('Sick')
  const [note, setNote] = useState('')
  const [pay, setPay] = useState<'pto' | 'unpaid' | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const member = people.find((m) => m.id === who) || null
  const balance = member && ptoPolicy ? computeBalance(member, ptoPolicy, ptoRequests, localToday()) : null

  async function save() {
    setErr(null)
    if (!org?.id || !user?.id) { setErr('Your login isn’t linked to a user record.'); return }
    if (!member) { setErr(wfh ? 'Pick who worked from home.' : 'Pick who called out.'); return }
    if (!start || !end || end < start) { setErr('Check the days — the last day can’t be before the first.'); return }
    const h = partDay ? Number(hours) : null
    if (partDay && !(h && h > 0)) { setErr(wfh ? 'How many hours were they at home?' : 'How many hours were they out?'); return }
    setBusy(true)
    try {
      await logTimeOff({
        orgId: org.id, member, startDate: start, endDate: end, hours: h, kind, why, notes: note,
        pay: wfh ? null : pay, loggedBy: user.id, orgHrsPerWeek: Number(billable?.hrs_per_week) || 40,
      })
      await reloadPto()
      onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'That didn’t save.')
      setBusy(false)
    }
  }

  const seg = (on: boolean) =>
    `h-10 rounded-lg text-[13px] font-semibold ${on ? 'bg-white text-[#18181B] shadow-sm' : 'text-[#52525B]'}`
  const payOptions: Array<{ v: 'pto' | 'unpaid' | null; label: string; sub: string }> = [
    { v: 'pto', label: 'Use PTO', sub: balance ? `${member?.name?.split(' ')[0] || 'They'} have ${Math.round(balance.remaining * 10) / 10} days left.` : 'Comes out of their PTO balance.' },
    { v: 'unpaid', label: 'Unpaid', sub: 'Goes on the “Tell the accountant” list.' },
    { v: null, label: 'Decide later', sub: 'Stays under “Needs you” on Today until someone picks.' },
  ]

  return (
    <div className="fixed inset-0 z-[90] flex items-start justify-center bg-black/40 px-4 py-10 overflow-y-auto">
      <button aria-label="Close" tabIndex={-1} onClick={onClose} className="absolute inset-0 w-full h-full cursor-default" />
      <div role="dialog" aria-label="Log time off / WFH" className="relative w-full max-w-[520px] bg-white rounded-2xl shadow-xl p-6 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[21px] font-bold text-[#18181B]">Log time off / WFH</h2>
            <p className="text-[13px] text-[#52525B] mt-1">{wfh ? 'They’re working, just not in the shop. Paid as normal — no PTO used, stays on the schedule.' : 'Time off nobody requested ahead. Takes them off the schedule.'}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="w-9 h-9 rounded-lg bg-[#F4F4F5] text-[#52525B] flex items-center justify-center"><X className="w-4 h-4" /></button>
        </div>

        <div>
          <div className="text-[13px] font-medium mb-1.5">What happened</div>
          <div className="grid grid-cols-2 gap-1 bg-[#F4F4F5] p-1 rounded-xl">
            <button onClick={() => setKind('call_out')} aria-pressed={!wfh} className={seg(!wfh)}>Called out</button>
            <button onClick={() => setKind('wfh')} aria-pressed={wfh} className={seg(wfh)}>Working from home</button>
          </div>
        </div>

        <div>
          <label htmlFor="co-who" className="block text-[13px] font-medium mb-1.5">Who</label>
          <select id="co-who" value={who} onChange={(e) => setWho(e.target.value)} className="w-full h-11 border border-[#D4D4D8] rounded-lg px-3 text-[14px] bg-white">
            <option value="">Pick a person</option>
            {people.map((m) => <option key={m.id} value={m.id}>{m.name || 'Unnamed'}</option>)}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="co-start" className="block text-[13px] font-medium mb-1.5">First day</label>
            <input id="co-start" type="date" value={start} onChange={(e) => { setStart(e.target.value); if (end < e.target.value) setEnd(e.target.value) }} className="w-full h-11 border border-[#D4D4D8] rounded-lg px-3 text-[14px]" />
          </div>
          <div>
            <label htmlFor="co-end" className="block text-[13px] font-medium mb-1.5">Last day</label>
            <input id="co-end" type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} className="w-full h-11 border border-[#D4D4D8] rounded-lg px-3 text-[14px]" />
          </div>
        </div>

        <div>
          <div className="text-[13px] font-medium mb-1.5">How long</div>
          <div className="grid grid-cols-2 gap-1 bg-[#F4F4F5] p-1 rounded-xl">
            <button onClick={() => setPartDay(false)} className={seg(!partDay)}>All day</button>
            <button onClick={() => setPartDay(true)} className={seg(partDay)}>Part of the day</button>
          </div>
          {partDay && (
            <div className="flex items-center gap-2 mt-2">
              <label htmlFor="co-h" className="text-[13px]">{wfh ? 'Hours at home each day' : 'Hours out each day'}</label>
              <input id="co-h" type="number" min={0.5} step={0.5} value={hours} onChange={(e) => setHours(e.target.value)} className="w-20 h-10 border border-[#D4D4D8] rounded-lg px-2 text-right text-[14px]" />
            </div>
          )}
        </div>

        <div>
          <div className="text-[13px] font-medium mb-1.5">{wfh ? 'Note' : 'Why'}</div>
          {!wfh && (
            <div className="flex flex-wrap gap-1.5">
              {CALL_OUT_WHY.map((w) => (
                <button key={w} onClick={() => setWhy(w)}
                  className={`h-9 px-3 rounded-full text-[13px] font-medium border ${why === w ? 'bg-[#18181B] text-white border-[#18181B]' : 'bg-white text-[#18181B] border-[#E4E4E7]'}`}>
                  {w}
                </button>
              ))}
            </div>
          )}
          <label htmlFor="co-note" className="sr-only">Note</label>
          <input id="co-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className="mt-2 w-full h-10 border border-[#D4D4D8] rounded-lg px-3 text-[14px]" />
        </div>

        {!wfh && <div>
          <div className="text-[13px] font-medium mb-1.5">How is it paid?</div>
          <div className="flex flex-col gap-1.5">
            {payOptions.map((o) => {
              const on = pay === o.v
              return (
                <button key={o.label} onClick={() => setPay(o.v)}
                  className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-left border ${on ? 'border-[#18181B]' : 'border-[#E4E4E7]'}`}>
                  <span className={`w-4 h-4 rounded-full flex-none ${on ? 'border-[5px] border-[#18181B]' : 'border-2 border-[#A1A1AA]'}`} />
                  <span><span className="block font-semibold text-[14px]">{o.label}</span><span className="block text-[12px] text-[#52525B] mt-0.5">{o.sub}</span></span>
                </button>
              )
            })}
          </div>
        </div>}

        {err && <div className="text-[13px] text-[#B91C1C]">{err}</div>}
        <div className="flex gap-2.5">
          <button disabled={busy} onClick={() => void save()} className="flex-1 h-11 rounded-xl bg-[#18181B] text-white font-semibold text-[15px] disabled:opacity-50">
            {busy ? 'Saving…' : wfh ? 'Save WFH' : 'Save call-out'}
          </button>
          <button onClick={onClose} className="h-11 px-4 rounded-xl border border-[#E4E4E7] bg-white font-medium">Cancel</button>
        </div>
      </div>
    </div>
  )
}
