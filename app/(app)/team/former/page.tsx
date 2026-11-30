'use client'

// /team/former — deactivated people. Their history stays; open one to see it,
// or reactivate them.
import Link from 'next/link'
import { isActiveMember } from '@/lib/team-lifecycle'
import { useTeamWorkspace } from '@/components/team/TeamWorkspace'

export default function TeamFormerPage() {
  const { team, reactivateMember } = useTeamWorkspace()
  const former = team.filter((m) => !isActiveMember(m)).sort((a, b) => (a.name || '').localeCompare(b.name || ''))
  return (
    <div className="bg-white border border-[#E4E4E7] rounded-xl overflow-hidden max-w-3xl">
      <h2 className="px-5 py-4 text-[16px] font-semibold border-b border-[#F4F4F5]">Former employees · {former.length}</h2>
      {former.length === 0 && <div className="px-5 py-6 text-[13px] text-[#71717A]">Nobody yet. Deactivate someone from their Settings tab and they move here, history kept.</div>}
      {former.map((m) => (
        <div key={m.id} className="flex items-center gap-3 px-5 py-3 border-t border-[#F4F4F5] first:border-t-0 flex-wrap">
          <div className="flex-[1_1_200px] min-w-0">
            <Link href={`/team/people/${m.id}`} className="font-semibold hover:underline">{m.name || 'Unnamed'}</Link>
            <div className="text-[13px] text-[#71717A]">{[m.title, m.start_date ? `started ${m.start_date}` : null].filter(Boolean).join(' · ') || '—'}</div>
          </div>
          <Link href={`/team/people/${m.id}?tab=time`} className="h-9 px-3 rounded-lg border border-[#E4E4E7] text-[13px] inline-flex items-center">Their history</Link>
          <button onClick={() => void reactivateMember(m)} className="h-9 px-3 rounded-lg border border-[#16A34A] text-[#15803D] text-[13px] font-semibold">Reactivate</button>
        </div>
      ))}
    </div>
  )
}
