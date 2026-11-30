'use client'

// /team/people/[memberId] — one person's page (tabs via ?tab=).
import { Suspense } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import PeopleFrame from '@/components/team/PeopleFrame'
import PersonView from '@/components/team/PersonView'
import { useTeamWorkspace } from '@/components/team/TeamWorkspace'

export default function TeamPersonPage() {
  const { memberId } = useParams<{ memberId: string }>()
  const { team } = useTeamWorkspace()
  const member = team.find((m) => m.id === memberId) || null
  return (
    <PeopleFrame selectedId={memberId}>
      {member ? (
        <Suspense fallback={null}>
          <PersonView key={member.id} member={member} />
        </Suspense>
      ) : (
        <div className="bg-white border border-[#E4E4E7] rounded-xl p-8 text-center text-[14px] text-[#52525B]">
          That person isn’t on the roster. <Link href="/team/people" className="underline">Back to People</Link>
        </div>
      )}
    </PeopleFrame>
  )
}
