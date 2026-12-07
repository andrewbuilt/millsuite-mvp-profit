'use client'

// /dev/vendors — the real VendorsBoard over an in-memory store (no sign-in,
// no database). Same duplicate rule as lib/vendors (lib/vendor-match).
import { useMemo } from 'react'
import VendorsBoard, { type VendorStore } from '@/components/vendors/VendorsBoard'
import type { Vendor } from '@/lib/vendors'
import { cleanVendorName, findVendor, type VendorBill } from '@/lib/vendor-match'

const blank = { contactName: null, email: null, phone: null, address: null, website: null, paymentTerms: null, accountNumber: null, notes: null, active: true }
const bill = (id: string, vendor_id: string, project_name: string, invoice_number: string, invoice_date: string, amount: number): VendorBill => ({
  id, vendor_id, project_id: 'p-' + project_name.toLowerCase(), project_name, invoice_number, invoice_date, amount, created_at: invoice_date + 'T12:00:00Z',
})

export default function DevVendors() {
  const store = useMemo<VendorStore>(() => {
    let vendors: Vendor[] = [
      { ...blank, id: 'v1', name: 'Rugby Architectural', phone: '(813) 555-0142', email: 'orders@rugby.example', paymentTerms: 'Net 30', contactName: 'Dave', website: 'rugbyabp.com' },
      { ...blank, id: 'v2', name: 'Richelieu' },
      { ...blank, id: 'v3', name: 'Old Glass Place', active: false },
    ]
    const bills: VendorBill[] = [
      bill('b1', 'v1', 'Towers', '88214-A', '2026-11-18', 3332.5),
      bill('b2', 'v1', 'Oliveira', '87990', '2026-10-30', 1210.0),
      bill('b3', 'v2', 'Towers', 'R-5521', '2026-11-02', 418.75),
    ]
    return {
      load: async () => ({ vendors: [...vendors].sort((a, b) => a.name.localeCompare(b.name)), bills, error: null, needsMigration: false }),
      create: async (input) => {
        if (findVendor(vendors, input.name)) throw new Error('There is already a vendor with that name.')
        vendors = [...vendors, { ...blank, ...input, id: 'v' + (vendors.length + 1), name: cleanVendorName(input.name) } as Vendor]
      },
      update: async (id, patch) => {
        if (patch.name !== undefined && vendors.some((v) => v.id !== id && findVendor([v], patch.name))) throw new Error('There is already a vendor with that name.')
        vendors = vendors.map((v) => (v.id === id ? ({ ...v, ...patch } as Vendor) : v))
      },
    }
  }, [])
  return <VendorsBoard store={store} />
}
