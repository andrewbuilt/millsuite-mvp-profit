// ============================================================================
// TimeOffChip — the ONE status a time-off row shows (2026-12-29)
// ============================================================================
// Words and colour both come from lib/pto rowStatus. Every Team surface draws
// this and nothing else for a row's state — no surface writes its own wording.
// ============================================================================

import { rowStatus, type PtoRequest, type RowStatus } from '@/lib/pto'

const TONE: Record<RowStatus['tone'], string> = {
  green: 'bg-[#DCFCE7] text-[#166534]',
  amber: 'bg-[#FEF3C7] text-[#854D0E]',
  orange: 'bg-[#FFEDD5] text-[#9A3412]',
  grey: 'bg-[#F4F4F5] text-[#52525B]',
  blue: 'bg-[#DBEAFE] text-[#1E40AF]',
  red: 'bg-[#FEE2E2] text-[#991B1B]',
}

export default function TimeOffChip({ row, className = '' }: { row: Pick<PtoRequest, 'status' | 'kind' | 'pay' | 'accountant_sent_at'>; className?: string }) {
  const s = rowStatus(row)
  return (
    <span className={`inline-block text-[12px] font-semibold px-2 py-0.5 rounded-md whitespace-nowrap ${TONE[s.tone]} ${className}`}>{s.label}</span>
  )
}
