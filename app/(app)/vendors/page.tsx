'use client'

// /vendors — the vendor database. All of it lives in VendorsBoard; this file
// only hands it the real store (lib/vendors) for the signed-in org.
import { useMemo } from 'react'
import PlanGate from '@/components/plan-gate'
import { useAuth } from '@/lib/auth-context'
import VendorsBoard, { type VendorStore } from '@/components/vendors/VendorsBoard'
import { createVendor, loadVendors, updateVendor } from '@/lib/vendors'

export default function VendorsPage() {
  const { org } = useAuth()
  const store = useMemo<VendorStore | null>(
    () =>
      org?.id
        ? {
            load: () => loadVendors(org.id),
            create: (input) => createVendor(org.id, input),
            update: (id, patch) => updateVendor(id, patch),
          }
        : null,
    [org?.id],
  )
  return (
    <PlanGate requires="projects">
      <VendorsBoard store={store} />
    </PlanGate>
  )
}
