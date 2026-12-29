'use client'

// ============================================================================
// TeamShell — the Team section's header and tabs (2026-11-30 redesign)
// ============================================================================
//   Today · Reports · People · Setup · Former employees
// plus "+ Log time off / WFH", which any tab (or a person page) can open with
// useCallOut().open(memberId?).
// ============================================================================

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { createContext, useContext, useState } from 'react'
import CallOutModal from './CallOutModal'

const TABS = [
  { href: '/team', label: 'Today', exact: true },
  { href: '/team/reports', label: 'Reports' },
  { href: '/team/people', label: 'People' },
  { href: '/team/setup', label: 'Setup' },
  { href: '/team/former', label: 'Former employees' },
]

const CallOutCtx = createContext<{ open: (memberId?: string | null) => void }>({ open: () => {} })
export const useCallOut = () => useContext(CallOutCtx)

export default function TeamShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const [callOut, setCallOut] = useState<{ memberId: string | null } | null>(null)
  return (
    <CallOutCtx.Provider value={{ open: (memberId) => setCallOut({ memberId: memberId ?? null }) }}>
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 py-6 sm:py-8 text-[#18181B]">
        <div className="flex items-end justify-between gap-4 flex-wrap mb-4">
          <h1 className="text-[28px] font-bold tracking-tight">Team</h1>
          <button onClick={() => setCallOut({ memberId: null })}
            className="h-11 px-4 rounded-lg bg-[#18181B] text-white text-[14px] font-semibold hover:bg-black">
            + Log time off / WFH
          </button>
        </div>
        <nav className="flex gap-1 border-b border-[#E4E4E7] mb-6 overflow-x-auto">
          {TABS.map((t) => {
            const on = t.exact ? pathname === t.href : pathname === t.href || pathname.startsWith(t.href + '/')
            return (
              <Link key={t.href} href={t.href}
                className={`px-3.5 py-2.5 text-[14px] whitespace-nowrap -mb-px border-b-2 ${on ? 'border-[#18181B] font-semibold text-[#18181B]' : 'border-transparent text-[#52525B] hover:text-[#18181B]'}`}>
                {t.label}
              </Link>
            )
          })}
        </nav>
        {children}
      </div>
      {callOut && <CallOutModal memberId={callOut.memberId} onClose={() => setCallOut(null)} />}
    </CallOutCtx.Provider>
  )
}
