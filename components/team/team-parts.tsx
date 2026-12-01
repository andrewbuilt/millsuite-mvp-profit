'use client'

// ============================================================================
// team-parts — the Team page's smaller pieces, moved verbatim from the old
// app/(app)/team/page.tsx in the 2026-11-30 redesign: the PTO balance line and
// time-off section, the policy editor, field input, login/access controls and
// the capacity-split editor.
// ============================================================================

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import PlanGate from '@/components/plan-gate'
import ReviewsAndNotes from '@/components/team/ReviewsAndNotes'
import UpcomingReviews from '@/components/team/UpcomingReviews'
import LifecycleControls from '@/components/team/LifecycleControls'
import { isActiveMember } from '@/lib/team-lifecycle'
import { errorText } from '@/lib/error-text'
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

// Compact per-member PTO balance line + mini bar.
export function PtoBalanceLine({
  balance,
  flush,
}: {
  balance: { allowed: number; used: number; pending: number; remaining: number }
  /** Drop the divider + top margin — the caller already drew one. Without
   *  this the grouped activity block gets two rules stacked on each other. */
  flush?: boolean
}) {
  const pct = balance.allowed > 0 ? Math.min(100, (balance.used / balance.allowed) * 100) : 0
  return (
    <div className={flush ? '' : 'mt-3 pt-3 border-t border-[#F3F4F6]'}>
      <div className="flex items-center justify-between text-[11px] text-[#6B7280] mb-1">
        <span>Time off</span>
        <span className="font-mono tabular-nums">
          {balance.used}/{balance.allowed} days
          {balance.pending > 0 && (
            <span className="text-[#B45309]"> · {balance.pending} pending</span>
          )}
        </span>
      </div>
      <div className="h-1.5 bg-[#E5E7EB] rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full ${balance.used > balance.allowed ? 'bg-[#DC2626]' : 'bg-[#10B981]'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

// PTO section — pending queue (approve/deny) + the tenure-band policy editor.
export function PtoSection({
  orgId,
  myMember,
  onRequested,
  requests,
  policy,
  team,
  todayISO,
  onApprove,
  onDeny,
  onDelete,
  onSaveBands,
}: {
  orgId: string | null
  myMember: TeamMember | undefined
  onRequested: () => Promise<void>
  requests: PtoRequest[]
  policy: PtoPolicy | null
  team: TeamMember[]
  todayISO: string
  onApprove: (r: PtoRequest) => void
  onDeny: (r: PtoRequest) => void
  onDelete: (r: PtoRequest) => void
  onSaveBands: (rules: PtoBand[]) => void
}) {
  const nameById = useMemo(() => {
    const m: Record<string, string> = {}
    for (const t of team) m[t.id] = t.name || 'Team member'
    return m
  }, [team])

  const pending = requests.filter((r) => r.status === 'pending')
  const recent = requests.filter((r) => r.status !== 'pending').slice(0, 8)
  const fmt = (iso: string) =>
    new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const range = (r: PtoRequest) =>
    r.start_date === r.end_date ? fmt(r.start_date) : `${fmt(r.start_date)} – ${fmt(r.end_date)}`

  return (
    <div className="mt-8 pt-6 border-t border-[#E5E7EB]">
      <h2 className="text-sm font-semibold text-[#111] mb-3">Time off</h2>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Requests */}
        <div>
          {orgId && <RequestMyTimeOff orgId={orgId} myMember={myMember} onRequested={onRequested} />}
          <div className="text-xs font-semibold text-[#6B7280] uppercase tracking-wide mb-2">
            Pending ({pending.length})
          </div>
          {pending.length === 0 ? (
            <div className="text-xs text-[#9CA3AF] py-2">No requests waiting.</div>
          ) : (
            <div className="space-y-2">
              {pending.map((r) => (
                <div
                  key={r.id}
                  className="bg-white border border-[#E5E7EB] rounded-xl p-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[#111] truncate">
                      {nameById[r.team_member_id] || 'Team member'}
                    </div>
                    <div className="text-[11px] text-[#6B7280]">
                      {range(r)} · {r.reason}
                      {r.notes ? ` · ${r.notes}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button
                      onClick={() => onApprove(r)}
                      className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] hover:bg-[#D1FAE5]"
                    >
                      Approve
                    </button>
                    <button
                      onClick={() => onDeny(r)}
                      className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-[#FEF2F2] text-[#991B1B] border border-[#FECACA] hover:bg-[#FEE2E2]"
                    >
                      Deny
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {recent.length > 0 && (
            <>
              <div className="text-xs font-semibold text-[#6B7280] uppercase tracking-wide mt-4 mb-2">
                Recent
              </div>
              <div className="space-y-1">
                {recent.map((r) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between text-[11px] text-[#6B7280] px-1"
                  >
                    <span className="truncate">
                      {nameById[r.team_member_id] || 'Team member'} · {range(r)}
                    </span>
                    <span className="flex items-center gap-2 flex-shrink-0">
                      <span
                        className={
                          r.status === 'approved' ? 'text-[#065F46]' : 'text-[#991B1B]'
                        }
                      >
                        {r.status}
                      </span>
                      <button
                        onClick={() => onDelete(r)}
                        className="text-[#D1D5DB] hover:text-[#DC2626]"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Policy editor */}
        <div>
          <div className="text-xs font-semibold text-[#6B7280] uppercase tracking-wide mb-2">
            Policy — days per year by tenure
          </div>
          {policy ? (
            <PolicyEditor policy={policy} todayISO={todayISO} onSaveBands={onSaveBands} />
          ) : (
            <div className="text-xs text-[#9CA3AF]">No policy loaded.</div>
          )}
        </div>
      </div>
    </div>
  )
}

// Managers request their OWN time off here (2026-10-21) — before this only
// /me could, and managers never see /me. "Yourself" = the roster row holding
// this login (same login → roster rule as `myLoginUnclaimed`, never by name).
// Same `createPtoRequest` path as /me, so it lands in the same queue, fires
// the same PTO-coordinator auto-task, and subtracts from capacity on approval.
// Self-approval stays possible on purpose: small-shop trust, same as the
// shared sheet this replaced.
export function RequestMyTimeOff({
  orgId,
  myMember,
  onRequested,
}: {
  orgId: string
  myMember: TeamMember | undefined
  onRequested: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [reason, setReason] = useState<PtoReason>('PTO')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function submit() {
    if (!myMember) return
    if (!start) {
      setErr('Pick a date')
      return
    }
    const endDate = end || start
    if (endDate < start) {
      setErr('The end date is before the start date')
      return
    }
    setBusy(true)
    setErr(null)
    try {
      await createPtoRequest({
        orgId,
        teamMemberId: myMember.id,
        startDate: start,
        endDate,
        reason,
        notes: notes.trim() || null,
      })
      setStart('')
      setEnd('')
      setNotes('')
      setOpen(false)
      await onRequested()
    } catch (e) {
      setErr(errorText(e, 'Could not submit'))
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="mb-4 px-3 py-1.5 text-xs font-semibold rounded-lg border border-[#E5E7EB] bg-white text-[#111] hover:border-[#2563EB]"
      >
        Request time off
      </button>
    )
  }

  return (
    <div className="mb-4 bg-white border border-[#E5E7EB] rounded-xl p-3 space-y-2">
      <div className="flex items-center justify-between">
        <div className="text-xs font-semibold text-[#6B7280] uppercase tracking-wide">
          Request time off{myMember ? ` · ${myMember.name || 'you'}` : ''}
        </div>
        <button onClick={() => setOpen(false)} className="text-[#9CA3AF] hover:text-[#111]" aria-label="Close">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      {!myMember ? (
        // ⛔ Explain, don't fail silently: with no roster row on this login
        // there is no one to file the request for.
        <div className="text-[12px] text-[#6B7280]">
          Your login isn&apos;t linked to anyone on the team list yet, so there&apos;s no one to file this for.
          Find your own row under Team members and use <strong>Link existing</strong> to pick this login, then request here.
        </div>
      ) : (
        <>
          <div className="flex gap-2">
            <label className="flex-1 min-w-0 text-[11px] text-[#9CA3AF]">
              From
              <input
                type="date"
                value={start}
                onChange={(e) => setStart(e.target.value)}
                className="mt-0.5 w-full px-2 py-1.5 text-sm border border-[#E5E7EB] rounded-lg outline-none focus:border-[#2563EB]"
              />
            </label>
            <label className="flex-1 min-w-0 text-[11px] text-[#9CA3AF]">
              To (optional)
              <input
                type="date"
                value={end}
                onChange={(e) => setEnd(e.target.value)}
                className="mt-0.5 w-full px-2 py-1.5 text-sm border border-[#E5E7EB] rounded-lg outline-none focus:border-[#2563EB]"
              />
            </label>
          </div>
          <div className="flex gap-2">
            <select
              value={reason}
              onChange={(e) => setReason(e.target.value as PtoReason)}
              className="px-2 py-1.5 text-sm border border-[#E5E7EB] rounded-lg bg-white outline-none focus:border-[#2563EB]"
            >
              {(['PTO', 'Sick', 'Personal', 'Other'] as PtoReason[]).map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Notes (optional)"
              className="flex-1 min-w-0 px-2 py-1.5 text-sm border border-[#E5E7EB] rounded-lg outline-none focus:border-[#2563EB]"
            />
          </div>
          {err && <div className="text-[11px] text-[#DC2626]">{err}</div>}
          <button
            onClick={submit}
            disabled={busy}
            className="w-full py-2 rounded-lg bg-[#2563EB] text-white text-sm font-semibold disabled:opacity-60"
          >
            {busy ? 'Submitting…' : 'Submit request'}
          </button>
        </>
      )}
    </div>
  )
}

// Tenure-band editor: each row is { min_years, max_years, days_per_year }.
export function PolicyEditor({
  policy,
  onSaveBands,
}: {
  policy: PtoPolicy
  todayISO: string
  onSaveBands: (rules: PtoBand[]) => void
}) {
  const bands = policy.rules || []
  function patch(i: number, key: keyof PtoBand, value: number) {
    const next = bands.map((b, idx) => (idx === i ? { ...b, [key]: value } : b))
    onSaveBands(next)
  }
  function addBand() {
    const last = bands[bands.length - 1]
    const min = last ? last.max_years : 0
    onSaveBands([...bands, { min_years: min, max_years: min + 1, days_per_year: 0 }])
  }
  function removeBand(i: number) {
    onSaveBands(bands.filter((_, idx) => idx !== i))
  }
  return (
    <div className="bg-white border border-[#E5E7EB] rounded-xl p-3">
      <div className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2 text-[10px] uppercase tracking-wide text-[#9CA3AF] mb-1 px-1">
        <span>From yr</span>
        <span>To yr</span>
        <span>Days/yr</span>
        <span />
      </div>
      <div className="space-y-1.5">
        {bands.map((b, i) => (
          <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2 items-center">
            <NumberCell value={b.min_years} onCommit={(v) => patch(i, 'min_years', v)} />
            <NumberCell value={b.max_years} onCommit={(v) => patch(i, 'max_years', v)} />
            <NumberCell value={b.days_per_year} onCommit={(v) => patch(i, 'days_per_year', v)} />
            <button
              onClick={() => removeBand(i)}
              className="text-[#D1D5DB] hover:text-[#DC2626] justify-self-center"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
      <button
        onClick={addBand}
        className="mt-2 text-xs text-[#2563EB] hover:text-[#1D4ED8] font-medium"
      >
        + Add band
      </button>
    </div>
  )
}

// Controlled, same reasoning as FieldInput below. The draft stays a string so
// a half-typed "4." isn't normalised out from under the user.
export function NumberCell({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState(String(value))
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current) setDraft(String(value))
  }, [value])
  const commit = (raw: string) => onCommit(parseFloat(raw.replace(/[^0-9.]/g, '')) || 0)
  return (
    <input
      type="text"
      inputMode="decimal"
      value={draft}
      onFocus={() => {
        focused.current = true
      }}
      // Commit as you type as well as on blur: blur alone means anything typed
      // and then navigated away from (back button, keyboard nav) is lost before
      // it ever reaches state. The save itself stays debounced.
      onChange={(e) => {
        setDraft(e.target.value)
        commit(e.target.value)
      }}
      onBlur={(e) => {
        focused.current = false
        commit(e.target.value)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
      }}
      className="w-full px-2 py-1 text-xs font-mono tabular-nums border border-[#E5E7EB] rounded-lg outline-none focus:border-[#2563EB]"
    />
  )
}


// Small labeled input for the member detail grid. Uncontrolled
// CONTROLLED, with a local draft.
//
// This was `defaultValue` (uncontrolled). An uncontrolled input takes its
// value from the DOM once and then ignores React: if the prop arrives or
// changes AFTER mount — which is exactly what happens here, since the roster
// is fetched — the box keeps whatever it had and silently disagrees with the
// data. That's how a title could be saved to the database, handed back by the
// API, and still show as empty.
//
// The local draft keeps typing smooth, and the effect adopts external changes
// (a fresh load, a save round-trip) EXCEPT while this field has focus, so
// re-renders can't yank characters out from under the user mid-word.
export function FieldInput({
  label,
  value,
  placeholder,
  type = 'text',
  inputMode,
  mono,
  onCommit,
}: {
  label: string
  value: string
  placeholder?: string
  type?: string
  inputMode?: 'decimal' | 'email' | 'text'
  mono?: boolean
  onCommit: (value: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current) setDraft(value)
  }, [value])
  return (
    <label className="flex flex-col gap-0.5">
      <span className="text-[10px] uppercase tracking-wide text-[#9CA3AF]">{label}</span>
      <input
        type={type}
        inputMode={inputMode}
        value={draft}
        placeholder={placeholder}
        onFocus={() => {
          focused.current = true
        }}
        // Commit as you type as well as on blur, so text that's typed and then
        // navigated away from still reaches state.
        onChange={(e) => {
          setDraft(e.target.value)
          onCommit(e.target.value)
        }}
        onBlur={(e) => {
          focused.current = false
          onCommit(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        }}
        className={`px-2 py-1 text-xs border border-[#E5E7EB] rounded-lg outline-none focus:border-[#2563EB] transition-colors ${
          mono ? 'font-mono tabular-nums' : ''
        }`}
      />
    </label>
  )
}

// Random 10-char starter password the owner can copy and hand to the worker.
export function generatePassword(): string {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  let out = ''
  const rand =
    typeof crypto !== 'undefined' && crypto.getRandomValues
      ? Array.from(crypto.getRandomValues(new Uint32Array(10)))
      : Array.from({ length: 10 }, (_, i) => i * 2654435761)
  for (const n of rand) out += chars[n % chars.length]
  return out
}

// Per-member login controls (chunk A2). Unlinked → "Create login" form
// (email + starter password). Linked → reset password / remove login.
// Shop language for the three roles. RoleGate is the enforcement; these are
// just the words Andrew uses.
const ROLE_LABEL: Record<string, string> = {
  owner: 'Owner',
  admin: 'Manager',
  member: 'Worker',
}
const ROLE_HINT: Record<string, string> = {
  owner: 'Everything, including Settings',
  admin: 'Full access except Settings',
  member: 'Time app only',
}

export function AccountControls({
  member,
  role,
  isMe,
  canAssignRoles,
  onCreate,
  onLink,
  listLogins,
  takenUserIds,
  onReset,
  onChangeEmail,
  onRemove,
  onSetRole,
}: {
  member: TeamMember
  /** Role of this member's login, or null when they have no login. */
  role: string | null
  /** True when this row holds the SIGNED-IN login — i.e. the row that makes
   *  "Mine" mean this person. Exactly one row should have it. */
  isMe: boolean
  /** Point this roster row at an EXISTING login. */
  onLink: (userId: string) => Promise<void>
  listLogins: () => Promise<Array<{ id: string; name: string | null; email: string | null; role: string | null }>>
  /** Logins already claimed by another roster row. */
  takenUserIds: string[]
  /** Only the owner may promote/demote — the API enforces it too. */
  canAssignRoles: boolean
  onCreate: (email: string, password: string, role: 'admin' | 'member') => Promise<void>
  onReset: (password: string) => Promise<void>
  /** Change the address this login signs in with (asks to confirm first).
   *  Resolves false when the person backed out of the confirm. */
  onChangeEmail: (email: string) => Promise<boolean>
  onRemove: () => Promise<void>
  onSetRole: (role: 'admin' | 'member') => Promise<void>
}) {
  const linked = !!member.user_id
  const [mode, setMode] = useState<null | 'create' | 'reset' | 'link' | 'email'>(null)
  const [logins, setLogins] = useState<
    Array<{ id: string; name: string | null; email: string | null; role: string | null }>
  >([])
  const [pickedUserId, setPickedUserId] = useState('')
  const [loadingLogins, setLoadingLogins] = useState(false)
  const [email, setEmail] = useState(member.email ?? '')
  const [password, setPassword] = useState('')
  /** Change email: the login's CURRENT address (from the login list — the
   *  roster's copy can be blank or stale) and what's being typed. */
  const [currentEmail, setCurrentEmail] = useState('')
  const [nextEmail, setNextEmail] = useState('')
  const [newRole, setNewRole] = useState<'admin' | 'member'>('member')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [okMsg, setOkMsg] = useState<string | null>(null)
  /** Account chores (change/reset/delete) stay folded away until asked for. */
  const [showAccountActions, setShowAccountActions] = useState(false)

  // The owner's own row is managed by nobody — no promote, no demote, no
  // password reset from here.
  const isOwnerRow = role === 'owner'

  function reset() {
    setMode(null)
    setPassword('')
    setErr(null)
  }

  /** Open the login picker. Shared by "Link existing" (no login yet) and
   *  "Change login" (pointed at the wrong one) — the only difference is the
   *  wording, so one code path loads the list. */
  function openLinkPicker() {
    setMode('link')
    setErr(null)
    setPickedUserId('')
    setLoadingLogins(true)
    void listLogins()
      .then(setLogins)
      .catch((e) => setErr(e instanceof Error ? e.message : 'Could not load logins.'))
      .finally(() => setLoadingLogins(false))
  }

  /** Open Change email with the login's real address prefilled. */
  function openEmailChange() {
    setMode('email')
    setErr(null)
    setCurrentEmail(member.email ?? '')
    setNextEmail(member.email ?? '')
    void listLogins()
      .then((all) => {
        const mine = all.find((l) => l.id === member.user_id)?.email
        if (!mine) return
        setCurrentEmail(mine)
        // Don't stomp on typing that started before the list came back.
        setNextEmail((typed) => (typed === (member.email ?? '') ? mine : typed))
      })
      .catch(() => {})
  }

  async function saveEmail() {
    setBusy(true)
    setErr(null)
    try {
      const changed = await onChangeEmail(nextEmail.trim().toLowerCase())
      if (changed) {
        setOkMsg('Email changed')
        setMode(null)
        setTimeout(() => setOkMsg(null), 2400)
      }
    } catch (e) {
      // The API's refusal, word for word.
      setErr(e instanceof Error ? e.message : 'Could not change the email')
    } finally {
      setBusy(false)
    }
  }

  async function submit() {
    setBusy(true)
    setErr(null)
    try {
      if (mode === 'create') {
        await onCreate(email.trim(), password, newRole)
        setOkMsg(newRole === 'admin' ? 'Manager login created' : 'Worker login created')
      } else if (mode === 'reset') {
        await onReset(password)
        setOkMsg('Password updated')
      }
      reset()
      setTimeout(() => setOkMsg(null), 2400)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Something went wrong')
    } finally {
      setBusy(false)
    }
  }

  async function changeRole(next: 'admin' | 'member') {
    setBusy(true)
    setErr(null)
    try {
      await onSetRole(next)
      setOkMsg(next === 'admin' ? 'Now a manager' : 'Now a worker')
      setTimeout(() => setOkMsg(null), 2400)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not change the role')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-3 pt-3 border-t border-[#F3F4F6]">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs flex-wrap">
          <span
            className={`w-1.5 h-1.5 rounded-full ${linked ? 'bg-[#10B981]' : 'bg-[#D1D5DB]'}`}
          />
          <span className="text-[#6B7280]">{linked ? 'Login active' : 'No login'}</span>
          {/* ⛔ "Login active" is NOT "this is you". A row linked to somebody
              else's account looks identical, which is precisely how the owner's
              row read healthy while nothing could be assigned to him. */}
          {isMe && (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-[#D1FAE5] text-[#065F46]">
              You
            </span>
          )}
          {/* ⛔ NOT WHEN THE ACCESS TOGGLE IS SHOWN. Andrew: "two manager
              signs" — this badge said MANAGER and the Worker/Manager switch
              below said it again, three inches apart. The badge is for
              READERS who can't change the role (managers looking at the
              roster, and the owner's own row); the switch is the same fact for
              people who can. Exactly one of them renders. */}
          {linked && role && !(canAssignRoles && !isOwnerRow) && (
            <span
              title={ROLE_HINT[role]}
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide ${
                role === 'owner'
                  ? 'bg-[#EDE9FE] text-[#5B21B6]'
                  : role === 'admin'
                    ? 'bg-[#DBEAFE] text-[#1D4ED8]'
                    : 'bg-[#F3F4F6] text-[#6B7280]'
              }`}
            >
              {ROLE_LABEL[role] ?? role}
            </span>
          )}
          {okMsg && <span className="text-[#065F46]">· {okMsg}</span>}
        </div>
        <div className="flex items-center gap-2">
          {!linked && mode === null && (
            <>
              {/* ⛔ THE OWNER'S CASE. They already have a login — offering only
                  "Create login" meant the one person who most needs the bridge
                  could never make it, and their tasks silently read as
                  everyone's. */}
              <button
                onClick={openLinkPicker}
                className="text-xs text-[#2563EB] hover:text-[#1D4ED8] font-medium"
              >
                Link existing
              </button>
              <button
                onClick={() => {
                  setMode('create')
                  setPassword(generatePassword())
                }}
                className="text-xs text-[#2563EB] hover:text-[#1D4ED8] font-medium"
              >
                Create login
              </button>
            </>
          )}
          {/* ⛔ RE-POINTING A ROW USED TO REQUIRE DELETING AN ACCOUNT. The only
              other exit from a linked row is "Remove", and that action does NOT
              merely unbridge — it deletes the auth user AND the users row. A
              row linked to the wrong login is a bookkeeping mistake, not a
              reason to destroy a login whose id is stamped on tasks and
              comments. This re-points team_members[].user_id and touches
              nothing else. Shown on the owner's row too: the API's link path
              has no authority check to trip. */}
          {linked && mode === null && (isOwnerRow || showAccountActions) && (
            <button
              onClick={openLinkPicker}
              className="text-xs text-[#2563EB] hover:text-[#1D4ED8] font-medium"
            >
              Change login
            </button>
          )}
          {/* The owner's own login isn't managed from the roster — the API
              refuses it, so don't offer buttons that can only fail. */}
          {/* ⛔ BEHIND ONE CONTROL. Andrew: "buttons everywhere" — a linked
              row showed Change login · Reset password · Delete login, three
              blue links of equal weight, on every card, forever. These are
              rare account chores and one of them is destructive, so they sit
              behind a toggle instead of competing with the fields you actually
              came to edit. */}
          {linked && !isOwnerRow && mode !== 'reset' && mode !== 'email' && (
            <>
              {!showAccountActions ? (
                <button
                  onClick={() => setShowAccountActions(true)}
                  className="text-xs text-[#9CA3AF] hover:text-[#2563EB]"
                >
                  Manage
                </button>
              ) : (
                <>
                  <button
                    onClick={() => {
                      setMode('reset')
                      setPassword(generatePassword())
                    }}
                    className="text-xs text-[#2563EB] hover:text-[#1D4ED8] font-medium"
                  >
                    Reset password
                  </button>
                  <button
                    onClick={openEmailChange}
                    className="text-xs text-[#2563EB] hover:text-[#1D4ED8] font-medium"
                  >
                    Change email
                  </button>
                  <button
                    onClick={onRemove}
                    title="Deletes the account for good. To re-point this row, use Change login."
                    className="text-xs text-[#DC2626] hover:text-[#B91C1C] font-medium"
                  >
                    Delete login
                  </button>
                  <button
                    onClick={() => setShowAccountActions(false)}
                    className="text-xs text-[#9CA3AF] hover:text-[#111]"
                  >
                    Done
                  </button>
                </>
              )}
            </>
          )}
          {linked && isOwnerRow && (
            <span className="text-[11px] text-[#9CA3AF]">
              {/* An admin looking at the owner's row is not looking at
                  themselves — the old copy said "This is you" to everyone. */}
              {isMe ? 'This is you — the shop owner' : 'The shop owner’s account'}
            </span>
          )}
        </div>
      </div>

      {/* Role switch (item 5). Owner-only, never on the owner's own row. */}
      {linked && canAssignRoles && !isOwnerRow && (
        <div className="mt-2 flex items-center gap-2">
          <span className="text-[11px] text-[#6B7280]">Access</span>
          <div className="inline-flex rounded-lg border border-[#E5E7EB] overflow-hidden">
            {(['member', 'admin'] as const).map((r) => {
              const active = (role ?? 'member') === r
              return (
                <button
                  key={r}
                  onClick={() => !active && changeRole(r)}
                  disabled={busy || active}
                  title={ROLE_HINT[r]}
                  className={`px-2 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? 'bg-[#2563EB] text-white'
                      : 'bg-white text-[#374151] hover:bg-[#F9FAFB]'
                  } ${r === 'admin' ? 'border-l border-[#E5E7EB]' : ''}`}
                >
                  {ROLE_LABEL[r]}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {mode === 'link' && (
        <div className="mt-2 flex flex-col gap-2">
          {loadingLogins ? (
            <span className="text-xs text-[#9CA3AF] italic">Loading logins…</span>
          ) : (
            <>
              <select
                value={pickedUserId}
                onChange={(e) => setPickedUserId(e.target.value)}
                className="px-2.5 py-1.5 text-sm border border-[#E5E7EB] rounded-lg bg-white focus:outline-none focus:border-[#2563EB]"
              >
                <option value="">Which login is {member.name}?</option>
                {logins
                  // A login already on another roster row would be silently
                  // moved off that person if offered here. The row's OWN login
                  // is not in `takenUserIds` — it stays listed, marked, so the
                  // list never looks like it's missing the obvious account.
                  .filter((l) => !takenUserIds.includes(l.id))
                  .map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name || l.email || l.id}
                      {l.email ? ` · ${l.email}` : ''}
                      {l.role ? ` · ${ROLE_LABEL[l.role] ?? l.role}` : ''}
                      {l.id === member.user_id ? ' · linked now' : ''}
                    </option>
                  ))}
              </select>
              <span className="text-[10.5px] text-[#9CA3AF] leading-snug">
                Connects this person to an account that already exists. Changes
                nothing about their access, and deletes nothing — it just makes
                tasks assigned to them show up as theirs.
              </span>
            </>
          )}
          {err && <span className="text-xs text-[#DC2626]">{err}</span>}
          <div className="flex items-center gap-2">
            <button
              disabled={busy || !pickedUserId}
              onClick={async () => {
                setBusy(true)
                setErr(null)
                try {
                  await onLink(pickedUserId)
                  setMode(null)
                  setPickedUserId('')
                } catch (e) {
                  setErr(e instanceof Error ? e.message : 'Could not link that login.')
                } finally {
                  setBusy(false)
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-[#2563EB] text-white text-xs font-medium hover:bg-[#1D4ED8] disabled:opacity-50"
            >
              {busy ? 'Linking…' : 'Link login'}
            </button>
            <button
              onClick={() => {
                setMode(null)
                setPickedUserId('')
                setErr(null)
              }}
              className="px-3 py-1.5 rounded-lg border border-[#E5E7EB] text-[#374151] text-xs hover:bg-[#F9FAFB]"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {mode === 'email' && (
        <div data-change-email className="mt-2 flex flex-col gap-2">
          <input
            type="email"
            autoFocus
            value={nextEmail}
            onChange={(e) => setNextEmail(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !busy) void saveEmail()
            }}
            placeholder="name@shop.com"
            className="px-2 py-1.5 text-xs border border-[#E5E7EB] rounded-lg outline-none focus:border-[#2563EB]"
          />
          {err && <div className="text-[11px] text-[#DC2626]">{err}</div>}
          <div className="flex items-center gap-2">
            <button
              onClick={() => void saveEmail()}
              disabled={
                busy ||
                !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail.trim()) ||
                nextEmail.trim().toLowerCase() === currentEmail.trim().toLowerCase()
              }
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#2563EB] text-white hover:bg-[#1D4ED8] disabled:opacity-50"
            >
              {busy ? 'Saving…' : 'Save email'}
            </button>
            <button onClick={reset} className="text-xs text-[#6B7280] hover:text-[#111]">
              Cancel
            </button>
            <span className="text-[11px] text-[#9CA3AF]">
              The email {member.name || 'they'} sign{member.name ? 's' : ''} in with. Their password stays the same.
            </span>
          </div>
        </div>
      )}

      {mode && mode !== 'link' && mode !== 'email' && (
        <div className="mt-2 flex flex-col gap-2">
          {mode === 'create' && (
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@shop.com"
              className="px-2 py-1.5 text-xs border border-[#E5E7EB] rounded-lg outline-none focus:border-[#2563EB]"
            />
          )}
          {/* Create straight as a manager so the owner doesn't have to
              create-then-promote. Only the owner sees this; an admin's
              create is always a worker (and the API re-checks). */}
          {mode === 'create' && canAssignRoles && (
            <div className="flex items-center gap-2">
              <span className="text-[10px] uppercase tracking-wide text-[#9CA3AF]">Access</span>
              <div className="inline-flex rounded-lg border border-[#E5E7EB] overflow-hidden">
                {(['member', 'admin'] as const).map((r) => (
                  <button
                    key={r}
                    onClick={() => setNewRole(r)}
                    title={ROLE_HINT[r]}
                    className={`px-2 py-1 text-[11px] font-medium transition-colors ${
                      newRole === r
                        ? 'bg-[#2563EB] text-white'
                        : 'bg-white text-[#374151] hover:bg-[#F9FAFB]'
                    } ${r === 'admin' ? 'border-l border-[#E5E7EB]' : ''}`}
                  >
                    {ROLE_LABEL[r]}
                  </button>
                ))}
              </div>
              <span className="text-[10px] text-[#9CA3AF]">{ROLE_HINT[newRole]}</span>
            </div>
          )}
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Starter password (8+ chars)"
              className="flex-1 px-2 py-1.5 text-xs font-mono border border-[#E5E7EB] rounded-lg outline-none focus:border-[#2563EB]"
            />
            <button
              onClick={() => setPassword(generatePassword())}
              className="text-[11px] text-[#6B7280] hover:text-[#111] px-1"
              title="Generate a password"
            >
              Generate
            </button>
          </div>
          {err && <div className="text-[11px] text-[#DC2626]">{err}</div>}
          <div className="flex items-center gap-2">
            <button
              onClick={submit}
              disabled={busy || password.length < 8 || (mode === 'create' && !email.trim())}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#2563EB] text-white hover:bg-[#1D4ED8] disabled:opacity-50"
            >
              {busy ? 'Saving…' : mode === 'create' ? 'Create login' : 'Save password'}
            </button>
            <button onClick={reset} className="text-xs text-[#6B7280] hover:text-[#111]">
              Cancel
            </button>
            <span className="text-[11px] text-[#9CA3AF]">
              Share this password with {member.name || 'the worker'} — they can change it later.
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * 11-06 item 3 — how capacity splits this person across their departments,
 * where that came from, and the PIN for when the future won't look like the
 * past ("Eng 100%" for the next month). Unpin → back to learning.
 * ⛔ The pin is percentages that are normalised to 100 — one person's day is
 * never counted twice (lib/dept-mix).
 */
export function DeptSplitEditor({
  mix,
  pin,
  deptName,
  onPin,
}: {
  mix: DeptMix
  /** The member's stored pin, as typed (may not sum to 100). */
  pin: Record<string, number> | null
  deptName: (id: string) => string
  onPin: (split: Record<string, number> | null) => void
}) {
  const pinned = mix.source === 'pinned'
  const typed = (d: string) => Number(pin?.[d]) || 0
  const total = mix.shares.reduce((a, [d]) => a + typed(d), 0)
  return (
    <div data-dept-split className="mt-2 px-2.5 py-2 rounded-lg bg-[#F9FAFB] border border-[#F3F4F6]">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#9CA3AF]">Capacity split</span>
        {!pinned && <span className="text-[11.5px] text-[#374151] font-mono tabular-nums">{mixLabel(mix, deptName)}</span>}
        <span className="text-[10.5px] text-[#9CA3AF]">{mixSourceLabel(mix)}</span>
        <button
          onClick={() =>
            onPin(pinned ? null : Object.fromEntries(mix.shares.map(([d, f]) => [d, Math.round(f * 100)])))
          }
          className="ml-auto text-[11px] font-medium text-[#2563EB] hover:underline"
        >
          {pinned ? 'Unpin — learn from tracked time' : 'Pin this split'}
        </button>
      </div>
      {pinned && (
        <div className="mt-1.5 flex items-center gap-2 flex-wrap">
          {mix.shares.map(([d]) => (
            <label key={d} className="flex items-center gap-1 text-[11.5px] text-[#374151]">
              {deptName(d)}
              <input
                type="number"
                min={0}
                max={100}
                value={typed(d)}
                onChange={(e) => {
                  const v = Math.max(0, Math.min(100, Number(e.target.value) || 0))
                  // Two depts: the other takes the rest, so it always reads 100.
                  const next = Object.fromEntries(mix.shares.map(([k]) => [k, typed(k)]))
                  next[d] = v
                  if (mix.shares.length === 2) {
                    const other = mix.shares.find(([k]) => k !== d)![0]
                    next[other] = Math.max(0, 100 - v)
                  }
                  onPin(next)
                }}
                className="w-14 px-1.5 py-0.5 text-[11.5px] font-mono text-right border border-[#E5E7EB] rounded outline-none focus:border-[#2563EB] bg-white"
              />
              %
            </label>
          ))}
          {Math.abs(total - 100) > 0.05 && (
            <span className="text-[10.5px] text-[#B45309]">
              adds to {Math.round(total)}% — capacity uses it scaled to 100: {mixLabel(mix, deptName)}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
