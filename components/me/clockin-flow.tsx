'use client'

// ============================================================================
// components/me/clockin-flow.tsx — the /me clock-in redesign (Andrew's
// sketches, 2026-09-15): project select → subproject cards → timer modal.
// ============================================================================
// Three screens, all living inside the Today tab so the /me shell (header
// week bar + bottom tab nav) never changes around them:
//
//   1. ProjectSelectScreen — ONE list, project NAMES ONLY, big tap targets.
//   2. SubCardsScreen — the project's subprojects as large scrollable cards,
//      each with per-department used/total hour bars, red when over.
//   3. TimerSheet — the timer as a modal on an OPAQUE background (Andrew's
//      explicit callout: opaque, not translucent). The bottom tab bar stays
//      visible above it (footer z-40 > sheet z-30).
//
// Clock-ins through this flow TAG THE SUBPROJECT — the production fill bar
// and est-vs-actual read subproject_id, and untagged time was their blind
// spot (45dec92). "Other work" stays reachable as the no-subproject card at
// the bottom of screen 2.
//
// The three screens are PURE views over props, exported individually, for the
// same reason tabs.tsx exists at all: /me is the phone app, layout has to be
// LOOKED AT at 375px and 320px, and only a component with no data access can
// be mounted against fixtures (see app/dev/me-clockin). ClockInFlow at the
// bottom is the only stateful piece.
// ============================================================================

import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Play, Square } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { loadSubClockCards, type SubClockCard } from '@/lib/worker-clockin'
import { LABOR_DEPTS, LABOR_DEPT_LABEL, type LaborDept } from '@/lib/rate-book-seed'
import { fmtActualHours } from '@/lib/actual-hours'
import type { TimeEntry } from '@/lib/worker-time'
import { SHOP_WORK_LABEL, isShopEntry } from '@/lib/shop-work'

// ── Formatting ──────────────────────────────────────────────────────────────

/** Estimated hours are judgements, so they stay decimal ("87h", "12.5h") —
 *  the deliberate visual contrast with measured "2h 34m" (see fmtActualHours). */
function fmtEstHours(hours: number): string {
  const h = Math.round(hours * 10) / 10
  return `${Number.isInteger(h) ? h : h.toFixed(1)}h`
}

export function elapsedLabel(startedAt: string | null, now: number): string {
  const start = startedAt ? new Date(startedAt).getTime() : now
  const totalSec = Math.max(0, Math.floor((now - start) / 1000))
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

// ── Screen 1: project select ────────────────────────────────────────────────

export function ProjectSelectScreen({
  projects,
  activeLabel,
  shopRunning,
  onPick,
  onOpenTimer,
}: {
  projects: Array<{ id: string; name: string }>
  /** "Project · Sub" for the running entry, or null when clocked out. */
  activeLabel: string | null
  /** The running entry is Shop work (140). Its timer + Stop live at the top
   *  of /me, so this screen only says what picking a project will do. */
  shopRunning?: boolean
  onPick: (p: { id: string; name: string }) => void
  onOpenTimer: () => void
}) {
  return (
    <div className="space-y-4">
      {shopRunning ? (
        <div className="rounded-2xl border border-[#E5E7EB] bg-[#F9FAFB] p-4 text-center text-sm text-[#6B7280]">
          You&apos;re on {SHOP_WORK_LABEL}. Pick a project to switch.
        </div>
      ) : activeLabel ? (
        <button
          onClick={onOpenTimer}
          className="w-full rounded-2xl bg-[#111] text-white p-4 text-left flex items-center justify-between"
        >
          <div className="min-w-0">
            <div className="text-[11px] uppercase tracking-wider text-white/50">Clocked in</div>
            <div className="text-sm font-semibold truncate">{activeLabel}</div>
          </div>
          <span className="flex-shrink-0 ml-3 inline-flex items-center gap-1 text-xs font-semibold text-[#34D399]">
            <span className="w-1.5 h-1.5 rounded-full bg-[#34D399] animate-pulse" />
            Open timer
          </span>
        </button>
      ) : (
        <div className="rounded-2xl border border-[#E5E7EB] bg-[#F9FAFB] p-4 text-center text-sm text-[#6B7280]">
          Not clocked in. Pick a project to start.
        </div>
      )}

      <div>
        <div className="text-xs font-semibold text-[#6B7280] uppercase tracking-wide mb-2">
          Clock in on
        </div>
        {projects.length === 0 ? (
          <div className="text-xs text-[#9CA3AF] py-1">No active projects right now.</div>
        ) : (
          <div className="space-y-2">
            {/* Project NAMES ONLY — no client, no meta. Big targets ("larger
                so it's easy to select"): py-4 ≈ 56px tall rows. */}
            {projects.map((p) => (
              <button
                key={p.id}
                onClick={() => onPick(p)}
                className="w-full flex items-center justify-between rounded-xl border border-[#E5E7EB] bg-white px-4 py-4 text-left hover:border-[#D1D5DB] active:bg-[#F9FAFB]"
              >
                <span className="text-base font-medium text-[#111] truncate">{p.name}</span>
                <ChevronRight className="w-5 h-5 flex-shrink-0 ml-2 text-[#9CA3AF]" />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ── Screen 2: subproject cards ──────────────────────────────────────────────

function DeptBar({ dept, estHours, actualMinutes }: { dept: LaborDept; estHours: number; actualMinutes: number }) {
  const estMinutes = Math.round(estHours * 60)
  const over = actualMinutes > estMinutes
  const pct = estMinutes > 0 ? Math.min(100, (actualMinutes / estMinutes) * 100) : actualMinutes > 0 ? 100 : 0
  return (
    <div className="flex items-center gap-2">
      <span className="w-[64px] flex-shrink-0 text-[10.5px] font-medium text-[#6B7280] truncate">
        {LABOR_DEPT_LABEL[dept]}
      </span>
      <div className="flex-1 min-w-0 h-2 rounded-full bg-[#F3F4F6] overflow-hidden">
        <div
          className="h-full rounded-full"
          style={{ width: `${pct}%`, background: over ? '#DC2626' : '#2563EB' }}
        />
      </div>
      {/* "87/100": measured on the left of the slash, estimated on the right —
          the two formats differing (2h 34m vs 87h) is deliberate. */}
      <span
        className={`w-[92px] flex-shrink-0 text-right font-mono tabular-nums text-[10.5px] ${
          over ? 'text-[#DC2626] font-semibold' : 'text-[#6B7280]'
        }`}
      >
        {fmtActualHours(actualMinutes)} / {fmtEstHours(estHours)}
      </span>
    </div>
  )
}

/**
 * The flow's ONE back affordance — a full-width, thumb-height labeled bar.
 *
 * ⛔ It says WHERE IT GOES ("Projects", "Subprojects"), not just "<". The
 * first cut used two different small chevrons (a `<` here, an `X` on the
 * timer) and Andrew's live pass called them out: too small for a shop-floor
 * thumb, and an unlabeled `<` makes you guess what's behind it. 52px tall,
 * full width, same rounded-2xl card language as everything else in /me.
 */
function BackBar({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="w-full min-h-[52px] inline-flex items-center gap-2 rounded-2xl border border-[#E5E7EB] bg-white px-4 text-[15px] font-semibold text-[#374151] active:bg-[#F3F4F6]"
    >
      <ChevronLeft className="w-5 h-5 text-[#6B7280] flex-shrink-0" />
      {label}
    </button>
  )
}

export function SubCardsScreen({
  projectName,
  cards,
  loading,
  onBack,
  onPickSub,
  onOtherWork,
}: {
  projectName: string
  cards: SubClockCard[]
  loading: boolean
  onBack: () => void
  onPickSub: (c: SubClockCard) => void
  onOtherWork: () => void
}) {
  return (
    <div className="space-y-3">
      <BackBar label="Projects" onClick={onBack} />
      <div className="text-base font-semibold text-[#111] truncate px-1">{projectName}</div>

      {loading ? (
        <div className="rounded-2xl border border-[#E5E7EB] bg-white p-6 text-center text-sm text-[#9CA3AF]">
          Loading…
        </div>
      ) : (
        <>
          {cards.map((c) => {
            const rows = LABOR_DEPTS.filter(
              (d) => c.estHoursByDept[d] > 0 || c.actualMinutesByDept[d] > 0,
            )
            return (
              <button
                key={c.subprojectId}
                onClick={() => onPickSub(c)}
                className="w-full rounded-2xl border border-[#E5E7EB] bg-white p-4 text-left hover:border-[#D1D5DB] active:bg-[#F9FAFB]"
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[15px] font-semibold text-[#111] truncate">{c.name}</span>
                  <span className="flex-shrink-0 ml-2 inline-flex items-center gap-1 text-xs font-semibold text-[#2563EB]">
                    <Play className="w-3.5 h-3.5" /> Start
                  </span>
                </div>
                {rows.length === 0 ? (
                  <div className="text-[11px] text-[#9CA3AF]">No hours estimated yet</div>
                ) : (
                  <div className="space-y-1.5">
                    {rows.map((d) => (
                      <DeptBar
                        key={d}
                        dept={d}
                        estHours={c.estHoursByDept[d]}
                        actualMinutes={c.actualMinutesByDept[d]}
                      />
                    ))}
                  </div>
                )}
                {c.unmappedActualMinutes > 0 && (
                  <div className="mt-1.5 text-[10.5px] text-[#9CA3AF]">
                    + {fmtActualHours(c.unmappedActualMinutes)} in other departments
                  </div>
                )}
              </button>
            )
          })}
          {cards.length === 0 && (
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-6 text-center text-sm text-[#9CA3AF]">
              No subprojects on this job yet.
            </div>
          )}

          {/* Non-subproject time stays reachable — shop-floor hours that belong
              to no sub must not get stranded (or worse, mis-tagged). */}
          <button
            onClick={onOtherWork}
            className="w-full rounded-2xl border border-dashed border-[#D1D5DB] bg-[#F9FAFB] p-4 text-left"
          >
            <div className="text-[15px] font-semibold text-[#374151]">Other work</div>
            <div className="text-[11px] text-[#9CA3AF] mt-0.5">
              Time on this project that isn&apos;t one subproject
            </div>
          </button>
        </>
      )}
    </div>
  )
}

// ── Screen 3: the timer, as a modal on an OPAQUE background ─────────────────

export function TimerSheet({
  projectName,
  subName,
  running,
  timerLabel,
  busy,
  switchFromLabel,
  backLabel,
  onStart,
  onStop,
  onClose,
  deptOptions,
  deptId,
  onDeptChange,
}: {
  projectName: string
  subName: string | null
  running: boolean
  timerLabel: string
  busy: boolean
  /** When ANOTHER entry is running, what starting this one will close —
   *  the old flow said "it closes this one first" and so does this. */
  switchFromLabel?: string | null
  /** What the back bar names — "Subprojects" normally, "Projects" when the
   *  sheet was opened from the active-timer row on screen 1 (going back
   *  lands there, and a bar naming a screen you won't reach is worse than a
   *  chevron). */
  backLabel: string
  onStart: () => void
  onStop: () => void
  onClose: () => void
  /** Nov batch 2 #4 — a worker in 2+ depts (assembly + install) says which
   *  one this time is for. Omitted / one option → nothing renders. */
  deptOptions?: Array<{ id: string; name: string }>
  deptId?: string | null
  onDeptChange?: (id: string) => void
}) {
  const showDeptPick = !running && !!deptOptions && deptOptions.length > 1 && !!onDeptChange
  return (
    // z-30 keeps the bottom tab bar (z-40) visible and tappable above the
    // sheet — "same footer everywhere". bg is SOLID per the sketch callout.
    <div className="fixed inset-0 z-30 bg-[#F9FAFB] flex flex-col">
      <div className="max-w-md w-full mx-auto flex-1 flex flex-col px-4 pt-4 pb-28">
        {/* Going back never stops the clock — the caption under the button
            says so. Same BackBar as screen 2: one nav language. */}
        <BackBar label={backLabel} onClick={onClose} />

        <div className="flex-1 flex flex-col items-center justify-center text-center">
          <div className="text-[11px] uppercase tracking-wider text-[#9CA3AF] font-semibold">
            {running ? 'Clocked in' : 'Ready to start'}
          </div>
          <div className="mt-2 text-xl font-semibold text-[#111] leading-snug">{projectName}</div>
          <div className="mt-1 text-sm text-[#6B7280]">{subName || 'Other work'}</div>
          {showDeptPick && (
            <div className="mt-5 w-full">
              <div className="text-[11px] uppercase tracking-wider text-[#9CA3AF] font-semibold mb-2">
                Working in
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {deptOptions!.map((d) => (
                  <button
                    key={d.id}
                    onClick={() => onDeptChange!(d.id)}
                    className={`px-4 py-2.5 rounded-xl text-sm font-medium border transition-colors ${
                      deptId === d.id
                        ? 'bg-[#111] text-white border-[#111]'
                        : 'bg-white text-[#374151] border-[#E5E7EB]'
                    }`}
                  >
                    {d.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-8 text-6xl font-mono tabular-nums text-[#111] tracking-tight">
            {timerLabel}
          </div>

          <div className="mt-10 w-full">
            {running ? (
              <button
                disabled={busy}
                onClick={onStop}
                className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-[#111] text-white text-base font-semibold py-4 disabled:opacity-60"
              >
                <Square className="w-5 h-5" /> Clock out
              </button>
            ) : (
              <button
                disabled={busy}
                onClick={onStart}
                className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-[#2563EB] text-white text-base font-semibold py-4 disabled:opacity-60"
              >
                <Play className="w-5 h-5" /> Clock in
              </button>
            )}
          </div>
          {running ? (
            <div className="mt-3 text-[11px] text-[#9CA3AF]">
              Closing this keeps the clock running.
            </div>
          ) : switchFromLabel ? (
            <div className="mt-3 text-[11px] text-[#9CA3AF]">
              Clocking in closes your {switchFromLabel} timer first.
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}

// ── The stateful flow ───────────────────────────────────────────────────────

export function ClockInFlow({
  orgId,
  projects,
  active,
  now,
  myDeptIds,
  onClockIn,
  onClockOut,
}: {
  orgId: string
  projects: Array<{ id: string; name: string }>
  active: TimeEntry | null
  now: number
  /** The worker's dept assignments — a single dept tags the entry; with
   *  several, the worker picks one on the timer sheet (default: the first
   *  assigned). Nov batch 2 #4: they used to tag nothing. */
  myDeptIds: string[]
  onClockIn: (projectId: string, subprojectId: string | null, departmentId: string | null) => Promise<void>
  onClockOut: () => Promise<void>
}) {
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null)
  const [cards, setCards] = useState<SubClockCard[]>([])
  const [cardsLoading, setCardsLoading] = useState(false)
  const [timer, setTimer] = useState<{
    projectId: string
    projectName: string
    subprojectId: string | null
    subName: string | null
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [deptNames, setDeptNames] = useState<Record<string, string>>({})
  const [deptId, setDeptId] = useState<string | null>(myDeptIds[0] ?? null)
  const myDeptKey = myDeptIds.join(',')
  useEffect(() => {
    // Keep the pick valid if the roster changes under us.
    setDeptId((cur) => (cur && myDeptIds.includes(cur) ? cur : myDeptIds[0] ?? null))
    if (myDeptIds.length < 2) return
    let cancelled = false
    ;(async () => {
      const { data } = await supabase.from('departments').select('id, name').in('id', myDeptIds)
      if (!cancelled) setDeptNames(Object.fromEntries((data || []).map((d) => [d.id, d.name])))
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myDeptKey])
  // Assignment order, so "default = their first dept" holds; depts whose
  // name didn't load (deleted / inactive) aren't offered.
  const deptOptions = myDeptIds.filter((id) => deptNames[id]).map((id) => ({ id, name: deptNames[id] }))
  // Names for entries whose sub we didn't pick this session (e.g. a running
  // entry started before the page loaded).
  const [subNames, setSubNames] = useState<Record<string, string>>({})

  const projName = (id: string | null) => projects.find((p) => p.id === id)?.name || 'Job'

  useEffect(() => {
    if (!picked) return
    let cancelled = false
    setCardsLoading(true)
    ;(async () => {
      const data = await loadSubClockCards(orgId, picked.id)
      if (cancelled) return
      setCards(data)
      setSubNames((prev) => ({
        ...prev,
        ...Object.fromEntries(data.map((c) => [c.subprojectId, c.name])),
      }))
      setCardsLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [picked, orgId])

  // Resolve the running entry's sub name for the banner/timer if we don't
  // already know it.
  const activeSubId = active?.subproject_id ?? null
  useEffect(() => {
    if (!activeSubId || subNames[activeSubId]) return
    let cancelled = false
    ;(async () => {
      const { data } = await supabase.from('subprojects').select('name').eq('id', activeSubId).maybeSingle()
      if (!cancelled && data?.name) setSubNames((prev) => ({ ...prev, [activeSubId]: data.name }))
    })()
    return () => {
      cancelled = true
    }
  }, [activeSubId, subNames])

  const timerMatchesActive =
    !!active &&
    !!timer &&
    active.project_id === timer.projectId &&
    (active.subproject_id ?? null) === (timer.subprojectId ?? null)

  async function start() {
    if (!timer) return
    setBusy(true)
    try {
      // One dept → that dept. Several → the one picked on the sheet (falls
      // back to their first assigned when the names never loaded).
      const departmentId =
        myDeptIds.length === 1 ? myDeptIds[0] : deptId && myDeptIds.includes(deptId) ? deptId : myDeptIds[0] ?? null
      await onClockIn(timer.projectId, timer.subprojectId, timer.subprojectId ? departmentId : null)
    } finally {
      setBusy(false)
    }
  }

  async function stop() {
    setBusy(true)
    try {
      await onClockOut()
      setTimer(null)
      setPicked(null)
    } finally {
      setBusy(false)
    }
  }

  const shopRunning = !!active && isShopEntry(active)
  const activeLabel = shopRunning
    ? SHOP_WORK_LABEL
    : active
    ? `${projName(active.project_id)}${
        active.subproject_id ? ` · ${subNames[active.subproject_id] || 'Subproject'}` : ''
      }`
    : null

  return (
    <>
      {picked ? (
        <SubCardsScreen
          projectName={picked.name}
          cards={cards}
          loading={cardsLoading}
          onBack={() => setPicked(null)}
          onPickSub={(c) =>
            setTimer({
              projectId: picked.id,
              projectName: picked.name,
              subprojectId: c.subprojectId,
              subName: c.name,
            })
          }
          onOtherWork={() =>
            setTimer({ projectId: picked.id, projectName: picked.name, subprojectId: null, subName: null })
          }
        />
      ) : (
        <ProjectSelectScreen
          projects={projects}
          activeLabel={activeLabel}
          shopRunning={shopRunning}
          onPick={setPicked}
          onOpenTimer={() => {
            if (!active || !active.project_id) return
            setTimer({
              projectId: active.project_id,
              projectName: projName(active.project_id),
              subprojectId: active.subproject_id ?? null,
              subName: active.subproject_id ? subNames[active.subproject_id] || 'Subproject' : null,
            })
          }}
        />
      )}

      {timer && (
        <TimerSheet
          projectName={timer.projectName}
          subName={timer.subName}
          running={timerMatchesActive}
          timerLabel={timerMatchesActive ? elapsedLabel(active!.started_at, now) : '00:00:00'}
          busy={busy}
          switchFromLabel={active && !timerMatchesActive ? activeLabel : null}
          backLabel={picked ? 'Subprojects' : 'Projects'}
          onStart={start}
          onStop={stop}
          onClose={() => setTimer(null)}
          // Only subproject work is dept-tagged (unchanged rule), so only
          // that sheet asks.
          deptOptions={timer.subprojectId ? deptOptions : undefined}
          deptId={deptId}
          onDeptChange={setDeptId}
        />
      )}
    </>
  )
}
