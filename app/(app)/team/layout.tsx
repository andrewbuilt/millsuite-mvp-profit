'use client'

// /team/* — the Team section (2026-11-30 redesign). One TeamWorkspaceProvider
// for every tab, so the roster, its autosave and the time-off reads are shared
// while moving between Today · Reports · People · Setup · Former employees.

import PlanGate from '@/components/plan-gate'
import { TeamWorkspaceProvider } from '@/components/team/TeamWorkspace'
import TeamShell from '@/components/team/TeamShell'

export default function TeamLayout({ children }: { children: React.ReactNode }) {
  return (
    <PlanGate requires="team">
      <TeamWorkspaceProvider>
        <TeamShell>{children}</TeamShell>
      </TeamWorkspaceProvider>
    </PlanGate>
  )
}
