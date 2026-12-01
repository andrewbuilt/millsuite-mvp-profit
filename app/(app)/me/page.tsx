'use client'

// ============================================================================
// /me — worker phone app (chunk D). Bottom-tab PWA: Today / Week / PTO /
// History. Clock-in/out/switch writes time_entries (running row = null
// ended_at); PTO requests reuse lib/pto; scheduled jobs come from the
// worker's dept allocations for the week.
// ============================================================================

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { useAuth } from '@/lib/auth-context'
import { MentionsStrip } from '@/components/project/MentionsStrip'
import MyReviews from '@/components/me/MyReviews'
import { TodayTab, WeekTab, PtoTab, HistoryTab, BottomTabs, type Tab } from '@/components/me/tabs'
import type { TeamMember } from '@/lib/shop-rate-setup'
import {
  loadMyMember,
  loadActiveEntry,
  loadEntriesInRange,
  loadRecentEntries,
  loadScheduledJobs,
  clockIn as apiClockIn,
  clockOut as apiClockOut,
  mondayOf,
  isoDate,
  type TimeEntry,
  type ScheduledJob,
} from '@/lib/worker-time'
import { weekBar } from '@/lib/time-filters'
import {
  loadPtoRequests,
  loadOrCreateDefaultPolicy,
  computeBalance,
  type PtoRequest,
  type PtoPolicy,
} from '@/lib/pto'
import { supabase } from '@/lib/supabase'
import { fmtActualHours } from '@/lib/actual-hours'
import { ShopWorkButton, ShopWorkConfirm, ShopWorkRunning } from '@/components/me/shop-work'
import { elapsedLabel } from '@/components/me/clockin-flow'
import { isShopEntry, jobLabel } from '@/lib/shop-work'
import RunawayCard from '@/components/team/RunawayCard'
import { loadRunawayRows } from '@/lib/runaway-ack'
import { loadEntries, loadOverrides, loadProjectNames } from '@/lib/team-data'
import { addDays, dailyHours, keyOf, parseKey, runawayAlert, type RunawayRow } from '@/lib/team-reports'
import { MorningGreeting } from '@/components/me/morning-greeting'
import {
  GREETING_LOOKBACK_DAYS, greetingSeen, greetingStampKey, morningGreeting, type Greeting,
} from '@/lib/morning-greeting'

// The four tab bodies live in components/me/tabs.tsx — see the note there for
// why they can't sit in this file. Tracked time renders through the shared
// fmtActualHours ("2h 34m").

export default function MePage() {
  const { user, org, loading, authUser } = useAuth()
  const [tab, setTab] = useState<Tab>('today')
  const [me, setMe] = useState<TeamMember | null>(null)
  const [active, setActive] = useState<TimeEntry | null>(null)
  const [todayEntries, setTodayEntries] = useState<TimeEntry[]>([])
  const [weekEntries, setWeekEntries] = useState<TimeEntry[]>([])
  const [recent, setRecent] = useState<TimeEntry[]>([])
  const [jobs, setJobs] = useState<ScheduledJob[]>([])
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([])
  const [ptoRequests, setPtoRequests] = useState<PtoRequest[]>([])
  const [ptoPolicy, setPtoPolicy] = useState<PtoPolicy | null>(null)
  // Clocks I left running, and fixed ones I haven't pressed Got it on (140).
  const [runaway, setRunaway] = useState<RunawayRow[]>([])
  const [runawayNames, setRunawayNames] = useState<Record<string, string>>({})
  const [ready, setReady] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const activeIdRef = useRef<string | null>(null)
  activeIdRef.current = active?.id ?? null

  const todayISO = useMemo(() => isoDate(new Date()), [])
  const weekStart = useMemo(() => mondayOf(new Date()), [])
  const weekDays = useMemo(
    () =>
      Array.from({ length: 5 }, (_, i) => {
        const d = new Date(weekStart)
        d.setDate(d.getDate() + i)
        return d
      }),
    [weekStart],
  )

  const orgId = org?.id
  const userId = user?.id

  const refresh = useCallback(async () => {
    if (!orgId || !userId) return
    // ⛔ THE FETCH RUNS MON..SUNDAY, THE VIEW RENDERS MON..FRI. The week tab
    // only draws `weekDays` (5), so the extra rows are harmless there — but
    // the hours banner has to count Saturday and Sunday work, or someone who
    // came in at the weekend sees their hours disappear from their own total.
    const weekEndISO = isoDate(new Date(weekStart.getTime() + 6 * 86400000))
    const [member, act, today, wk, rec, sched, ptoReqs] = await Promise.all([
      loadMyMember(orgId, userId),
      loadActiveEntry(userId),
      loadEntriesInRange(userId, todayISO, todayISO),
      loadEntriesInRange(userId, isoDate(weekStart), weekEndISO),
      loadRecentEntries(userId, 30),
      (async () => {
        const m = await loadMyMember(orgId, userId)
        const deptIds = m?.dept_assignments || []
        return loadScheduledJobs(deptIds, isoDate(weekStart), weekEndISO)
      })(),
      loadPtoRequests(orgId).catch(() => [] as PtoRequest[]),
    ])
    setMe(member)
    setActive(act)
    setTodayEntries(today)
    setWeekEntries(wk)
    setRecent(rec)
    setJobs(sched)
    setPtoRequests(ptoReqs)
    // Separate from the batch above so a failure here can't blank the page.
    try {
      const left = await loadRunawayRows(orgId, [userId])
      setRunaway(left)
      setRunawayNames(await loadProjectNames(left.map((e) => e.project_id)))
    } catch {
      setRunaway([])
    }
  }, [orgId, userId, todayISO, weekStart, weekDays])

  useEffect(() => {
    if (!orgId || !userId) return
    let cancelled = false
    ;(async () => {
      await refresh()
      const [{ data: projs }, policy] = await Promise.all([
        supabase
          .from('projects')
          .select('id, name')
          .eq('org_id', orgId)
          .in('stage', ['sold', 'production', 'installed'])
          .order('name'),
        loadOrCreateDefaultPolicy(orgId).catch(() => null),
      ])
      if (cancelled) return
      setProjects((projs || []) as Array<{ id: string; name: string }>)
      setPtoPolicy(policy)
      setReady(true)
    })()
    return () => {
      cancelled = true
    }
  }, [orgId, userId, refresh])

  // ⛔ STAY IN SYNC WITH OTHER DEVICES (October batch item 4). This page
  // used to load once and never look again, so a timer started on the
  // desktop never appeared on a phone that already had /me open. The open
  // time_entries row is the one truth — re-read it when the app comes back
  // to the foreground, and poll while it's on screen.
  useEffect(() => {
    if (!ready) return
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    // The poll reads ONLY the open row; the full refresh runs when it moved.
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible' || !userId) return
      void loadActiveEntry(userId).then((row) => {
        if ((row?.id ?? null) !== (activeIdRef.current ?? null)) void refresh()
      })
    }, 15000)
    return () => {
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
      clearInterval(t)
    }
  }, [ready, refresh, userId])

  // Tick the elapsed clock while a timer is running.
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])

  const balance = useMemo(
    () => (me ? computeBalance(me, ptoPolicy, ptoRequests, todayISO) : null),
    [me, ptoPolicy, ptoRequests, todayISO],
  )

  // One clock-in for the whole flow. The subproject tag is the point of the
  // redesign — entries land subproject-tagged so the production fill bar and
  // est-vs-actual can see them; departmentId comes through only when the
  // flow could name it unambiguously.
  async function clockInTarget(
    projectId: string,
    subprojectId: string | null,
    departmentId: string | null,
  ) {
    if (!orgId || !userId || !projectId) return
    await apiClockIn({ orgId, userId, projectId, subprojectId, departmentId })
    await refresh()
  }

  async function clockOut() {
    if (!active) return
    await apiClockOut(active)
    await refresh()
  }

  // ── Morning greeting ──
  // Worked out HERE, in the browser, from the device's local day — no cron.
  // Once the person dismisses it (or opens the review), a localStorage stamp
  // keeps it away for the rest of that day on this device. Any failure to
  // load = no message: better silent than wrong about someone's day.
  const [greeting, setGreeting] = useState<Greeting | null>(null)
  /** A day the History tab is narrowed to (the greeting's review link). */
  const [reviewDay, setReviewDay] = useState<string | null>(null)
  const [reviewEntries, setReviewEntries] = useState<TimeEntry[]>([])
  const meId = me?.id
  const meHours = me?.hours_per_week
  const meStart = me?.start_date
  const meFirst = (user?.name || me?.name || '').trim().split(/\s+/)[0] || 'there'
  useEffect(() => {
    if (!ready || !orgId || !userId || !meId) return
    const today = keyOf(new Date())
    let seen = false
    try { seen = greetingSeen(window.localStorage.getItem(greetingStampKey(userId)), today) } catch { /* private mode: just show it */ }
    if (seen) return
    let cancelled = false
    const from = addDays(today, -GREETING_LOOKBACK_DAYS)
    const to = addDays(today, -1)
    Promise.all([loadEntries(orgId, from, to, [userId]), loadOverrides(orgId, from, to)])
      .then(([entries, overrides]) => {
        if (cancelled) return
        setGreeting(morningGreeting({
          today, firstName: meFirst, memberId: meId, entries, overrides, timeOff: ptoRequests,
          dailyHours: dailyHours({ hours_per_week: meHours }), startDate: meStart,
        }))
      })
      .catch(() => {})
    return () => { cancelled = true }
    // ptoRequests is read once, at first load — the greeting isn't recomputed as the page polls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, orgId, userId, meId, meHours, meStart, meFirst])

  function dismissGreeting() {
    setGreeting(null)
    try { if (userId) window.localStorage.setItem(greetingStampKey(userId), keyOf(new Date())) } catch { /* fine */ }
  }

  // The review link: History, narrowed to that one day's entries.
  const loadReviewDay = useCallback(async (day: string) => {
    if (!userId) return
    setReviewEntries(await loadEntriesInRange(userId, day, day))
  }, [userId])
  function reviewGreetingDay() {
    if (!greeting) return
    const day = greeting.day
    setReviewDay(day)
    setTab('history')
    void loadReviewDay(day)
    dismissGreeting()
  }

  // ── Shop work (140) ──
  // ⛔ NEVER AUTOMATIC. The button only opens the confirm; the clock-in
  // happens on the confirm's own button. Same apiClockIn as a project (no
  // project id), so a running project timer is closed first, as always.
  const [shopConfirm, setShopConfirm] = useState(false)
  const [shopBusy, setShopBusy] = useState(false)
  const [shopError, setShopError] = useState<string | null>(null)
  const [activeSubName, setActiveSubName] = useState<string | null>(null)
  const shopRunning = !!active && isShopEntry(active)

  // What the confirm says it will close ("Hunt · TV Wall").
  const activeSubId = active?.subproject_id ?? null
  useEffect(() => {
    setActiveSubName(null)
    if (!activeSubId) return
    let cancelled = false
    void supabase.from('subprojects').select('name').eq('id', activeSubId).maybeSingle().then(({ data }) => {
      if (!cancelled && data?.name) setActiveSubName(data.name)
    })
    return () => {
      cancelled = true
    }
  }, [activeSubId])

  async function clockInShop() {
    if (!orgId || !userId) return
    setShopBusy(true)
    setShopError(null)
    try {
      await apiClockIn({ orgId, userId, projectId: null })
      setShopConfirm(false)
    } catch (e) {
      setShopError(e instanceof Error ? e.message : 'Could not clock in.')
    } finally {
      setShopBusy(false)
      await refresh()
    }
  }

  async function stopShop() {
    setShopBusy(true)
    try {
      await clockOut()
    } finally {
      setShopBusy(false)
    }
  }

  if (loading || !ready) {
    return (
      <div className="max-w-md mx-auto px-6 py-16 text-center text-[#9CA3AF] text-sm">Loading…</div>
    )
  }

  if (!me) {
    return (
      <div className="max-w-md mx-auto px-6 py-16 text-center">
        <p className="text-sm text-[#6B7280]">
          Your login isn&apos;t linked to a team member yet. Ask your shop owner to finish setting
          up your account on the Team page.
        </p>
      </div>
    )
  }

  const firstName = (user?.name || me.name || '').trim().split(/\s+/)[0] || 'there'

  return (
    <div className="max-w-md mx-auto px-4 pt-6 pb-24">
      {/* Shop work sits in the header so it's one tap from every tab (140).
          While it runs, the button gives way to the running clock below. */}
      <div className="flex items-center justify-between gap-3 mb-3">
        <h1 className="text-xl font-semibold tracking-tight truncate">Hi {firstName}</h1>
        {!shopRunning && (
          <ShopWorkButton
            onClick={() => {
              setShopError(null)
              setShopConfirm(true)
            }}
          />
        )}
      </div>

      {greeting && <MorningGreeting greeting={greeting} onReview={reviewGreetingDay} onDismiss={dismissGreeting} />}

      {/* ⛔ A CLOCK I LEFT RUNNING — the same red card my manager sees (140).
          It stays until BOTH of us have pressed Got it; setting the clock-out
          here doesn't clear theirs. Shown on every tab, above everything. */}
      {runaway.filter((e) => runawayAlert(e, now)).map((e) => (
        <div key={e.id} className="mb-4 rounded-2xl border border-[#FCA5A5] bg-[#FEF2F2] p-4">
          <div className="text-[15px] font-semibold text-[#991B1B] mb-1">
            {e.ended_at ? 'Your clock-out was set' : 'You left a clock running'}
          </div>
          <RunawayCard
            entry={e}
            side="worker"
            jobName={jobLabel(e.project_id, (id) => runawayNames[id] || projects.find((p) => p.id === id)?.name)}
            workerName={me.name || ''}
            editorId={userId ?? null}
            onChanged={() => void refresh()}
            nowMs={now}
          />
        </div>
      ))}

      {shopRunning && !runaway.some((e) => e.id === active!.id) && (
        <ShopWorkRunning timerLabel={elapsedLabel(active!.started_at, now)} busy={shopBusy} onStop={() => void stopShop()} />
      )}
      {shopConfirm && (
        <ShopWorkConfirm
          switchFromLabel={
            active && !shopRunning
              ? `${projects.find((p) => p.id === active.project_id)?.name || 'Job'}${activeSubName ? ` · ${activeSubName}` : ''}`
              : null
          }
          busy={shopBusy}
          error={shopError}
          onConfirm={() => void clockInShop()}
          onCancel={() => setShopConfirm(false)}
        />
      )}

      {/* Someone @'d you in a project note (125). Nothing at zero. */}
      <div className="mb-3 empty:hidden">
        <MentionsStrip />
      </div>

      {/* Your reviews, action items, notes and warnings (125) — everything a
          manager logs about you on /team. No blindsides. */}
      {orgId && <MyReviews orgId={orgId} memberId={me.id} />}

      <WeekHoursBar
        minutes={weekEntries.reduce((s, e) => s + (e.duration_minutes || 0), 0)}
        targetHours={Number(me.hours_per_week) > 0 ? Number(me.hours_per_week) : 40}
        liveMinutes={active && active.started_at ? Math.max(0, Math.floor((now - new Date(active.started_at).getTime()) / 60000)) : 0}
      />

      {tab === 'today' && (
        <TodayTab
          active={active}
          now={now}
          orgId={orgId!}
          myDeptIds={me.dept_assignments || []}
          projects={projects}
          todayEntries={todayEntries}
          onClockIn={clockInTarget}
          onClockOut={clockOut}
        />
      )}
      {tab === 'week' && (
        <WeekTab weekDays={weekDays} jobs={jobs} entries={weekEntries} ptoRequests={ptoRequests} meId={me.id} />
      )}
      {tab === 'pto' && (
        <PtoTab
          orgId={orgId!}
          meId={me.id}
          balance={balance}
          requests={ptoRequests.filter((r) => r.team_member_id === me.id)}
          onChanged={refresh}
        />
      )}
      {tab === 'history' && (
        <HistoryTab
          entries={reviewDay ? reviewEntries : recent}
          onChanged={async () => {
            await refresh()
            if (reviewDay) await loadReviewDay(reviewDay)
          }}
          focusDay={
            reviewDay
              ? {
                  label: parseKey(reviewDay).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }),
                  onShowAll: () => setReviewDay(null),
                }
              : null
          }
          email={authUser?.email ?? null}
          projects={projects}
          orgId={orgId!}
          userId={userId!}
        />
      )}

      <BottomTabs tab={tab} setTab={setTab} clockedIn={!!active} />
    </div>
  )
}

// ── Week hours banner ───────────────────────────────────────────────────────

/**
 * Hours logged this week against the member's own weekly hours.
 *
 * ⛔ PLAIN `hours_per_week`, NOT PTO-ADJUSTED (scoped explicitly). Capacity
 * already computes a PTO-aware week, and folding that in here would make the
 * bar move for reasons the person reading it didn't cause — a target that
 * shrinks because you booked a day off reads as the app losing your hours.
 * 40 is the fallback when the roster has no per-person figure, which is what
 * Andrew asked for ("vs 40 hours") without hardcoding it for everyone.
 *
 * ⚠️ COUNTS THE RUNNING CLOCK. `weekEntries` only has closed entries — an
 * open shift has no `duration_minutes` yet — so a worker four hours into the
 * day would watch the bar sit still all morning and conclude it was broken.
 * `liveMinutes` is the in-progress shift, recomputed from the page's `now`
 * tick, which is why this fills as time tracks.
 */
function WeekHoursBar({
  minutes,
  targetHours,
  liveMinutes,
}: {
  minutes: number
  targetHours: number
  liveMinutes: number
}) {
  // ⛔ THE MATH MOVED TO lib/time-filters. /team now shows this same bar on
  // every collapsed roster row, and two implementations of "am I at 100% this
  // week?" would eventually disagree about the same person on the same day.
  const { total, width, color } = weekBar(minutes, liveMinutes, targetHours)

  return (
    <div className="mb-4 rounded-xl border border-[#E5E7EB] bg-white px-3.5 py-3">
      <div className="flex items-baseline justify-between gap-2 mb-1.5">
        <span className="text-[11px] uppercase tracking-wider text-[#9CA3AF] font-semibold">
          This week
        </span>
        <span className="text-[12.5px] font-mono tabular-nums text-[#374151]">
          <strong className="text-[#111]">{fmtActualHours(total)}</strong>
          <span className="text-[#9CA3AF]"> of {targetHours}h</span>
        </span>
      </div>
      <div className="h-2 rounded-full bg-[#F3F4F6] overflow-hidden">
        <div
          className="h-full rounded-full transition-all"
          style={{ width: `${width}%`, background: color }}
        />
      </div>
      {liveMinutes > 0 && (
        <div className="mt-1 text-[10.5px] text-[#9CA3AF]">
          includes {fmtActualHours(liveMinutes)} still running
        </div>
      )}
    </div>
  )
}
