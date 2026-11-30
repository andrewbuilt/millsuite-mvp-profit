'use client'

// /team/people — the list; pick someone to open their page.
import PeopleFrame from '@/components/team/PeopleFrame'

export default function TeamPeoplePage() {
  return (
    <PeopleFrame selectedId={null}>
      <div className="bg-white border border-[#E4E4E7] rounded-xl p-8 text-center text-[14px] text-[#52525B]">
        Pick someone on the left to see their time, time off, reviews and settings.
      </div>
    </PeopleFrame>
  )
}
