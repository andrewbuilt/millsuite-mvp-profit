'use client'

// ============================================================================
// TeamSections — the Team pages' editing blocks (2026-11-30 redesign)
// ============================================================================
// The JSX here was cut from the old single /team page; the data and writes
// come from useTeamWorkspace(). Departments + time-off admin live on Setup;
// MemberSettings is a person's Settings tab (what the old card's modal held,
// minus reviews — their own tab now — and the activity readouts, which the
// person's Overview shows).
// ============================================================================

import Link from 'next/link'
import { ChevronRight, Trash2 } from 'lucide-react'
import LifecycleControls from '@/components/team/LifecycleControls'
import UpcomingReviews from '@/components/team/UpcomingReviews'
import HolidaysAndPtoSection from '@/components/team/HolidaysAndPtoSection'
import { memberMix, type TeamMember } from '@/lib/shop-rate-setup'
import { useTeamWorkspace } from './TeamWorkspace'
import { AccountControls, DeptSplitEditor, FieldInput, PtoSection } from './team-parts'

export function DepartmentsSection() {
  const {
    departments, deptsShown, setDeptsOpen, addingDept, setAddingDept, newDeptName, setNewDeptName,
    addDepartment, getMembersForDept, setDeptCounts, deleteDepartment,
  } = useTeamWorkspace()
  return (
        <div>
          {/* ⛔ COLLAPSIBLE, AND COLLAPSED BY DEFAULT ONCE THEY EXIST.
              Departments are set up once and then rarely touched — but they
              sat open above the roster taking a third of the page forever.
              ⚠️ Opens automatically while the list is EMPTY: a collapsed
              empty section on a new shop hides the very thing capacity needs,
              and "Add your first department" can't prompt from behind a
              chevron. */}
          <div className="flex items-center justify-between mb-3">
            <button
              onClick={() => setDeptsOpen((v) => !v)}
              className="flex items-center gap-1.5 group"
            >
              <ChevronRight
                className={`w-3.5 h-3.5 text-[#9CA3AF] transition-transform ${
                  deptsShown ? 'rotate-90' : ''
                }`}
              />
              <h2 className="text-sm font-semibold text-[#111] group-hover:text-[#2563EB]">
                Departments
              </h2>
              {!deptsShown && departments.length > 0 && (
                <span className="text-[11px] text-[#9CA3AF]">{departments.length}</span>
              )}
            </button>
            {!addingDept && deptsShown && (
              <button
                onClick={() => setAddingDept(true)}
                className="text-xs text-[#2563EB] hover:text-[#1D4ED8] font-medium"
              >
                + Add Department
              </button>
            )}
          </div>

          {deptsShown && (
          <>

          {addingDept && (
            <div className="flex gap-2 mb-3">
              <input
                autoFocus
                value={newDeptName}
                onChange={(e) => setNewDeptName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') addDepartment()
                  if (e.key === 'Escape') setAddingDept(false)
                }}
                placeholder="Department name..."
                className="flex-1 px-3 py-2 text-sm border border-[#E5E7EB] rounded-xl focus:outline-none focus:border-[#2563EB]"
              />
              <button
                onClick={addDepartment}
                className="px-4 py-2 bg-[#2563EB] text-white text-sm font-medium rounded-xl hover:bg-[#1D4ED8]"
              >
                Add
              </button>
              <button
                onClick={() => setAddingDept(false)}
                className="px-3 py-2 text-sm text-[#6B7280]"
              >
                Cancel
              </button>
            </div>
          )}

          <div className="space-y-2">
            {departments.map((dept) => {
              const members = getMembersForDept(dept.id)
              return (
                <div
                  key={dept.id}
                  className="bg-white border border-[#E5E7EB] rounded-xl p-4"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <div className="w-3 h-3 rounded-sm" style={{ background: dept.color }} />
                      <span className="text-sm font-medium text-[#111]">{dept.name}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {/* Capacity round 2 (128): management / non-production
                          depts stay off /capacity + /schedule; people in
                          them split their day over their other depts. */}
                      <button
                        onClick={() => void setDeptCounts(dept.id, dept.counts_in_capacity === false)}
                        title={
                          dept.counts_in_capacity === false
                            ? 'Not counted in capacity (management / non-production). Click to count it.'
                            : 'Counted in capacity. Click to leave it out (management / non-production).'
                        }
                        className={`text-[10px] px-1.5 py-0.5 rounded border ${
                          dept.counts_in_capacity === false
                            ? 'border-[#E5E7EB] text-[#9CA3AF]'
                            : 'border-[#BFDBFE] text-[#1D4ED8] bg-[#EFF6FF]'
                        }`}
                      >
                        {dept.counts_in_capacity === false ? 'Not in capacity' : 'In capacity'}
                      </button>
                      <span className="text-xs text-[#9CA3AF]">{members.length} people</span>
                      <button
                        onClick={() => deleteDepartment(dept.id)}
                        className="text-[#D1D5DB] hover:text-[#DC2626] transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {members.map((m) => (
                      <span
                        key={m.id}
                        className="text-xs bg-[#F3F4F6] text-[#6B7280] px-2 py-0.5 rounded-full"
                      >
                        {m.name}
                      </span>
                    ))}
                    {members.length === 0 && (
                      <span className="text-xs text-[#D1D5DB] italic">
                        No members assigned
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
            {departments.length === 0 && !addingDept && (
              <div className="text-center py-8 text-sm text-[#9CA3AF]">
                Add your first department to start scheduling
              </div>
            )}
          </div>
          </>
          )}
        </div>

  )
}

/** Time-off admin for Setup: the policy bands, recent decisions, requesting
 *  your own time off, and holidays / manual PTO. Pending requests are worked
 *  from Today. */
export function TimeOffSetupSection() {
  const {
    org, user, team, ptoReady, ptoRequests, ptoPolicy, todayISO, reloadPto,
    approveRequest, denyRequest, removeRequest, updatePolicyBands,
  } = useTeamWorkspace()
  return (
    <div className="space-y-6">
      {ptoReady && (
        <PtoSection
          orgId={org?.id || null}
          myMember={user?.id ? team.find((m) => m.user_id === user.id) : undefined}
          onRequested={reloadPto}
          requests={ptoRequests}
          policy={ptoPolicy}
          team={team}
          todayISO={todayISO}
          onApprove={approveRequest}
          onDeny={denyRequest}
          onDelete={removeRequest}
          onSaveBands={updatePolicyBands}
        />
      )}
      {org?.id && <HolidaysAndPtoSection orgId={org.id} team={team} />}
    </div>
  )
}

/** Reviews coming up (managers only). Opening one goes to that person. */
export function UpcomingReviewsSection({ onOpen }: { onOpen: (memberId: string) => void }) {
  const { org, team, callerRole } = useTeamWorkspace()
  if (!org?.id || callerRole === 'member') return null
  return (
    <UpcomingReviews
      orgId={org.id}
      nameById={Object.fromEntries(team.map((m) => [m.id, m.name || 'Unnamed']))}
      onOpenMember={onOpen}
      refreshKey={null}
    />
  )
}

/** A person's Settings tab — every field and action the old team card had. */
export function MemberSettings({ member }: { member: TeamMember }) {
  const {
    org, user, departments, billable, excludedDepts, deptMinutes, deptName, roles, isOwner, team,
    patchMember, toggleDeptMember, deactivateMember, reactivateMember, deleteMember,
    createLogin, linkLogin, listLogins, resetPassword, changeEmail, removeLogin, setMemberRole,
  } = useTeamWorkspace()
  const mix = memberMix(member, excludedDepts, deptMinutes)
  const splitShown = mix.shares.length > 1
  return (
    <div className="bg-white border border-[#E4E4E7] rounded-xl p-5">
      <h3 className="text-sm font-semibold text-[#111] mb-3">Job &amp; contact</h3>
                <div className="flex items-center gap-4 mb-2">
                  {/* Annual Comp lives in Settings → Team & comp (owner-only),
                      not here — keeps salaries off the team page. */}
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() =>
                        patchMember(member.id, { billable: !member.billable })
                      }
                      className={`w-4 h-4 rounded border-2 flex items-center justify-center transition-colors ${
                        member.billable
                          ? 'bg-[#2563EB] border-[#2563EB]'
                          : 'border-[#D1D5DB] hover:border-[#9CA3AF]'
                      }`}
                    >
                      {member.billable && (
                        <svg
                          className="w-2.5 h-2.5 text-white"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          strokeWidth={4}
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M5 13l4 4L19 7"
                          />
                        </svg>
                      )}
                    </button>
                    <span className="text-xs text-[#9CA3AF]">Billable</span>
                  </div>
                  {/* Who shows up in the task assignee picker. Most of the
                      shop doesn't work off the action list, and offering
                      everybody just makes the picker noise. */}
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() =>
                        patchMember(member.id, { tasks_enabled: !member.tasks_enabled })
                      }
                      title="Show this person in the task assignee list"
                      className={`w-4 h-4 rounded border-2 flex items-center justify-center transition-colors ${
                        member.tasks_enabled
                          ? 'bg-[#2563EB] border-[#2563EB]'
                          : 'border-[#D1D5DB] hover:border-[#9CA3AF]'
                      }`}
                    >
                      {member.tasks_enabled && (
                        <svg
                          className="w-2.5 h-2.5 text-white"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          strokeWidth={4}
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M5 13l4 4L19 7"
                          />
                        </svg>
                      )}
                    </button>
                    <span className="text-xs text-[#9CA3AF]">Gets tasks</span>
                  </div>
                </div>

                {/* Depth fields (chunk A1). Per-person hours/week feeds both
                    the shop-rate denominator and per-dept capacity. */}
                <div className="grid grid-cols-2 gap-x-3 gap-y-2 mb-3">
                  <FieldInput
                    label="Name"
                    value={member.name}
                    placeholder="Full name"
                    onCommit={(v) => patchMember(member.id, { name: v })}
                  />
                  <FieldInput
                    label="Title"
                    value={member.title ?? ''}
                    placeholder="e.g. Lead installer"
                    onCommit={(v) => patchMember(member.id, { title: v || null })}
                  />
                  <FieldInput
                    label="Hours / week"
                    value={member.hours_per_week != null ? String(member.hours_per_week) : ''}
                    placeholder={`${billable.hrs_per_week} (org default)`}
                    inputMode="decimal"
                    mono
                    onCommit={(v) => {
                      const trimmed = v.trim()
                      patchMember(member.id, {
                        hours_per_week: trimmed === '' ? undefined : parseFloat(trimmed) || 0,
                      })
                    }}
                  />
                  <FieldInput
                    label="Email"
                    type="email"
                    value={member.email ?? ''}
                    placeholder="name@shop.com"
                    onCommit={(v) => patchMember(member.id, { email: v.trim() || null })}
                  />
                  <FieldInput
                    label="Phone"
                    value={member.phone ?? ''}
                    placeholder="(555) 555-1234"
                    onCommit={(v) => patchMember(member.id, { phone: v.trim() || null })}
                  />
                  <FieldInput
                    label="Start date"
                    type="date"
                    value={member.start_date ?? ''}
                    onCommit={(v) => patchMember(member.id, { start_date: v || null })}
                  />
                  {/* ⛔ A FIELD, NOT A FOOTER WIDGET. It was a labelled date
                      input floating in the bottom-right corner next to a link.
                      ⚠️ Nothing derives from it — `start_date` above is the
                      one the PTO tenure bands read. */}
                  <FieldInput
                    label="Birthday"
                    type="date"
                    value={member.birthday ?? ''}
                    onCommit={(v) => patchMember(member.id, { birthday: v || null })}
                  />
                  {/* 2026-11-30 — home address (Andrew). Contact only; nothing derives from it. */}
                  <FieldInput
                    label="Home address"
                    value={member.address ?? ''}
                    placeholder="Street, city, state, ZIP"
                    onCommit={(v) => patchMember(member.id, { address: v.trim() || null })}
                  />
                </div>

                {departments.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {departments.map((dept) => {
                      const isIn = (member.dept_assignments || []).includes(dept.id)
                      return (
                        <button
                          key={dept.id}
                          onClick={() => toggleDeptMember(member, dept.id)}
                          className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
                            isIn
                              ? 'border-transparent text-white'
                              : 'border-[#E5E7EB] text-[#9CA3AF] hover:border-[#D1D5DB]'
                          }`}
                          style={isIn ? { background: dept.color } : {}}
                        >
                          {dept.name}
                        </button>
                      )
                    })}
                  </div>
                )}

                {splitShown && (
                  <DeptSplitEditor
                    mix={mix}
                    pin={member.dept_split || null}
                    deptName={deptName}
                    onPin={(split) => patchMember(member.id, { dept_split: split })}
                  />
                )}

      <h3 className="text-sm font-semibold text-[#111] mt-6 mb-1 pt-4 border-t border-[#F4F4F5]">Login &amp; access</h3>
                <AccountControls
                  member={member}
                  role={member.user_id ? roles[member.user_id] ?? 'member' : null}
                  isMe={!!member.user_id && member.user_id === user?.id}
                  canAssignRoles={isOwner}
                  onCreate={(email, password, role) =>
                    createLogin(member, email, password, role)
                  }
                  onLink={(userId) => linkLogin(member, userId)}
                  listLogins={listLogins}
                  // Logins already claimed by another roster row — offering
                  // one twice would silently move it off the first person.
                  takenUserIds={team
                    .filter((m) => m.id !== member.id && m.user_id)
                    .map((m) => m.user_id as string)}
                  onReset={(password) => resetPassword(member, password)}
                  onChangeEmail={(email) => changeEmail(member, email)}
                  onRemove={() => removeLogin(member)}
                  onSetRole={(role) => setMemberRole(member, role)}
                />

      <h3 className="text-sm font-semibold text-[#111] mt-6 pt-4 border-t border-[#F4F4F5]">Employment</h3>
                {/* Row actions — the lifecycle model (Nov batch 2 B): Active →
                    Deactivate · Inactive → Reactivate · Delete only for a
                    zero-history, login-less row. Button copy says what happens. */}
                <div className="mb-3 mt-3">
                  {org?.id && (
                    <LifecycleControls
                      orgId={org.id}
                      member={member}
                      isMe={!!member.user_id && member.user_id === user?.id}
                      onDeactivate={() => void deactivateMember(member)}
                      onReactivate={() => void reactivateMember(member)}
                      onDelete={() => void deleteMember(member)}
                    />
                  )}
                </div>
    </div>
  )
}
