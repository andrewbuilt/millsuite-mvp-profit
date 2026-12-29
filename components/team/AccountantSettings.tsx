'use client'

// AccountantSettings — Setup: who gets the "unpaid time off" email, and the
// pay period it's grouped by (migration 139: orgs.accountant_email,
// pay_period_anchor, pay_period_days). Saves on blur.

import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { errorText } from '@/lib/error-text'
import { payPeriodFor } from '@/lib/pto'
import { useTeamWorkspace } from './TeamWorkspace'

export default function AccountantSettings() {
  const { org } = useTeamWorkspace()
  const [ready, setReady] = useState<boolean | null>(null)
  const [email, setEmail] = useState('')
  const [anchor, setAnchor] = useState('')
  const [days, setDays] = useState('14')
  const [msg, setMsg] = useState<string | null>(null)

  useEffect(() => {
    if (!org?.id) return
    supabase.from('orgs').select('accountant_email, pay_period_anchor, pay_period_days').eq('id', org.id).maybeSingle().then(({ data, error }) => {
      if (error) { setReady(false); return }
      const o = (data || {}) as { accountant_email?: string | null; pay_period_anchor?: string | null; pay_period_days?: number | null }
      setEmail(o.accountant_email || ''); setAnchor(o.pay_period_anchor || ''); setDays(String(o.pay_period_days || 14)); setReady(true)
    })
  }, [org?.id])

  async function save(patch: Record<string, unknown>) {
    if (!org?.id) return
    setMsg(null)
    const { data, error } = await supabase.from('orgs').update(patch).eq('id', org.id).select('id')
    setMsg(error || !data?.length ? errorText(error, 'That didn’t save.') : 'Saved')
  }

  const today = new Date()
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const period = payPeriodFor(todayKey, anchor || null, Number(days) || 14)
  const input = 'h-10 border border-[#D4D4D8] rounded-lg px-2.5 text-[14px] bg-white'

  return (
    <div className="bg-white border border-[#E4E4E7] rounded-xl p-5">
      <h2 className="text-[14px] font-semibold">Accountant &amp; pay period</h2>
      <p className="text-[12px] text-[#71717A] mt-1 mb-3">Unpaid time off is listed on Today → “Tell the accountant”, grouped by pay period. You copy it and paste it to your accountant — nothing is sent from here.</p>
      {ready === false ? (
        <div className="text-[13px] text-[#92400E]">Needs migration 139 on this database.</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-3">
            <label htmlFor="acct-email" className="block text-[12px] text-[#52525B] mb-1">Accountant’s email (for your reference)</label>
            <input id="acct-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} onBlur={() => void save({ accountant_email: email.trim() || null })} placeholder="accountant@example.com" className={`${input} w-full`} />
          </div>
          <div>
            <label htmlFor="pp-anchor" className="block text-[12px] text-[#52525B] mb-1">A pay period starts on</label>
            <input id="pp-anchor" type="date" value={anchor} onChange={(e) => setAnchor(e.target.value)} onBlur={() => void save({ pay_period_anchor: anchor || null })} className={`${input} w-full`} />
          </div>
          <div>
            <label htmlFor="pp-days" className="block text-[12px] text-[#52525B] mb-1">Days in a pay period</label>
            <input id="pp-days" type="number" min={1} value={days} onChange={(e) => setDays(e.target.value)} onBlur={() => void save({ pay_period_days: Math.max(1, Math.round(Number(days) || 14)) })} className={`${input} w-full`} />
          </div>
          <div className="text-[12px] text-[#52525B] self-end pb-2.5">This period: {period.start} → {period.end}</div>
        </div>
      )}
      {msg && <div className="text-[12px] text-[#71717A] mt-2">{msg}</div>}
    </div>
  )
}
