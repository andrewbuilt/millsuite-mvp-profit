'use client'

// /engineering — the engineering board (batch-2 item D). The board itself is
// components/engineering/EngBoard; this wires it to Supabase + the time clock.

import { useMemo } from 'react'
import { useAuth } from '@/lib/auth-context'
import PlanGate from '@/components/plan-gate'
import EngBoard, { type BoardApi } from '@/components/engineering/EngBoard'
import { loadEngBoard, assignProject, updateAssignment, unassignProject, setEngineeringDone, savePoolOrder } from '@/lib/eng-board'
import { clockIn, clockOut, isStillRunning, type TimeEntry } from '@/lib/worker-time'

export default function EngineeringPage() {
  const { user, org } = useAuth()
  const orgId = org?.id || null
  const api = useMemo<BoardApi | null>(() => {
    if (!orgId) return null
    return {
      load: (from, end) => loadEngBoard(orgId, from, end),
      assign: (projectId, memberId, priority, boardHours) => assignProject({ orgId, projectId, memberId, priority, boardHours }),
      update: (id, patch) => updateAssignment(id, patch),
      setDone: (assignmentId, projectId, done, trackedHours) =>
        setEngineeringDone({ orgId, assignmentId, projectId, done, trackedHours }),
      unassign: (id) => unassignProject(id),
      startTimer: async (userId, projectId, subprojectId, departmentId) => {
        await clockIn({ orgId, userId, projectId, subprojectId, departmentId })
      },
      // Already stopped on another device (phone at the router)? Then leave it —
      // stamping it again would stretch that entry to now.
      stopTimer: async (entry) => {
        if (await isStillRunning(entry.id)) await clockOut(entry as unknown as TimeEntry)
      },
      savePoolOrder: (ids) => savePoolOrder(orgId, ids),
      canTime: !!user,
    }
  }, [orgId, user])

  return (
    <PlanGate requires="schedule">
      {api ? <EngBoard api={api} meUserId={user?.id || null} /> : null}
    </PlanGate>
  )
}
