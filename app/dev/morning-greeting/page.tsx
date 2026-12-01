'use client'

// ============================================================================
// /dev/morning-greeting — fixture for the worker app's morning message
// ============================================================================
// The real card (components/me/morning-greeting) over the real rule
// (lib/morning-greeting morningGreeting), on hand-built days. Each scenario is
// "today is X, here is what was tracked / who was off" — the message shown is
// whatever the production function returns for it, including "no message".
//
// "Review Friday's time" mounts the real HistoryTab narrowed to that day, the
// way /me does. (HistoryTab asks for the department list; signed out, that
// read comes back empty. Nothing is written.)
//
// Dev-only: production builds 404 it.
// ============================================================================

import { useState } from 'react'
import { notFound } from 'next/navigation'
import { MorningGreeting } from '@/components/me/morning-greeting'
import { HistoryTab } from '@/components/me/tabs'
import type { TimeEntry } from '@/lib/worker-time'
import { morningGreeting, type TimeOffLite } from '@/lib/morning-greeting'
import type { DayOverride } from '@/lib/team-reports'

const E = (day: string, start: string, minutes: number, project_id: string | null = 'p1') => {
  const s = new Date(`${day}T${start}:00`)
  return { started_at: s.toISOString(), ended_at: new Date(s.getTime() + minutes * 60000).toISOString(), duration_minutes: minutes, created_at: s.toISOString(), project_id }
}
const holiday = (day: string, reason: string): DayOverride => ({ override_date: day, team_member_id: null, department_id: null, hours_reduction: 8, is_full_day: true, reason })

interface Scenario { name: string; today: string; note: string; entries: ReturnType<typeof E>[]; overrides?: DayOverride[]; timeOff?: TimeOffLite[] }
// Fri Dec 4 · Sat 5 · Sun 6 · Mon Dec 7 · Tue Dec 8, 2026.
const SCENARIOS: Scenario[] = [
  { name: 'Fri 9h → Monday', today: '2026-12-07', note: 'Friday: 7h on a job + 2h Shop work. Opened Monday.', entries: [E('2026-12-04', '07:00', 420), E('2026-12-04', '14:30', 120, null)] },
  { name: 'Fri 6h → Monday', today: '2026-12-07', note: 'Friday: 4h on a job + 2h Shop work = 6h. Opened Monday.', entries: [E('2026-12-04', '07:00', 240), E('2026-12-04', '12:00', 120, null)] },
  { name: 'Mon 8.5h → Tuesday', today: '2026-12-08', note: 'Monday: 8.5h. Opened Tuesday — literally yesterday.', entries: [E('2026-12-07', '07:00', 510)] },
  {
    name: 'PTO Monday → Tuesday', today: '2026-12-08', note: 'Approved PTO on Monday (nothing tracked). Friday was 9h. Opened Tuesday — Monday is skipped, never scolded.',
    entries: [E('2026-12-04', '07:00', 540)],
    overrides: [{ override_date: '2026-12-07', team_member_id: 'm-austin', hours_reduction: 0, is_full_day: true, reason: 'PTO' }],
    timeOff: [{ team_member_id: 'm-austin', start_date: '2026-12-07', end_date: '2026-12-07', status: 'approved', hours: null }],
  },
  { name: 'Holiday Monday → Tuesday', today: '2026-12-08', note: 'Company holiday Monday. Friday was 5h. Opened Tuesday.', entries: [E('2026-12-04', '07:00', 300)], overrides: [holiday('2026-12-07', 'Shop closed')] },
  { name: 'Nothing tracked', today: '2026-12-08', note: 'A normal Monday with nothing tracked. Opened Tuesday.', entries: [] },
  {
    name: 'Two-week shutdown', today: '2026-12-21', note: 'Every weekday for two weeks back is a company holiday — no workday to talk about.', entries: [],
    overrides: Array.from({ length: 14 }, (_, i) => { const d = new Date(2026, 11, 20 - i, 12); return holiday(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, 'Shutdown') }),
  },
]

export default function MorningGreetingFixture() {
  if (process.env.NODE_ENV === 'production') notFound()
  const [i, setI] = useState(0)
  const [state, setState] = useState<'showing' | 'dismissed' | 'reviewing'>('showing')
  const sc = SCENARIOS[i]
  const greeting = morningGreeting({
    today: sc.today, firstName: 'Austin', memberId: 'm-austin', entries: sc.entries, overrides: sc.overrides || [], timeOff: sc.timeOff || [], dailyHours: 8,
    nowMs: new Date(`${sc.today}T07:05:00`).getTime(),
  })

  return (
    <div className="max-w-md mx-auto px-4 pt-6 pb-24 bg-white min-h-screen text-[#111]">
      <div className="mb-4 flex gap-2 flex-wrap text-xs">
        {SCENARIOS.map((s, n) => (
          <button key={s.name} onClick={() => { setI(n); setState('showing') }}
            className={`px-2 py-1 rounded border ${i === n ? 'bg-[#111] text-white border-[#111]' : 'border-[#E5E7EB] text-[#6B7280]'}`}>
            {s.name}
          </button>
        ))}
      </div>
      <p className="text-[12px] text-[#6B7280] mb-4" data-note>Today is {new Date(`${sc.today}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}. {sc.note}</p>

      <h1 className="text-xl font-semibold tracking-tight mb-3">Hi Austin</h1>
      {greeting && state === 'showing' && (
        <MorningGreeting greeting={greeting} onReview={() => setState('reviewing')} onDismiss={() => setState('dismissed')} />
      )}
      {greeting && state === 'reviewing' && (
        <HistoryTab
          entries={sc.entries
            .filter((e) => new Date(e.started_at).toDateString() === new Date(`${greeting.day}T12:00:00`).toDateString())
            .map((e, n) => ({ id: `e${n}`, org_id: 'o', user_id: 'u-austin', subproject_id: null, department_id: null, notes: null, ...e }) as TimeEntry)}
          onChanged={async () => {}}
          email={null}
          projects={[{ id: 'p1', name: 'Hunt - Pajot Millwork' }]}
          orgId="00000000-0000-0000-0000-000000000000"
          userId="u-austin"
          focusDay={{
            label: new Date(`${greeting.day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }),
            onShowAll: () => setState('dismissed'),
          }}
        />
      )}
      <div className="text-[12px] text-[#6B7280] mt-3" data-result>
        {!greeting ? 'No message (nothing to say).' : state === 'dismissed' ? 'Dismissed — gone for the rest of today.' : state === 'reviewing' ? `Opened History narrowed to ${greeting.day}.` : `kind: ${greeting.kind} · day: ${greeting.day} · hours: ${greeting.hours}`}
      </div>
    </div>
  )
}
