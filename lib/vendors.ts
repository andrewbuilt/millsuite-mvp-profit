// ============================================================================
// lib/vendors.ts — the vendor database (table `vendors`, 001; wired by 144)
// ============================================================================
// Vendors grow two ways: a bill is saved (lib/project-expenses calls
// `ensureVendor`, the ONE path for parsed + manual + edited bills), or someone
// adds one by hand on /vendors.
//
// ⛔ EVERY WRITE SELECTS THE ROW BACK AND TREATS ZERO ROWS AS FAILURE — an
// RLS-blocked write otherwise reads as success (the standing rule).
// ============================================================================

import { supabase } from '@/lib/supabase'
import {
  cleanVendorName,
  findVendor,
  isLinkableVendorName,
  type VendorBill,
} from '@/lib/vendor-match'

export interface Vendor {
  id: string
  name: string
  contactName: string | null
  email: string | null
  phone: string | null
  address: string | null
  website: string | null
  paymentTerms: string | null
  accountNumber: string | null
  notes: string | null
  active: boolean
}

const COLUMNS = 'id, name, contact_name, email, phone, address, website, payment_terms, account_number, notes, active'

const s = (v: unknown) => (v ? String(v) : null)
function toVendor(r: Record<string, unknown>): Vendor {
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    contactName: s(r.contact_name),
    email: s(r.email),
    phone: s(r.phone),
    address: s(r.address),
    website: s(r.website),
    paymentTerms: s(r.payment_terms),
    accountNumber: s(r.account_number),
    notes: s(r.notes),
    active: r.active !== false,
  }
}

/** PostgREST saying a column/table isn't there yet (migration 144 not run). */
export function isMissingColumn(e: { code?: string; message?: string } | null): boolean {
  if (!e) return false
  const code = e.code || ''
  if (code === '42703' || code === 'PGRST204' || code === '42P01' || code === 'PGRST205') return true
  return /does not exist|could not find the/i.test(e.message || '')
}

/**
 * The vendor id for this bill's vendor name — an existing vendor when the name
 * matches (case / spacing ignored), otherwise a new bare vendor (name only).
 *
 * Returns null instead of throwing: a bill must still save when the vendor
 * can't be linked (blank name, migration 144 not run, a refused write).
 */
export async function ensureVendor(orgId: string, vendorName: string): Promise<string | null> {
  if (!orgId || !isLinkableVendorName(vendorName)) return null
  try {
    const read = async () => {
      const { data, error } = await supabase.from('vendors').select('id, name').eq('org_id', orgId)
      if (error) throw error
      return (data || []) as { id: string; name: string }[]
    }
    const hit = findVendor(await read(), vendorName)
    if (hit) return hit.id

    const { data, error } = await supabase
      .from('vendors')
      .insert({ org_id: orgId, name: cleanVendorName(vendorName) })
      .select('id')
    if (error) {
      // 23505 = someone else just created it (unique index, 144) — use theirs.
      if (error.code === '23505') return findVendor(await read(), vendorName)?.id ?? null
      throw error
    }
    return (data?.[0] as { id: string } | undefined)?.id ?? null
  } catch (e) {
    console.warn('ensureVendor: bill saved without a vendor link', e)
    return null
  }
}

export interface VendorsLoad {
  vendors: Vendor[]
  bills: VendorBill[]
  error: string | null
  /** invoices.vendor_id isn't there — migration 144 hasn't run. */
  needsMigration: boolean
}

export async function loadVendors(orgId: string): Promise<VendorsLoad> {
  const { data, error } = await supabase.from('vendors').select(COLUMNS).eq('org_id', orgId).order('name')
  if (error) {
    console.error('loadVendors', error)
    return { vendors: [], bills: [], error: error.message || 'Could not load vendors.', needsMigration: isMissingColumn(error) }
  }
  const vendors = (data || []).map((r) => toVendor(r as Record<string, unknown>))

  const led = await supabase
    .from('invoices')
    .select('id, vendor_id, project_id, invoice_number, invoice_date, total_amount, created_at, projects(name)')
    .eq('org_id', orgId)
    .not('vendor_id', 'is', null)
  if (led.error) {
    if (isMissingColumn(led.error)) return { vendors, bills: [], error: null, needsMigration: true }
    console.error('loadVendors ledger', led.error)
    return { vendors, bills: [], error: led.error.message || 'Could not load vendor invoices.', needsMigration: false }
  }
  const bills: VendorBill[] = ((led.data || []) as unknown as Record<string, unknown>[]).map((r) => {
    const p = r.projects as { name?: string } | { name?: string }[] | null
    return {
      id: String(r.id),
      vendor_id: (r.vendor_id as string) ?? null,
      project_id: (r.project_id as string) ?? null,
      project_name: (Array.isArray(p) ? p[0]?.name : p?.name) ?? null,
      invoice_number: (r.invoice_number as string) ?? null,
      invoice_date: (r.invoice_date as string) ?? null,
      amount: Number(r.total_amount) || 0,
      created_at: String(r.created_at ?? ''),
    }
  })
  return { vendors, bills, error: null, needsMigration: false }
}

export interface VendorInput {
  name: string
  contactName?: string | null
  email?: string | null
  phone?: string | null
  address?: string | null
  website?: string | null
  paymentTerms?: string | null
  accountNumber?: string | null
  notes?: string | null
}

const blankToNull = (v: string | null | undefined) => {
  const t = (v ?? '').trim()
  return t === '' ? null : t
}

function toRow(input: Partial<VendorInput>): Record<string, unknown> {
  const row: Record<string, unknown> = {}
  if (input.name !== undefined) {
    const n = cleanVendorName(input.name)
    if (!n) throw new Error('A vendor needs a name.')
    row.name = n
  }
  if (input.contactName !== undefined) row.contact_name = blankToNull(input.contactName)
  if (input.email !== undefined) row.email = blankToNull(input.email)
  if (input.phone !== undefined) row.phone = blankToNull(input.phone)
  if (input.address !== undefined) row.address = blankToNull(input.address)
  if (input.website !== undefined) row.website = blankToNull(input.website)
  if (input.paymentTerms !== undefined) row.payment_terms = blankToNull(input.paymentTerms)
  if (input.accountNumber !== undefined) row.account_number = blankToNull(input.accountNumber)
  if (input.notes !== undefined) row.notes = blankToNull(input.notes)
  return row
}

const DUPLICATE = 'There is already a vendor with that name.'

export async function createVendor(orgId: string, input: VendorInput): Promise<Vendor> {
  const row = toRow(input)
  // The unique index (144) is the real guard; this check covers pre-144.
  const existing = await supabase.from('vendors').select('id, name').eq('org_id', orgId)
  if (findVendor((existing.data || []) as { id: string; name: string }[], input.name)) throw new Error(DUPLICATE)

  const { data, error } = await supabase.from('vendors').insert({ org_id: orgId, ...row }).select(COLUMNS)
  if (error) throw new Error(error.code === '23505' ? DUPLICATE : error.message || 'Could not add that vendor.')
  if (!data || data.length === 0) throw new Error('That vendor was not saved.')
  return toVendor(data[0] as Record<string, unknown>)
}

export async function updateVendor(id: string, patch: Partial<VendorInput> & { active?: boolean }): Promise<Vendor> {
  const row = toRow(patch)
  if (patch.active !== undefined) row.active = patch.active
  row.updated_at = new Date().toISOString()
  const { data, error } = await supabase.from('vendors').update(row).eq('id', id).select(COLUMNS)
  if (error) throw new Error(error.code === '23505' ? DUPLICATE : error.message || 'Could not save that vendor.')
  if (!data || data.length === 0) throw new Error('That vendor could not be found.')
  return toVendor(data[0] as Record<string, unknown>)
}
