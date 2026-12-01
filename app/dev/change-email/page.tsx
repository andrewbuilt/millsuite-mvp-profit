'use client'

// ============================================================================
// /dev/change-email — fixture harness for "Change email" on a login
// ============================================================================
// The real control (components/team/team-parts AccountControls) over an
// in-memory shop, with the REAL guard (lib/login-dupes emailChangeConflict)
// deciding what's refused. The Team page itself can't be exercised without an
// owner login against live accounts, and this is a control you don't want to
// try for the first time on a real person's sign-in.
//
// Dev-only: production builds 404 it. It talks to no database.
// ============================================================================

import { useState } from 'react'
import { notFound } from 'next/navigation'
import { AccountControls } from '@/components/team/team-parts'
import { emailChangeConflict, type LoginRow, type RosterRow } from '@/lib/login-dupes'
import type { TeamMember } from '@/lib/shop-rate-setup'

const login = (id: string, name: string, email: string, role: string): LoginRow => ({
  id,
  org_id: 'built',
  name,
  email,
  role,
  auth_user_id: `a-${id}`,
})

const START_LOGINS: LoginRow[] = [
  login('u-andrew', 'Andrew Watson', 'andrew@builtthings.com', 'owner'),
  login('u-evan', 'Evan Otero', 'evan@builtthings.com', 'admin'),
  login('u-nick', 'Nicholas', 'nick.old@gmail.com', 'member'),
]
const START_ROSTER: RosterRow[] = [
  { id: 'm-andrew', name: 'Andrew Watson', email: 'andrew@builtthings.com', user_id: 'u-andrew' },
  { id: 'm-evan', name: 'Evan Otero', email: 'evan@builtthings.com', user_id: 'u-evan' },
  { id: 'm-nick', name: 'Nicholas', email: 'nick.old@gmail.com', user_id: 'u-nick' },
  { id: 'm-austin', name: 'Austin Loper', email: 'austin@builtthings.com', user_id: null },
]

export default function ChangeEmailFixture() {
  if (process.env.NODE_ENV === 'production') notFound()
  const [logins, setLogins] = useState(START_LOGINS)
  const [roster, setRoster] = useState(START_ROSTER)
  const nick = roster.find((m) => m.id === 'm-nick')!

  async function changeEmail(email: string): Promise<boolean> {
    if (!window.confirm(`Nicholas will sign in as ${email} from now on.`)) return false
    const self = logins.find((l) => l.id === 'u-nick')!
    const refusal = emailChangeConflict(self, email, logins, roster)
    if (refusal) throw new Error(refusal)
    setLogins((prev) => prev.map((l) => (l.id === 'u-nick' ? { ...l, email } : l)))
    setRoster((prev) => prev.map((m) => (m.id === 'm-nick' ? { ...m, email } : m)))
    return true
  }

  return (
    <div className="max-w-xl mx-auto p-6">
      <h1 className="text-sm font-semibold text-[#111]">Change email — fixture</h1>
      <p className="text-xs text-[#6B7280] mt-1">
        Taken: evan@builtthings.com (a login) · austin@builtthings.com (a roster row). Anything else is free.
      </p>
      <div className="mt-4 p-4 rounded-xl border border-[#E5E7EB] bg-white">
        <div className="text-sm font-medium text-[#111]">Nicholas</div>
        <AccountControls
          member={nick as unknown as TeamMember}
          role="member"
          isMe={false}
          canAssignRoles
          onCreate={async () => {}}
          onLink={async () => {}}
          listLogins={async () => logins.map(({ id, name, email, role }) => ({ id, name, email, role }))}
          takenUserIds={['u-andrew', 'u-evan']}
          onReset={async () => {}}
          onChangeEmail={changeEmail}
          onRemove={async () => {}}
          onSetRole={async () => {}}
        />
      </div>
      <pre data-fixture-state className="mt-4 text-[11px] text-[#374151] bg-[#F9FAFB] p-3 rounded-lg">
        {JSON.stringify({ login: logins.find((l) => l.id === 'u-nick')?.email, roster: nick.email }, null, 2)}
      </pre>
    </div>
  )
}
