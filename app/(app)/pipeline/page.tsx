'use client'

// /pipeline — one order for every sold job, a route per job, and the dates
// that follow (2026-12-02). The page is components/pipeline/PipelineBoard;
// this wires it to Supabase. Same plan gate as /engineering.

import { useMemo } from 'react'
import { useAuth } from '@/lib/auth-context'
import PlanGate from '@/components/plan-gate'
import PipelineBoard, { type PipelineApi } from '@/components/pipeline/PipelineBoard'
import { loadPipeline, saveOrder, saveSnapshot, setCrew, setDueDate, setJobCrew, setRoute } from '@/lib/pipeline'

export default function PipelinePage() {
  const { org } = useAuth()
  const orgId = org?.id || null
  const api = useMemo<PipelineApi | null>(() => {
    if (!orgId) return null
    return {
      load: () => loadPipeline(orgId),
      setRoute: (id, r) => setRoute(id, r),
      setDue: (id, due) => setDueDate(id, due),
      saveOrder: (order) => saveOrder(order),
      setCrew: (n) => setCrew(orgId, n),
      setJobCrew: (id, n) => setJobCrew(id, n),
      snapshot: (ready, backlog) => saveSnapshot(orgId, ready, backlog),
    }
  }, [orgId])

  return (
    <PlanGate requires="schedule">
      {api ? <PipelineBoard api={api} /> : null}
    </PlanGate>
  )
}
