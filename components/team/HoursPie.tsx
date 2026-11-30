'use client'

// HoursPie — "Where the time went" (2026-11-30 team redesign). The whole ring
// is the available hours; each slice is a job; the grey rest is not tracked.
// Click a job (slice or legend row) to see its clock-ins.

export interface PieSlice {
  key: string
  label: string
  hours: number
}

export const PIE_COLORS = ['#2563EB', '#7C3AED', '#0891B2', '#EA580C', '#16A34A', '#BE185D', '#4F46E5', '#CA8A04']

function fmtH(n: number): string {
  const r = Math.round(n * 10) / 10
  return `${r}h`
}

export default function HoursPie({ available, slices, selected, onSelect, size = 220 }: {
  available: number
  slices: PieSlice[]
  selected?: string | null
  onSelect?: (key: string) => void
  size?: number
}) {
  const tracked = slices.reduce((s, x) => s + x.hours, 0)
  const ring = Math.max(available, tracked, 0.001)
  const C = 2 * Math.PI * 80
  let at = 0
  const notTracked = Math.max(0, available - tracked)
  return (
    <div className="flex gap-7 items-center flex-wrap">
      <div className="relative flex-none" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox="0 0 220 220" role="img" aria-label="Hours by job">
          <circle cx="110" cy="110" r="80" fill="none" stroke="#F4F4F5" strokeWidth={36} />
          {slices.map((s, i) => {
            const len = (s.hours / ring) * C
            const off = -at
            at += len
            return (
              <circle key={s.key} cx="110" cy="110" r="80" fill="none" transform="rotate(-90 110 110)"
                stroke={PIE_COLORS[i % PIE_COLORS.length]} strokeWidth={selected === s.key ? 44 : 36}
                strokeDasharray={`${len} ${C - len}`} strokeDashoffset={off}
                style={{ cursor: onSelect ? 'pointer' : 'default' }}
                onClick={() => onSelect?.(s.key)} />
            )
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
          <div className="text-[26px] font-bold">{fmtH(tracked)}</div>
          <div className="text-[12px] text-[#71717A]">of {fmtH(available)} tracked</div>
        </div>
      </div>
      <div className="flex-[1_1_220px] min-w-0 flex flex-col gap-1">
        {slices.length === 0 && <div className="text-[13px] text-[#71717A]">No time tracked in these dates.</div>}
        {slices.map((s, i) => (
          <button key={s.key} onClick={() => onSelect?.(s.key)}
            className={`flex items-center gap-2.5 min-h-[40px] px-2.5 rounded-lg text-left text-[14px] ${selected === s.key ? 'bg-[#F4F4F5]' : 'hover:bg-[#FAFAF9]'}`}>
            <span aria-hidden className="w-3 h-3 rounded-[3px] flex-none" style={{ background: PIE_COLORS[i % PIE_COLORS.length] }} />
            <span className="flex-1 truncate">{s.label}</span>
            <span className="font-semibold">{fmtH(s.hours)}</span>
          </button>
        ))}
        {available > 0 && (
          <div className="flex items-center gap-2.5 min-h-[40px] px-2.5 text-[14px] text-[#71717A]">
            <span aria-hidden className="w-3 h-3 rounded-[3px] flex-none bg-[#E4E4E7]" />
            <span className="flex-1">Not tracked</span>
            <span className="font-semibold">{fmtH(notTracked)}</span>
          </div>
        )}
      </div>
    </div>
  )
}
