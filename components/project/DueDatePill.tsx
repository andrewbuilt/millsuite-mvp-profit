'use client'

// ============================================================================
// DueDatePill — the internal due date (install done), next to the project name
// ============================================================================
// projects.due_date (141). Click to pick a date, × to clear. Saves straight
// to the project (zero-row guarded) and keeps its own state, like
// LeadSourcePill. Nothing else moves when it changes — capacity, the
// engineering board and the schedule only read it.
// ============================================================================

import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { errorText } from '@/lib/error-text'

function fmt(iso: string): string {
  const d = new Date(iso + 'T12:00:00')
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })
}
function todayISO(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export default function DueDatePill({ projectId, initial, done }: { projectId: string; initial: string | null; done?: boolean }) {
  const [date, setDate] = useState<string | null>(initial)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function save(next: string | null) {
    setEditing(false)
    if (next === date) return
    setBusy(true); setErr(null)
    const { data, error } = await supabase.from('projects').update({ due_date: next }).eq('id', projectId).select('id')
    setBusy(false)
    if (error) {
      setErr(String((error as { code?: string }).code) === '42703'
        ? 'Due dates need migration 141 on the database first.'
        : errorText(error, 'The due date didn’t save.'))
      return
    }
    if (!data?.length) { setErr('The database didn’t save the due date.'); return }
    setDate(next)
  }

  if (editing) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[14px] font-normal">
        <label htmlFor="due-date" className="text-[#6B7280]">Due</label>
        <input
          id="due-date"
          type="date"
          autoFocus
          defaultValue={date ?? ''}
          onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false) }}
          onBlur={(e) => void save(e.target.value || null)}
          className="h-8 px-2 border border-[#D1D5DB] rounded-md text-[14px] focus:outline-none focus:border-[#1E40AF]"
        />
      </span>
    )
  }

  const late = !!date && !done && date < todayISO()
  return (
    <span className="inline-flex items-center gap-1 font-normal">
      <button
        onClick={() => setEditing(true)}
        disabled={busy}
        title="Internal due date — install done. Click to change."
        className={`text-[14px] px-2.5 py-1 rounded-full transition-colors disabled:opacity-50 ${
          !date
            ? 'border border-dashed border-[#D1D5DB] text-[#9CA3AF] hover:text-[#2563EB] hover:border-[#2563EB]'
            : late
              ? 'bg-[#FEE2E2] text-[#991B1B] hover:bg-[#FECACA] font-medium'
              : 'bg-[#EFF6FF] text-[#1E40AF] hover:bg-[#DBEAFE] font-medium'
        }`}
      >
        {date ? `Due ${fmt(date)}` : '+ due date'}
      </button>
      {date && (
        <button onClick={() => void save(null)} disabled={busy} aria-label="Clear due date" title="Clear due date"
          className="w-6 h-6 rounded-full text-[#9CA3AF] hover:text-[#111] hover:bg-[#F3F4F6] text-[14px] leading-none opacity-0 group-hover:opacity-100 focus:opacity-100">×</button>
      )}
      {err && <span className="text-[12px] text-[#B91C1C] ml-1">{err}</span>}
    </span>
  )
}
