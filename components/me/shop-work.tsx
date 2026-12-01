'use client'

// ============================================================================
// components/me/shop-work.tsx — the worker app's "Shop work" clock (140)
// ============================================================================
// Shop work is time that belongs to no project. Andrew's rules (STATE.md
// 2026-12-01):
//   · WORKER APP ONLY — there is no Shop work button on the desktop.
//   · NEVER AUTOMATIC, NEVER A DEFAULT. A deliberate tap, then a confirm,
//     every time — exactly as deliberate as picking a project.
//   · It is the SAME clock-in (lib/worker-time clockIn with no project), so
//     switching from a project timer closes that timer first, as always.
//   · While it runs it shows prominently, on every tab, with elapsed + Stop.
//
// Three pure views over props (no data access), for the same reason
// clockin-flow.tsx is built that way: the phone layout has to be LOOKED AT on
// a fixture (app/dev/me-clockin). The stateful piece is in app/(app)/me.
// ============================================================================

import { Hammer, Square } from 'lucide-react'
import { SHOP_WORK_LABEL } from '@/lib/shop-work'

/** The always-there header button. 44px tall — a shop-floor thumb target. */
export function ShopWorkButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="flex-shrink-0 inline-flex items-center gap-2 min-h-[44px] px-4 rounded-xl border border-[#D1D5DB] bg-white text-[14px] font-semibold text-[#111] active:bg-[#F3F4F6] disabled:opacity-60"
    >
      <Hammer className="w-4 h-4 text-[#6B7280]" />
      {SHOP_WORK_LABEL}
    </button>
  )
}

/** The confirm. Opaque backdrop, two big buttons, nothing pre-selected. */
export function ShopWorkConfirm({
  switchFromLabel,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  /** The timer this will close first ("Hunt · TV Wall"), or null. */
  switchFromLabel: string | null
  busy: boolean
  error: string | null
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="shop-work-title">
      <div className="w-full max-w-md rounded-2xl bg-white p-5">
        <div id="shop-work-title" className="text-lg font-semibold text-[#111]">Clock into Shop work</div>
        <p className="mt-1.5 text-sm text-[#6B7280]">
          For time that isn&apos;t on a project. It counts in your hours, not on any job.
        </p>
        {switchFromLabel && (
          <p className="mt-2 text-sm text-[#B45309]">This closes your {switchFromLabel} timer first.</p>
        )}
        {error && <p className="mt-2 text-sm text-[#B91C1C]">{error}</p>}
        <div className="mt-5 grid grid-cols-2 gap-2">
          <button
            onClick={onCancel}
            disabled={busy}
            className="min-h-[52px] rounded-2xl border border-[#E5E7EB] bg-white text-base font-semibold text-[#374151] disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={busy}
            className="min-h-[52px] rounded-2xl bg-[#2563EB] text-white text-base font-semibold disabled:opacity-60"
          >
            {busy ? 'Clocking in…' : 'Clock in'}
          </button>
        </div>
      </div>
    </div>
  )
}

/** The running shop-work clock: shown at the top of every tab until stopped. */
export function ShopWorkRunning({
  timerLabel,
  busy,
  onStop,
}: {
  timerLabel: string
  busy: boolean
  onStop: () => void
}) {
  return (
    <div className="mb-4 rounded-2xl bg-[#111] text-white p-4 flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="text-[11px] uppercase tracking-wider text-white/50 inline-flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-[#34D399] animate-pulse" />
          Clocked in
        </div>
        <div className="text-base font-semibold">{SHOP_WORK_LABEL}</div>
        <div className="text-3xl font-mono tabular-nums tracking-tight mt-0.5">{timerLabel}</div>
      </div>
      <button
        onClick={onStop}
        disabled={busy}
        className="flex-shrink-0 inline-flex items-center gap-2 min-h-[52px] px-5 rounded-2xl bg-white text-[#111] text-base font-semibold disabled:opacity-60"
      >
        <Square className="w-4 h-4 fill-current" /> Stop
      </button>
    </div>
  )
}
