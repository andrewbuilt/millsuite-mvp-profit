'use client'

// ============================================================================
// /dev/pipeline — fixture harness for the Pipeline page (2026-12-02)
// ============================================================================
// Mounts the REAL components/pipeline/PipelineBoard on a BUILT-shaped fixture
// (dates relative to today) with an in-memory api: drag, routes, due dates
// and crew size all work and re-plan; nothing touches the database.
// Dev-only: production builds 404 it.
// ============================================================================

import { useMemo, useRef } from 'react'
import { notFound } from 'next/navigation'
import PipelineBoard, { type PipelineApi } from '@/components/pipeline/PipelineBoard'
import type { PipelineData } from '@/lib/pipeline'
import type { PipeJob } from '@/lib/pipeline-math'
import { dateKey, shiftWorkdays } from '@/lib/eng-board-math'

function fixture(): PipelineData {
  const today = dateKey(new Date())
  const due = (n: number) => shiftWorkdays(today, n)
  const job = (id: string, name: string, o: Partial<PipeJob>): PipeJob => ({
    id, name, clientName: null, stage: 'sold', due: null, route: 1, engBudget: 0, engTracked: 0,
    shopHours: 0, shopTracked: 0, installHours: 16, engDone: false, crew: null, ...o,
  })
  const jobs: PipeJob[] = [
    job('murtagh', 'Murtagh — kitchen', { engDone: true, shopHours: 120, shopTracked: 30, due: due(14), stage: 'production' }),
    job('killinger', 'Killinger Dining Table', { engDone: true, shopHours: 40, shopTracked: 0, due: due(9) }),
    job('chancey', 'Chancey — Stone dining table', { engDone: true, shopHours: 60, shopTracked: 52, due: due(4), stage: 'production' }),
    job('towers', 'Towers — reception desk', { route: 3, engBudget: 20, shopHours: 70, due: due(17) }),
    job('leonard', 'Leonard Lobby Bar', { engBudget: 38, engTracked: 6, shopHours: 140, installHours: 24, due: due(28) }),
    job('perry', 'Perry — Murphy bed wall', { engBudget: 30, shopHours: 90, due: due(33) }),
    job('batia', 'Batia — Westminster', { engBudget: 115, shopHours: 826, installHours: 80, due: due(28) }),
    job('korlin', 'Korlin built-ins', { engBudget: 24, shopHours: 80, due: due(43) }),
    job('kinser', 'Kinser', { engBudget: 90, engTracked: 12, shopHours: 320, installHours: 40, due: due(48) }),
    job('bonzer', 'Bonzer', { engBudget: 70, shopHours: 260, installHours: 32, due: due(58) }),
    job('oliveira', 'Oliveira', { engBudget: 26, shopHours: 85 }),
  ]
  return {
    jobs: Object.fromEntries(jobs.map((j) => [j.id, j])),
    ranks: Object.fromEntries(jobs.map((j, i) => [j.id, (i + 1) * 10])),
    engineers: [
      { id: 'hunter', name: 'Hunter', dailyHours: 8, fullDay: 8, outByDay: {} },
      { id: 'nicholas', name: 'Nicholas', dailyHours: 8, fullDay: 8, outByDay: { [shiftWorkdays(today, 3)]: 8 } },
      { id: 'trent', name: 'Trent', dailyHours: 2, fullDay: 8, outByDay: {} },
    ],
    pace: 1.3,
    paceJobs: 5,
    crew: 2,
    shopDailyHours: 40,
    snaps: [9, 8, 8, 6.5, 7, 5, 4].map((v, i) => ({
      snap_date: dateKey(new Date(Date.now() - (7 - i) * 7 * 86400000)),
      ready_days: v,
      backlog_weeks: [3.1, 3.4, 3.4, 3.9, 4.2, 4.6, 5.0][i],
    })),
    setupError: null,
    boardError: null,
  }
}

export default function DevPipeline() {
  if (process.env.NODE_ENV === 'production') notFound()
  const state = useRef<PipelineData | null>(null)
  const api = useMemo<PipelineApi>(() => {
    const s = () => (state.current ||= fixture())
    return {
      load: async () => JSON.parse(JSON.stringify(s())),
      setRoute: async (id, r) => { s().jobs[id].route = r },
      setDue: async (id, d) => { s().jobs[id].due = d },
      saveOrder: async (order) => { order.forEach((id, i) => { s().ranks[id] = (i + 1) * 10 }) },
      setCrew: async (n) => { s().crew = n },
      setJobCrew: async (id, n) => { s().jobs[id].crew = n },
      snapshot: async () => {},
    }
  }, [])
  return <PipelineBoard api={api} />
}
