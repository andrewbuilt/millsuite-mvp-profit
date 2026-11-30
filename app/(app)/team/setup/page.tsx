'use client'

// /team/setup — set once, rarely touched: departments, the accountant and
// pay period, the time-off policy and every request, holidays + manual PTO.
import { DepartmentsSection, TimeOffSetupSection } from '@/components/team/TeamSections'
import AccountantSettings from '@/components/team/AccountantSettings'

export default function TeamSetupPage() {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
      <div className="space-y-6">
        <DepartmentsSection />
        <AccountantSettings />
      </div>
      <TimeOffSetupSection />
    </div>
  )
}
