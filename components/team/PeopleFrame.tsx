'use client'

// ============================================================================
// PeopleFrame — the People tab's list (2026-11-30 team redesign)
// ============================================================================
// Active people only (deactivated ones are on Former employees). Each row
// opens that person's page. "+ Add a person" is the old roster's add flow,
// with the same guided-tour hooks (team-members · team-add-member ·
// team-member-form · team-roster) so the team walkthrough still lands.
// ============================================================================

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef } from 'react'
import { Search } from 'lucide-react'
import SaveStatus from '@/components/save-status'
import { isActiveMember } from '@/lib/team-lifecycle'
import { useTeamWorkspace } from './TeamWorkspace'

export default function PeopleFrame({ selectedId, children }: { selectedId: string | null; children: React.ReactNode }) {
  const router = useRouter()
  const {
    team, departments, clockedIn, rosterSearch, setRosterSearch, addingMember, setAddingMember,
    newMemberName, setNewMemberName, newMemberComp, setNewMemberComp, addMember, canSeeComp,
    myLoginUnclaimed, user, callerRole, teamSave,
  } = useTeamWorkspace()

  const people = useMemo(() => {
    const q = rosterSearch.trim().toLowerCase()
    return team.filter(isActiveMember).filter((m) => {
      if (!q) return true
      const depts = (m.dept_assignments || []).map((id) => departments.find((d) => d.id === id)?.name || '').join(' ')
      return `${m.name} ${m.title || ''} ${depts}`.toLowerCase().includes(q)
    }).sort((a, b) => (a.name || '').localeCompare(b.name || ''))
  }, [team, departments, rosterSearch])

  // A person just added → open their page.
  const count = useRef(team.length)
  useEffect(() => {
    if (team.length > count.current) {
      const newest = team[team.length - 1]
      if (newest) router.push(`/team/people/${newest.id}?tab=settings`)
    }
    count.current = team.length
  }, [team, router])

  const roleLine = (id: string) => {
    const m = team.find((x) => x.id === id)!
    const depts = (m.dept_assignments || []).map((d) => departments.find((x) => x.id === d)?.name).filter(Boolean).join(' · ')
    return [m.title, depts].filter(Boolean).join(' — ') || 'No title or department'
  }

  return (
    <div className="flex flex-wrap gap-6 items-start">
      <aside data-tour="team-members" className="flex-[1_1_240px] max-w-[300px] min-w-[230px] bg-white border border-[#E4E4E7] rounded-xl overflow-hidden">
        <div className="p-3 border-b border-[#F4F4F5] flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
            <label htmlFor="find-person" className="sr-only">Find a person</label>
            <input id="find-person" value={rosterSearch} onChange={(e) => setRosterSearch(e.target.value)} placeholder="Find a person"
              className="w-full h-10 pl-8 pr-2 border border-[#E4E4E7] rounded-lg text-[14px] outline-none focus:border-[#2563EB]" />
          </div>
          <SaveStatus save={teamSave} />
        </div>
        {myLoginUnclaimed && (
          <div className="m-3 text-[12px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg px-3 py-2 leading-snug">
            <strong>Your login isn’t on anyone here.</strong> You’re signed in as {user?.email || 'this account'}
            {callerRole === 'owner' ? ' (the owner)' : ''}. Open your own page → Settings and use <strong>Link existing</strong> to pick this login.
          </div>
        )}
        <div data-tour="team-roster">
          {people.map((m) => {
            const on = m.id === selectedId
            const live = clockedIn[m.id]
            return (
              <Link key={m.id} href={`/team/people/${m.id}`}
                className={`block px-3.5 py-2.5 border-t border-[#F4F4F5] first:border-t-0 ${on ? 'bg-[#F4F4F5]' : 'hover:bg-[#FAFAF9]'}`}>
                <div className="font-semibold text-[14px] flex items-center gap-1.5">
                  {live && <span title={`Clocked in${live.project ? ` on ${live.project}` : ''}`} className="w-2 h-2 rounded-full bg-[#16A34A] flex-none" />}
                  <span className="truncate">{m.name || 'Unnamed'}</span>
                </div>
                <div className="text-[12px] text-[#71717A] mt-0.5 truncate">{roleLine(m.id)}</div>
              </Link>
            )
          })}
          {people.length === 0 && (
            <div className="px-3.5 py-5 text-[13px] text-[#71717A]">{rosterSearch ? `Nobody matches “${rosterSearch}”.` : 'Add the people who work in the shop.'}</div>
          )}
        </div>
        <div className="p-3 border-t border-[#F4F4F5]">
          {addingMember ? (
            <div data-tour="team-member-form" className="flex flex-col gap-2">
              <label htmlFor="new-name" className="sr-only">Name</label>
              <input id="new-name" autoFocus value={newMemberName} onChange={(e) => setNewMemberName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') addMember(); if (e.key === 'Escape') setAddingMember(false) }}
                placeholder="Name" className="h-10 px-3 border border-[#E4E4E7] rounded-lg text-[14px]" />
              {canSeeComp && (
                <>
                  <label htmlFor="new-comp" className="sr-only">Annual pay</label>
                  <input id="new-comp" value={newMemberComp} onChange={(e) => setNewMemberComp(e.target.value)} placeholder="Annual $ (optional)" inputMode="decimal"
                    className="h-10 px-3 border border-[#E4E4E7] rounded-lg text-[14px] font-mono" />
                </>
              )}
              <div className="flex gap-2">
                <button onClick={addMember} className="flex-1 h-10 rounded-lg bg-[#18181B] text-white text-[14px] font-semibold">Add</button>
                <button onClick={() => setAddingMember(false)} className="h-10 px-3 rounded-lg border border-[#E4E4E7] text-[14px]">Cancel</button>
              </div>
            </div>
          ) : (
            <button data-tour="team-add-member" onClick={() => setAddingMember(true)} className="w-full h-10 rounded-lg border border-[#E4E4E7] bg-white text-[14px] font-medium hover:bg-[#FAFAF9]">
              + Add a person
            </button>
          )}
        </div>
      </aside>
      <main className="flex-[999_1_640px] min-w-0">{children}</main>
    </div>
  )
}
