'use client'

// ============================================================================
// TeamWorkspace — everything the Team pages share (2026-11-30 redesign)
// ============================================================================
// The old /team page was ONE 2,500-line component: state, loads, autosave and
// every handler, then the whole UI. The redesign splits the UI into tabs
// (Today · Reports · People · Setup · Former employees) and a page per person,
// but the data and the writes are the SAME ones — moved here verbatim so every
// hard-won fix in them (merged roster saves, the login bridge, the PTO approve
// error paths, comp stripped for non-owners) comes along untouched.
//
// The provider is mounted once in app/(app)/team/layout.tsx, so moving between
// tabs keeps one roster, one autosave and one set of reads.
// ============================================================================

import { SHOP_WORK_LABEL } from '@/lib/shop-work'
import { createContext, useContext } from 'react'
import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import PlanGate from '@/components/plan-gate'
import ReviewsAndNotes from '@/components/team/ReviewsAndNotes'
import UpcomingReviews from '@/components/team/UpcomingReviews'
import LifecycleControls from '@/components/team/LifecycleControls'
import { isActiveMember } from '@/lib/team-lifecycle'
import { errorText } from '@/lib/error-text'
import { fireDueReviewTasks } from '@/lib/employee-reviews'
import { useAutosave } from '@/hooks/use-autosave'
import { awaitPendingOrgWrites } from '@/lib/org-write'
import SaveStatus from '@/components/save-status'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/lib/auth-context'
import { announce } from '@/lib/tour-events'
import { useConfirm } from '@/components/confirm-dialog'
import { Trash2, ArrowRight, ChevronRight, Search, X } from 'lucide-react'
import { mondayOf, weekBar } from '@/lib/time-filters'
import { fmtActualHours } from '@/lib/actual-hours'
import Link from 'next/link'
import HolidaysAndPtoSection from '@/components/team/HolidaysAndPtoSection'
import {
  saveTeamMembersMerged,
  makeTeamMember,
  excludedCapacityDepts,
  loadTrackedDeptMinutes,
  memberMix,
  type TeamMember,
  type TrackedDeptMinutes,
  type OverheadInputs,
  type BillableHoursInputs,
} from '@/lib/shop-rate-setup'
import { loadProjectDeptHours } from '@/lib/project-hours'
import { mixLabel, mixSourceLabel, type DeptMix } from '@/lib/dept-mix'
import {
  loadPtoRequests,
  loadOrCreateDefaultPolicy,
  savePolicyRules,
  approvePtoRequest,
  denyPtoRequest,
  deletePtoRequest,
  createPtoRequest,
  computeBalance,
  type PtoRequest,
  type PtoReason,
  type PtoPolicy,
  type PtoBand,
} from '@/lib/pto'

export interface Department {
  id: string
  name: string
  color: string
  display_order: number
  hours_per_day: number
  /** 128 — false = management / non-production; off capacity. */
  counts_in_capacity?: boolean | null
}

export const DEPT_COLORS = ['#3B82F6', '#8B5CF6', '#10B981', '#F59E0B', '#EF4444', '#06B6D4', '#EC4899', '#6B7280']

function useTeamWorkspaceState() {
  const { org, user } = useAuth()
  const { confirm, alert: showAlert } = useConfirm()
  const [departments, setDepartments] = useState<Department[]>([])
  const [team, setTeam] = useState<TeamMember[]>([])
  const [ptoRequests, setPtoRequests] = useState<PtoRequest[]>([])
  const [ptoPolicy, setPtoPolicy] = useState<PtoPolicy | null>(null)
  // false once the PTO tables are confirmed missing (migration 062 not run
  // yet) so we hide the section instead of erroring the whole page.
  const [ptoReady, setPtoReady] = useState(true)
  const [overhead, setOverhead] = useState<OverheadInputs>({})
  const [billable, setBillable] = useState<BillableHoursInputs>({
    hrs_per_week: 40,
    weeks_per_year: 48,
    utilization_pct: 70,
  })
  const [loaded, setLoaded] = useState(false)
  // Owner-only: compensation figures. Server-authoritative (the /api/team/setup
  // route strips comp for non-owners) + a secure default of false.
  const [canSeeComp, setCanSeeComp] = useState(false)
  /** Roster collapse + search (team upgrade item 1). One row open at a time —
   *  the point is to stop the page being twenty stacked edit panes. */
  const [expandedMemberId, setExpandedMemberId] = useState<string | null>(null)
  const [showInactive, setShowInactive] = useState(false)
  const [rosterSearch, setRosterSearch] = useState('')
  /** Departments collapse (Andrew, 2026-09-15). Set up once, rarely touched. */
  const [deptsOpen, setDeptsOpen] = useState(false)
  /** Surfaced next to the buttons — see approveRequest for why this exists. */
  const [ptoError, setPtoError] = useState<string | null>(null)
  const [ptoBusy, setPtoBusy] = useState<string | null>(null)
  /** roster member id → minutes logged since Monday. Drives the collapsed
   *  week bar and the "tracked this week" link. */
  const [weekMinutesByMember, setWeekMinutesByMember] = useState<Record<string, number>>({})
  /** 11-06 item 3 — trailing 4 weeks of tracked minutes per member per dept:
   *  the LEARNED split /capacity + /schedule use, shown on each card. */
  const [deptMinutes, setDeptMinutes] = useState<TrackedDeptMinutes | null>(null)
  /** 11-06 item 1 — roster member id → the project their timer is running
   *  on (null name = a project this page can't name). Absent = not clocked in. */
  const [clockedIn, setClockedIn] = useState<Record<string, { project: string | null }>>({})
  // Item 5 — role assignment. `roles` maps users.id → owner|admin|member (the
  // same id team_members[].user_id holds). Only the owner may change them;
  // `/api/admin/users` enforces that regardless of what this UI offers.
  const [roles, setRoles] = useState<Record<string, string>>({})
  const [callerRole, setCallerRole] = useState<string>('member')
  const isOwner = callerRole === 'owner'
  // Does any roster row hold MY login? This is the exact question
  // `myAssigneeId` asks (TasksProvider), phrased the same way — login id →
  // roster row, never the reverse and never by name or email. False here and
  // "Mine" is everyone's, everywhere.
  const myLoginUnclaimed = !!user?.id && !team.some((m) => m.user_id === user.id)
  // Shop-rate extras (chunk C).

  const [newDeptName, setNewDeptName] = useState('')
  const [addingDept, setAddingDept] = useState(false)
  const [newMemberName, setNewMemberName] = useState('')
  const [newMemberComp, setNewMemberComp] = useState('')
  const [addingMember, setAddingMember] = useState(false)

  useEffect(() => {
    if (!org?.id) return
    let cancelled = false
    ;(async () => {
      // Let any org write started by the previous visit finish first —
      // otherwise this read beats the flush-on-leave and hands back the
      // pre-edit roster. See lib/org-write.
      await awaitPendingOrgWrites()
      // Load via the server route so comp is stripped server-side for
      // non-owners (never ships to their client).
      const {
        data: { session },
      } = await supabase.auth.getSession()
      const res = await fetch('/api/team/setup', {
        headers: { Authorization: `Bearer ${session?.access_token ?? ''}` },
        // The derived shop rate is computed from this payload, and comp +
        // overhead are edited over on Settings — a cached response would show
        // a stale rate after coming back here.
        cache: 'no-store',
      })
      const setup = await res.json()
      const { data: depts } = await supabase
        .from('departments')
        .select('*')
        .eq('org_id', org.id)
        .order('display_order')
      if (cancelled) return
      setTeam(setup.team || [])
      setOverhead(setup.overhead || {})
      setBillable(setup.billable)
      setCanSeeComp(!!setup.canSeeComp)
      setRoles(setup.roles || {})
      setCallerRole(setup.callerRole || 'member')
      setDepartments(depts || [])
      setLoaded(true)

      // Shop-rate snapshot history (chunk C). Table predates this (001).

      // PTO (chunk B). Guarded: if migration 062 hasn't run yet the tables
      // are missing — hide the section rather than erroring the page.
      try {
        const [reqs, policy] = await Promise.all([
          loadPtoRequests(org.id),
          loadOrCreateDefaultPolicy(org.id),
        ])
        if (cancelled) return
        setPtoRequests(reqs)
        setPtoPolicy(policy)
        setPtoReady(true)
      } catch (e) {
        if (!cancelled) setPtoReady(false)
        console.warn('PTO load skipped (migration 062 not run?)', e)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [org?.id])

  const todayISO = useMemo(() => new Date().toISOString().slice(0, 10), [])

  // Review "coming up" tasks (125) fire lazily — there's no scheduler. Never
  // throws; nothing on this page waits on it.
  useEffect(() => {
    if (org?.id) void fireDueReviewTasks(org.id)
  }, [org?.id])

  async function reloadPto() {
    if (!org?.id) return
    try {
      setPtoRequests(await loadPtoRequests(org.id))
    } catch (e) {
      console.warn('PTO reload', e)
    }
  }

  /**
   * ⛔ BOTH FAILURE PATHS USED TO BE SILENT, WHICH IS THE ACTUAL REPORTED BUG.
   * Kaylin: "the approve button doesn't work." It bailed without a word when
   * `user?.id` was missing, and swallowed every thrown error into
   * `console.error` — so a refused write, a missing session and a success all
   * looked identical from the outside: nothing happens.
   *
   * Now it says what went wrong, in the banner, where the button is.
   */
  async function approveRequest(req: PtoRequest) {
    setPtoError(null)
    if (!user?.id) {
      setPtoError('Your login isn’t linked to a user record, so the approval can’t be recorded.')
      return
    }
    const member = team.find((m) => m.id === req.team_member_id)
    if (!member) {
      // The roster is jsonb; a request can outlive the member it belongs to.
      setPtoError(
        'That request belongs to someone who is no longer on the roster — delete it instead.',
      )
      return
    }
    setPtoBusy(req.id)
    try {
      await approvePtoRequest(req, user.id, member, Number(billable?.hrs_per_week) || 40)
      await reloadPto()
    } catch (e) {
      console.error('approve PTO', e)
      setPtoError(errorText(e, 'Could not approve that request.'))
    } finally {
      setPtoBusy(null)
    }
  }

  async function denyRequest(req: PtoRequest) {
    setPtoError(null)
    if (!user?.id) {
      setPtoError('Your login isn’t linked to a user record, so the denial can’t be recorded.')
      return
    }
    setPtoBusy(req.id)
    try {
      await denyPtoRequest(req, user.id)
      await reloadPto()
    } catch (e) {
      console.error('deny PTO', e)
      setPtoError(errorText(e, 'Could not deny that request.'))
    } finally {
      setPtoBusy(null)
    }
  }

  async function removeRequest(req: PtoRequest) {
    const ok = await confirm({
      title: 'Delete request?',
      message: 'This removes the request and any capacity it blocked.',
      confirmLabel: 'Delete',
      variant: 'danger',
    })
    if (!ok) return
    try {
      await deletePtoRequest(req)
      await reloadPto()
    } catch (e) {
      console.error('delete PTO', e)
    }
  }

  async function updatePolicyBands(rules: PtoBand[]) {
    if (!ptoPolicy) return
    setPtoPolicy({ ...ptoPolicy, rules })
    try {
      await savePolicyRules(ptoPolicy.id, rules)
    } catch (e) {
      console.error('save policy', e)
    }
  }

  // Debounced persist of team_members on any change. OWNER-ONLY: for
  // non-owners `team` has comp stripped to 0, so persisting it would wipe
  // everyone's comp — never write it. (Non-owners also don't get the editable
  // roster, so there's nothing to save.)
  //
  // useAutosave, not a raw setTimeout: the old version cancelled the pending
  // save on unmount, so editing a field and navigating away inside 600ms threw
  // the edit away silently (fix list 2, item 1). This flushes on the way out
  // and exposes `teamSave.status` for the indicator next to the roster.
  const orgId = org?.id
  // Merged, not overwritten: /settings edits this same jsonb column, so a
  // whole-array write from either page reverts the other's edits. See
  // saveTeamMembersMerged.
  const persistTeam = useCallback(
    (next: TeamMember[], base: TeamMember[] | null) =>
      saveTeamMembersMerged(orgId!, base, next),
    [orgId],
  )
  const teamSave = useAutosave(team, persistTeam, {
    // Managers edit the roster too (087). Their payload carries annual_comp
    // 0 — the API strips it — but the three-way merge only writes fields that
    // CHANGED against their own baseline, so untouched salaries are never
    // touched, and saveTeamMembersMerged strips comp on the way out regardless.
    enabled: !!orgId && loaded,
    label: 'team save',
  })

  /**
   * This week's tracked minutes per ROSTER member.
   *
   * ⛔ TWO ID SPACES, AND THE BRIDGE IS `team_members[].user_id`.
   * `time_entries.user_id` is a LOGIN id (`users.id`); the roster is keyed by
   * its own member id. Keying this map by the login id would leave every bar
   * at zero for everyone — and a bar that reads 0h looks like "this person did
   * nothing", not like "the app can't match them".
   *
   * ⚠️ `mondayOf` is LOCAL. `toISOString().slice(0,10)` is the UTC day and
   * rolls at 8pm Eastern, which would push Monday-evening work into the
   * previous week's bar.
   */
  useEffect(() => {
    if (!orgId || !loaded) return
    let cancelled = false
    void (async () => {
      const weekStart = mondayOf(new Date())
      const { data } = await supabase
        .from('time_entries')
        .select('user_id, duration_minutes, started_at')
        .eq('org_id', orgId)
        .gte('started_at', weekStart.toISOString())
      if (cancelled) return
      const byLogin: Record<string, number> = {}
      for (const e of (data || []) as Array<{ user_id: string | null; duration_minutes: number | null }>) {
        if (!e.user_id) continue
        byLogin[e.user_id] = (byLogin[e.user_id] || 0) + (Number(e.duration_minutes) || 0)
      }
      const byMember: Record<string, number> = {}
      for (const m of team) {
        if (m.user_id && byLogin[m.user_id]) byMember[m.id] = byLogin[m.user_id]
      }
      setWeekMinutesByMember(byMember)
    })()
    return () => {
      cancelled = true
    }
    // `team` is intentionally a dependency: a member linked to a login mid-
    // session should get their bar without a reload.
  }, [orgId, loaded, team])

  // Logins on the roster, as a stable key — the reads below re-run when
  // someone gets linked, not on every keystroke in the editor.
  const loginKey = useMemo(
    () => team.map((m) => `${m.id}:${m.user_id || ''}`).sort().join(','),
    [team],
  )

  // 11-06 item 3 — the tracked minutes behind the learned split.
  useEffect(() => {
    if (!orgId || !loaded) return
    let cancelled = false
    loadTrackedDeptMinutes(orgId, team)
      .then((m) => { if (!cancelled) setDeptMinutes(m) })
      .catch((e) => console.warn('learned dept split: tracked read failed', e))
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, loaded, loginKey])

  // 11-06 item 1 — WHO'S CLOCKED IN. An open time entry (ended_at null) on a
  // roster member's login = a green dot + "on {project}". Same read the
  // engineering board does; re-read on focus / tab-visible and every 30s
  // while visible, the timers' pattern (/time, /me).
  useEffect(() => {
    if (!orgId || !loaded) return
    let alive = true
    const memberByUser = new Map(team.filter((m) => m.user_id).map((m) => [m.user_id!, m.id]))
    const read = async () => {
      if (memberByUser.size === 0) return setClockedIn({})
      const { data } = await supabase
        .from('time_entries')
        .select('user_id, project_id, started_at')
        .eq('org_id', orgId)
        .in('user_id', [...memberByUser.keys()])
        .is('ended_at', null)
      const open = (data || []) as Array<{ user_id: string; project_id: string | null; started_at: string | null }>
      const ids = [...new Set(open.map((e) => e.project_id).filter(Boolean))] as string[]
      const names = new Map<string, string>()
      if (ids.length) {
        const { data: projs } = await supabase.from('projects').select('id, name').in('id', ids)
        for (const p of (projs || []) as Array<{ id: string; name: string }>) names.set(p.id, p.name)
      }
      if (!alive) return
      const next: Record<string, { project: string | null }> = {}
      for (const e of open) {
        const mid = memberByUser.get(e.user_id)
        if (mid) next[mid] = { project: e.project_id ? names.get(e.project_id) || null : SHOP_WORK_LABEL }
      }
      setClockedIn(next)
    }
    void read()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void read()
    }
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void read()
    }, 30000)
    return () => {
      alive = false
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
      clearInterval(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, loaded, loginKey])

  const excludedDepts = useMemo(() => excludedCapacityDepts(departments), [departments])
  const deptName = useCallback((id: string) => departments.find((d) => d.id === id)?.name || 'Dept', [departments])

  /** ⛔ ALWAYS OPEN WHILE THERE ARE NO DEPARTMENTS. Capacity and the schedule
   *  both read dept assignments, so a new shop hiding the empty list behind a
   *  chevron hides the thing that makes them work — and the "add your first
   *  department" prompt can't prompt from inside a collapsed section. */
  const deptsShown = deptsOpen || departments.length === 0

  /** Requests still waiting on a decision, oldest first — the banner queue. */
  const pendingPto = useMemo(
    () =>
      ptoRequests
        .filter((r) => r.status === 'pending')
        .sort((a, b) => (a.start_date || '').localeCompare(b.start_date || '')),
    [ptoRequests],
  )

  /** Roster filtered for DISPLAY ONLY — see the note at the search box. */
  // ⛔ INACTIVE PEOPLE LEAVE THE LIST, NOT THE ROSTER (Nov batch 2 B). They
  // sort to the bottom behind "Show inactive"; a search still finds them so
  // they can be reactivated. Display only — writes go through the full team.
  const inactiveCount = team.filter((m) => !isActiveMember(m)).length
  const visibleTeam = useMemo(() => {
    const q = rosterSearch.trim().toLowerCase()
    const ordered = [...team.filter(isActiveMember), ...team.filter((m) => !isActiveMember(m))]
    // The open editor's row stays rendered (its modal lives in it), so
    // deactivating someone doesn't yank the modal away mid-read.
    if (!q) return showInactive ? ordered : ordered.filter((m) => isActiveMember(m) || m.id === expandedMemberId)
    return ordered.filter((m) => {
      const deptNames = (m.dept_assignments || [])
        .map((id) => departments.find((d) => d.id === id)?.name || '')
        .join(' ')
      return `${m.name} ${m.title || ''} ${deptNames}`.toLowerCase().includes(q)
    })
  }, [team, rosterSearch, departments, showInactive, expandedMemberId])

  // ⛔ THE MARGIN-ALERT QUERY MOVED TO /reports WITH THE CARD (item 2). It
  // loaded every active project plus its dept hours — N parallel calls — on
  // every /team render, and after the relocation nothing on this page read the
  // result. A dead query that still costs a page load is the kind of thing
  // that survives for a year because it isn't visible.

  // ── Departments CRUD ──

  async function addDepartment() {
    if (!newDeptName.trim() || !org?.id) return
    // Colour + order come from what's ALREADY there, not from the count.
    // Counting breaks the moment a department is deleted (the length goes
    // back down and the next add reuses a colour and an order that are still
    // in use) — which is how Built ended up with four cyan depts all at
    // display_order 5.
    const used = new Set(departments.map((d) => d.color))
    const color =
      DEPT_COLORS.find((c) => !used.has(c)) ??
      DEPT_COLORS[departments.length % DEPT_COLORS.length]
    const displayOrder =
      departments.reduce((max, d) => Math.max(max, Number(d.display_order) || 0), 0) + 1
    const { data, error } = await supabase
      .from('departments')
      .insert({
        org_id: org.id,
        name: newDeptName.trim(),
        color,
        display_order: displayOrder,
      })
      .select()
      .single()
    if (error || !data) {
      console.warn('add department', error)
      await showAlert({
        title: 'Could not add the department',
        message: error?.message || 'The department was not created. Try again.',
      })
      return
    }
    setDepartments((prev) => [...prev, data as Department])
    setNewDeptName('')
    setAddingDept(false)
  }

  async function setDeptCounts(id: string, counts: boolean) {
    const { data, error } = await supabase
      .from('departments')
      .update({ counts_in_capacity: counts })
      .eq('id', id)
      .select('id')
    if (error || !data?.length) {
      await showAlert({
        title: 'Couldn’t change that',
        message: error?.message?.includes('counts_in_capacity') ? 'Run migration 128 first.' : error?.message || 'The database refused the change.',
      })
      return
    }
    setDepartments((prev) => prev.map((d) => (d.id === id ? { ...d, counts_in_capacity: counts } : d)))
  }

  async function deleteDepartment(id: string) {
    const dept = departments.find((d) => d.id === id)
    const ok = await confirm({
      title: 'Delete department?',
      message: `${dept?.name ?? 'This department'} will be removed. Members assigned to it stay on the team but lose this dept tag.`,
      confirmLabel: 'Delete',
      variant: 'danger',
    })
    if (!ok) return
    await supabase.from('departments').delete().eq('id', id)
    setDepartments((prev) => prev.filter((d) => d.id !== id))
    // Drop this dept from any team member's assignments so the schedule
    // capacity calc + UI stay consistent with the deleted dept.
    setTeam((prev) =>
      prev.map((m) => ({
        ...m,
        dept_assignments: (m.dept_assignments || []).filter((d) => d !== id),
      })),
    )
  }

  // ── Team CRUD (orgs.team_members jsonb) ──

  function addMember() {
    if (!newMemberName.trim()) return
    const comp = parseFloat(newMemberComp) || 0
    setTeam((prev) => [
      ...prev,
      makeTeamMember(newMemberName.trim(), comp, true),
    ])
    setNewMemberName('')
    setNewMemberComp('')
    setAddingMember(false)
    // The member exists in the roster from here; persistence rides the
    // autosave (which flushes on unmount, so the row can't be lost). Fired
    // here rather than after the save because this is the moment the guide's
    // instruction is actually done.
    announce('ms:team-member-added')
  }

  function patchMember(id: string, patch: Partial<TeamMember>) {
    setTeam((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)))
  }

  // ── Lifecycle (Nov batch 2 B) — see lib/team-lifecycle.ts ──
  //
  // Deactivate is the only way out for anyone with history; Delete exists
  // only for a zero-history, login-less row (LifecycleControls decides which
  // to offer). Neither touches the `users` row: the old delete removed it from
  // the browser and orphaned the person's time entries and tasks.

  async function setLoginDisabled(member: TeamMember, disabled: boolean): Promise<string | null> {
    if (!member.user_id || member.user_id === user?.id) return null
    try {
      await callAdminUsers({ action: 'set_login_disabled', user_id: member.user_id, disabled })
      return null
    } catch (e) {
      return e instanceof Error ? e.message : 'The login could not be changed.'
    }
  }

  async function deactivateMember(member: TeamMember) {
    const ok = await confirm({
      title: `Deactivate ${member.name || 'this person'}?`,
      message:
        'They come off every picker, capacity, task assignees and PTO, and can’t sign in. Everything they did — time, tasks, reviews — stays on the books under their name. You can reactivate them any time.',
      confirmLabel: 'Deactivate',
      variant: 'danger',
    })
    if (!ok) return
    patchMember(member.id, { active: false })
    const err = await setLoginDisabled(member, true)
    if (err) {
      await showAlert({
        title: 'Deactivated — but their login still works',
        message: `${err} They’re off the roster; ask the owner to turn off the login.`,
      })
    }
  }

  async function reactivateMember(member: TeamMember) {
    patchMember(member.id, { active: true })
    const err = await setLoginDisabled(member, false)
    if (err) {
      await showAlert({ title: 'Reactivated — login still off', message: err })
    }
  }

  async function deleteMember(member: TeamMember) {
    const ok = await confirm({
      title: 'Delete this row?',
      message: `${member.name || 'This row'} has no history and no login, so it’s removed for good — for a typo or a duplicate add.`,
      confirmLabel: 'Delete',
      variant: 'danger',
    })
    if (!ok) return
    setExpandedMemberId(null)
    setTeam((prev) => prev.filter((m) => m.id !== member.id))
  }

  // Department toggle now writes to team_members.dept_assignments (jsonb).
  // Single source of truth: the schedule's capacity calc reads from the
  // same jsonb column, so a toggle here changes both the dept chip on
  // /team and the dept's hours/wk on /schedule. department_members rows
  // aren't touched by this toggle — that table stays for time-tracking
  // surfaces that key off users.id.
  function toggleDeptMember(member: TeamMember, deptId: string) {
    const has = (member.dept_assignments || []).includes(deptId)
    const next = has
      ? (member.dept_assignments || []).filter((d) => d !== deptId)
      : [...(member.dept_assignments || []), deptId]
    patchMember(member.id, { dept_assignments: next })
  }

  function getMembersForDept(deptId: string): TeamMember[] {
    // Active only — the dept cards' "N people" is current headcount.
    return team.filter((m) => isActiveMember(m) && (m.dept_assignments || []).includes(deptId))
  }

  // ⛔ THE PROMOTE-RATE PATH MOVED TO /reports WITH THE LADDER. It lived here
  // because the ladder did; once that left, this was a money write with no
  // button attached. `reports/page.tsx#promoteRate` is the one that runs now,
  // and it snapshots the same inputs.

  // ── Accounts (chunk A2) — the one explicit bridge to a login ──
  async function callAdminUsers(body: Record<string, unknown>) {
    const {
      data: { session },
    } = await supabase.auth.getSession()
    const res = await fetch('/api/admin/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session?.access_token ?? ''}`,
      },
      body: JSON.stringify(body),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.message || json.error || 'Request failed')
    return json as Record<string, string>
  }

  // Immediate persist (account actions are important enough not to wait on
  // the 600ms debounce). Writes the user_id bridge onto team_members.
  // Errors PROPAGATE — the login/unlink flows show them; swallowing here used
  // to leave a login whose user_id never made it onto the roster.
  // Merged like every other roster write: `team` is the pre-change roster, so
  // only the user_id this action touched is applied on top of server truth.
  async function persistTeamNow(next: TeamMember[]) {
    const base = team
    setTeam(next)
    if (org?.id) await saveTeamMembersMerged(org.id, base, next)
  }

  async function createLogin(
    member: TeamMember,
    email: string,
    password: string,
    role: 'admin' | 'member',
  ) {
    const json = await callAdminUsers({
      action: 'create_login',
      // The server refuses a second login for this person (lib/login-dupes)
      // — it needs to know WHICH roster row this is for.
      member_id: member.id,
      email,
      name: member.name,
      password,
      role,
    })
    if (json.user_id) setRoles((prev) => ({ ...prev, [json.user_id]: json.role || role }))
    const next = team.map((m) =>
      m.id === member.id ? { ...m, user_id: json.user_id, email: json.email } : m,
    )
    await persistTeamNow(next)
    // After the roster write lands — the login exists AND is bridged.
    announce('ms:worker-login-created')
  }

  /**
   * Point a roster row at a login that ALREADY EXISTS.
   *
   * ⛔ The missing half of the bridge. `createLogin` mints a NEW account, so
   * the commonest case had no path at all: the OWNER, who signs up first and
   * builds the roster afterwards. Their roster row stayed unlinked forever,
   * and `myAssigneeId` (login → roster row) stayed null — so "Mine" in the
   * task system silently meant "everyone" for them, everywhere.
   */
  async function linkLogin(member: TeamMember, userId: string) {
    const json = await callAdminUsers({ action: 'link_login', user_id: userId, member_id: member.id })
    if (json.user_id) {
      setRoles((prev) => ({ ...prev, [json.user_id]: json.role || 'member' }))
    }
    const next = team.map((m) =>
      m.id === member.id
        ? { ...m, user_id: json.user_id, email: json.email || m.email }
        : m,
    )
    await persistTeamNow(next)
  }

  /** Org logins, for the link picker. Service-role only: the browser can read
   *  just its OWN users row (`users_select_self`, 084). */
  async function listLogins() {
    const json = (await callAdminUsers({ action: 'list_logins' })) as unknown as {
      logins?: Array<{ id: string; name: string | null; email: string | null; role: string | null }>
    }
    return json.logins || []
  }

  async function resetPassword(member: TeamMember, password: string) {
    if (!member.user_id) return
    await callAdminUsers({ action: 'reset_password', user_id: member.user_id, password })
  }

  /**
   * Change the address a login signs in with (STATE 2026-12-01). The API moves
   * the auth account and the users row together and refuses a taken address;
   * this confirms first, then mirrors the new address onto the roster row.
   * Returns false when the confirm was declined.
   */
  async function changeEmail(member: TeamMember, email: string): Promise<boolean> {
    if (!member.user_id) return false
    const who = member.name || 'This person'
    const ok = await confirm({
      title: `Change ${member.name ? `${member.name}'s` : 'this'} email?`,
      message: `${who} will sign in as ${email} from now on. The old email stops working right away; the password stays the same.`,
      confirmLabel: 'Change email',
    })
    if (!ok) return false
    const json = await callAdminUsers({ action: 'change_email', user_id: member.user_id, email })
    const next = team.map((m) => (m.id === member.id ? { ...m, email: json.email || email } : m))
    await persistTeamNow(next)
    return true
  }

  async function removeLogin(member: TeamMember) {
    if (!member.user_id) return
    // ⛔ THIS DELETES THE ACCOUNT. The API's `unlink` action calls
    // auth.admin.deleteUser and drops the users row — it is not a detach. The
    // old copy ("will lose access to the worker app") read like a permissions
    // change, which is a bad thing to be wrong about next to a red button.
    // To point a row at a different login, use Change login instead.
    const ok = await confirm({
      title: 'Delete this login?',
      message: `${member.name || 'This member'}'s account is deleted for good — the email can't sign in again and the password is gone. Their roster entry, hours and time entries stay. If you only need to point this row at a different account, cancel and use "Change login".`,
      confirmLabel: 'Delete login',
      variant: 'danger',
    })
    if (!ok) return
    await callAdminUsers({ action: 'unlink', user_id: member.user_id })
    setRoles((prev) => {
      const next = { ...prev }
      delete next[member.user_id as string]
      return next
    })
    const next = team.map((m) => (m.id === member.id ? { ...m, user_id: null } : m))
    await persistTeamNow(next)
  }

  // Item 5 — promote to manager / demote to worker. Owner-only; the route
  // re-checks, so this is convenience, not the guard.
  async function setMemberRole(member: TeamMember, role: 'admin' | 'member') {
    if (!member.user_id) return
    const ok = await confirm(
      role === 'admin'
        ? {
            title: `Make ${member.name || 'this person'} a manager?`,
            message:
              'Managers see everything in the app except Settings — projects, estimates, invoices, the rate book and the schedule. They will NOT see compensation or the shop rate. The change takes effect the next time they sign in. You can switch them back any time.',
            confirmLabel: 'Make manager',
          }
        : {
            title: `Make ${member.name || 'this person'} a worker?`,
            message:
              'They will lose access to everything except the time app on their next sign-in. Their login, hours and history all stay.',
            confirmLabel: 'Make worker',
            variant: 'danger' as const,
          },
    )
    if (!ok) return
    await callAdminUsers({ action: 'set_role', user_id: member.user_id, role })
    setRoles((prev) => ({ ...prev, [member.user_id as string]: role }))
  }

  return {
    org,
    user,
    confirm,
    showAlert,
    departments,
    setDepartments,
    team,
    setTeam,
    ptoRequests,
    setPtoRequests,
    ptoPolicy,
    setPtoPolicy,
    ptoReady,
    setPtoReady,
    overhead,
    setOverhead,
    billable,
    setBillable,
    loaded,
    setLoaded,
    canSeeComp,
    setCanSeeComp,
    expandedMemberId,
    setExpandedMemberId,
    showInactive,
    setShowInactive,
    rosterSearch,
    setRosterSearch,
    deptsOpen,
    setDeptsOpen,
    ptoError,
    setPtoError,
    ptoBusy,
    setPtoBusy,
    weekMinutesByMember,
    setWeekMinutesByMember,
    deptMinutes,
    setDeptMinutes,
    clockedIn,
    setClockedIn,
    roles,
    setRoles,
    callerRole,
    setCallerRole,
    isOwner,
    myLoginUnclaimed,
    newDeptName,
    setNewDeptName,
    addingDept,
    setAddingDept,
    newMemberName,
    setNewMemberName,
    newMemberComp,
    setNewMemberComp,
    addingMember,
    setAddingMember,
    todayISO,
    reloadPto,
    approveRequest,
    denyRequest,
    removeRequest,
    updatePolicyBands,
    orgId,
    persistTeam,
    teamSave,
    loginKey,
    excludedDepts,
    deptName,
    deptsShown,
    pendingPto,
    inactiveCount,
    visibleTeam,
    addDepartment,
    setDeptCounts,
    deleteDepartment,
    addMember,
    patchMember,
    setLoginDisabled,
    deactivateMember,
    reactivateMember,
    deleteMember,
    toggleDeptMember,
    getMembersForDept,
    callAdminUsers,
    persistTeamNow,
    createLogin,
    linkLogin,
    listLogins,
    resetPassword,
    changeEmail,
    removeLogin,
    setMemberRole,
  }
}

export type TeamWorkspace = ReturnType<typeof useTeamWorkspaceState>

const Ctx = createContext<TeamWorkspace | null>(null)

/** The shared Team data + writes. Only inside <TeamWorkspaceProvider>. */
export function useTeamWorkspace(): TeamWorkspace {
  const ws = useContext(Ctx)
  if (!ws) throw new Error('useTeamWorkspace outside TeamWorkspaceProvider')
  return ws
}

export function TeamWorkspaceProvider({ children }: { children: React.ReactNode }) {
  const ws = useTeamWorkspaceState()
  if (!ws.loaded) {
    return (
      <div className="max-w-6xl mx-auto px-6 py-16 text-center text-[#9CA3AF] text-sm">
        Loading...
      </div>
    )
  }
  return <Ctx.Provider value={ws}>{children}</Ctx.Provider>
}
