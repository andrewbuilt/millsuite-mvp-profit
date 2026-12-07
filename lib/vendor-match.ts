// ============================================================================
// lib/vendor-match.ts — PURE vendor rules (no Supabase; scripts import this)
// ============================================================================
// One matcher for every path that links a bill to a vendor: the dropzone, the
// manual row form, an edit, and the backfill script. If the rule changes, it
// changes here — and in the unique index of migration 144, which mirrors
// `vendorKey` in SQL.
// ============================================================================

/** What two spellings of one vendor share: trimmed, single-spaced, lowercase. */
export function vendorKey(name: string | null | undefined): string {
  return (name ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
}

/** The name as it should be stored on a NEW vendor (trimmed, single-spaced). */
export function cleanVendorName(name: string | null | undefined): string {
  return (name ?? '').trim().replace(/\s+/g, ' ')
}

/** Names that are not a vendor: blank, or the dropzone's "couldn't read it". */
export function isLinkableVendorName(name: string | null | undefined): boolean {
  const k = vendorKey(name)
  return k !== '' && k !== 'unknown vendor'
}

export interface VendorRef {
  id: string
  name: string
}

/** The existing vendor this name belongs to, or null (→ create one). */
export function findVendor<T extends VendorRef>(vendors: T[], name: string | null | undefined): T | null {
  const k = vendorKey(name)
  if (!k) return null
  return vendors.find((v) => vendorKey(v.name) === k) ?? null
}

// ── Backfill: bills saved before 144 → vendors ──────────────────────────────

export interface BackfillBill {
  id: string
  org_id: string | null
  vendor_name: string | null
  vendor_id: string | null
}
export interface BackfillVendor extends VendorRef {
  org_id: string | null
}
export interface BackfillPlan {
  /** Vendors to create — one per org + name key, spelled the way most bills spell it. */
  create: { org_id: string; name: string; key: string }[]
  /** Bills to stamp: with an existing vendor's id, or the key of one in `create`. */
  link: { billId: string; org_id: string; vendorId: string | null; key: string }[]
  alreadyLinked: number
  /** Blank / "Unknown vendor" / no org — left alone. */
  skipped: number
}

/** Pure: what the backfill would do. Linked bills are never touched, so a
 *  second run after --apply plans nothing. */
export function planVendorBackfill(vendors: BackfillVendor[], bills: BackfillBill[]): BackfillPlan {
  const plan: BackfillPlan = { create: [], link: [], alreadyLinked: 0, skipped: 0 }
  const spellings = new Map<string, Map<string, number>>() // org|key → spelling → count
  for (const b of bills) {
    if (b.vendor_id) { plan.alreadyLinked++; continue }
    if (!b.org_id || !isLinkableVendorName(b.vendor_name)) { plan.skipped++; continue }
    const key = vendorKey(b.vendor_name)
    const hit = findVendor(vendors.filter((v) => v.org_id === b.org_id), b.vendor_name)
    plan.link.push({ billId: b.id, org_id: b.org_id, vendorId: hit?.id ?? null, key })
    if (!hit) {
      const k = `${b.org_id}|${key}`
      const m = spellings.get(k) ?? new Map<string, number>()
      const name = cleanVendorName(b.vendor_name)
      m.set(name, (m.get(name) ?? 0) + 1)
      spellings.set(k, m)
    }
  }
  for (const [k, m] of spellings) {
    const [org_id, key] = [k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)]
    const name = [...m.entries()].sort((a, b) => b[1] - a[1])[0][0]
    plan.create.push({ org_id, name, key })
  }
  return plan
}

// ── The ledger, per vendor ──────────────────────────────────────────────────

export interface VendorBill {
  id: string
  vendor_id: string | null
  project_id: string | null
  project_name: string | null
  invoice_number: string | null
  invoice_date: string | null
  amount: number
  created_at: string
}

export interface VendorStats {
  totalSpend: number
  invoiceCount: number
  /** Latest invoice_date (falls back to the day it was entered). */
  lastInvoiceDate: string | null
  /** Newest first. */
  bills: VendorBill[]
}

const billDay = (b: VendorBill) => b.invoice_date || (b.created_at || '').slice(0, 10) || ''

export function vendorStats(bills: VendorBill[]): Map<string, VendorStats> {
  const out = new Map<string, VendorStats>()
  for (const b of bills) {
    if (!b.vendor_id) continue
    let s = out.get(b.vendor_id)
    if (!s) {
      s = { totalSpend: 0, invoiceCount: 0, lastInvoiceDate: null, bills: [] }
      out.set(b.vendor_id, s)
    }
    s.totalSpend = Math.round((s.totalSpend + (Number(b.amount) || 0)) * 100) / 100
    s.invoiceCount += 1
    s.bills.push(b)
  }
  for (const s of out.values()) {
    s.bills.sort((a, b) => billDay(b).localeCompare(billDay(a)))
    s.lastInvoiceDate = s.bills.length ? billDay(s.bills[0]) || null : null
  }
  return out
}

/** Search box: every text field on the vendor. */
export function vendorMatches(v: Record<string, unknown>, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return ['name', 'contactName', 'phone', 'email', 'address', 'website', 'paymentTerms', 'accountNumber', 'notes'].some(
    (k) => String(v[k] ?? '').toLowerCase().includes(q),
  )
}
