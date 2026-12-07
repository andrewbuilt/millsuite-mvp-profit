'use client'

// ============================================================================
// VendorsBoard — /vendors: who we buy from (STATE scope 2026-12-07).
// ============================================================================
// The `vendors` table (001) finally gets a page. It fills two ways:
//   · saving a bill (dropzone or the Material modal's row form) links it to a
//     vendor, creating a bare one when the name is new — lib/vendors.ensureVendor
//   · "Add vendor" here
// Click a row to open it: every field is editable, and under them is what the
// material ledger (`invoices`, linked by migration 144) says about that vendor
// — total spend, how many invoices, the last one, and the recent ones with a
// link to each job.
//
// ⛔ NO MERGE / DEDUPE UI IN V1 (the scope's call). Names match ignoring case
// and spacing, so the common fork can't happen; "Rugby" vs "Rugby
// Architectural" still makes two.
// ⛔ Archive never deletes — bills point at these rows.
// ============================================================================

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ChevronDown, ChevronRight, Plus, Search } from 'lucide-react'
import type { Vendor, VendorInput, VendorsLoad } from '@/lib/vendors'
import { vendorMatches, vendorStats, type VendorBill, type VendorStats } from '@/lib/vendor-match'
import { normalizeLinkUrl } from '@/lib/task-links'

const money = (n: number) =>
  `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

function day(d: string | null) {
  if (!d) return '—'
  const [y, m, dd] = d.slice(0, 10).split('-').map(Number)
  if (!y || !m || !dd) return d
  return new Date(y, m - 1, dd).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

const RECENT = 8

/** Where the board reads and writes. The page passes lib/vendors; the
 *  /dev/vendors fixture passes an in-memory copy. */
export interface VendorStore {
  load: () => Promise<VendorsLoad>
  create: (input: VendorInput) => Promise<unknown>
  update: (id: string, patch: Partial<VendorInput> & { active?: boolean }) => Promise<unknown>
}

export default function VendorsBoard({ store }: { store: VendorStore | null }) {
  const [vendors, setVendors] = useState<Vendor[]>([])
  const [bills, setBills] = useState<VendorBill[]>([])
  const [loading, setLoading] = useState(true)
  const [needsMigration, setNeedsMigration] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [adding, setAdding] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    if (!store) return
    const res = await store.load()
    setVendors(res.vendors)
    setBills(res.bills)
    setNeedsMigration(res.needsMigration)
    setError(res.error)
    setLoading(false)
  }, [store])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const stats = useMemo(() => vendorStats(bills), [bills])
  const visible = useMemo(
    () =>
      vendors
        .filter((v) => (showArchived ? true : v.active))
        .filter((v) => vendorMatches(v as unknown as Record<string, unknown>, query)),
    [vendors, query, showArchived],
  )
  const archivedCount = vendors.filter((v) => !v.active).length

  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await refresh()
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
      <div className="min-h-screen bg-[#FAFAFA]">
        <div className="p-6 max-w-[1000px] mx-auto">
          <div className="flex items-center gap-3 mb-1 flex-wrap">
            <h1 className="text-[20px] font-semibold text-[#111]">Vendors</h1>
            {!adding && (
              <button
                onClick={() => {
                  setAdding(true)
                  setOpenId(null)
                }}
                className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#2563EB] text-white text-[12px] font-medium hover:bg-[#1D4ED8]"
              >
                <Plus className="w-3.5 h-3.5" /> Add vendor
              </button>
            )}
          </div>
          <p className="text-xs text-[#6B7280] mb-5">
            Who you buy from. A vendor is added here the first time you save one of their bills — or add one yourself.
          </p>

          {needsMigration && (
            <div className="mb-4 text-[12px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-md px-3 py-2">
              Vendors needs migration <code>144</code>. Until it runs, bills aren’t linked to vendors and spend won’t show here.
            </div>
          )}
          {error && (
            <div className="mb-4 text-[12px] text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-md px-3 py-2">
              {error}
            </div>
          )}

          <div className="flex items-center gap-2 mb-3 flex-wrap">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-3.5 h-3.5 text-[#9CA3AF] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name, contact, phone, email, terms, notes…"
                className="w-full pl-8 pr-3 py-1.5 text-sm border border-[#E5E7EB] rounded-lg bg-white focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            {archivedCount > 0 && (
              <button
                onClick={() => setShowArchived((v) => !v)}
                className={`px-2.5 py-1.5 rounded-lg border text-[11.5px] ${
                  showArchived
                    ? 'border-[#2563EB] bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'border-[#E5E7EB] bg-white text-[#6B7280] hover:bg-[#F9FAFB]'
                }`}
              >
                {showArchived ? 'Hide archived' : `Show archived (${archivedCount})`}
              </button>
            )}
          </div>

          {adding && (
            <div className="bg-white border border-[#E5E7EB] rounded-xl p-4 mb-3">
              <VendorForm
                busy={busy}
                saveLabel="Add vendor"
                onCancel={() => setAdding(false)}
                onSave={async (input) => {
                  if (await run(() => store!.create(input))) setAdding(false)
                }}
              />
            </div>
          )}

          <div className="bg-white border border-[#E5E7EB] rounded-xl overflow-hidden">
            <div className="hidden sm:grid grid-cols-[1fr_190px_120px_110px] gap-3 px-4 py-2 bg-[#F9FAFB] border-b border-[#E5E7EB] text-[10px] font-semibold text-[#9CA3AF] uppercase tracking-wider">
              <div>Vendor</div>
              <div>Phone / email</div>
              <div>Terms</div>
              <div className="text-right">Spend</div>
            </div>
            {loading ? (
              <div className="px-4 py-10 text-center text-[13px] text-[#9CA3AF] italic">Loading vendors…</div>
            ) : visible.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <div className="text-sm text-[#374151] font-medium">
                  {vendors.length === 0 ? 'No vendors yet.' : 'Nothing matches that.'}
                </div>
                <div className="text-xs text-[#9CA3AF] mt-1">
                  {vendors.length === 0
                    ? 'Save a vendor bill on a project and the vendor shows up here — or add one now.'
                    : 'The search looks at every field on the vendor.'}
                </div>
              </div>
            ) : (
              visible.map((v, i) => (
                <VendorRow
                  key={v.id}
                  vendor={v}
                  stats={stats.get(v.id)}
                  first={i === 0}
                  open={openId === v.id}
                  busy={busy}
                  onToggle={() => {
                    setOpenId(openId === v.id ? null : v.id)
                    setAdding(false)
                  }}
                  onSave={(input) => run(() => store!.update(v.id, input))}
                  onToggleArchive={() => run(() => store!.update(v.id, { active: !v.active }))}
                />
              ))
            )}
          </div>
        </div>
      </div>
  )
}

// ── One vendor: the row, and the detail under it when open ──────────────────

function VendorRow({
  vendor: v,
  stats,
  first,
  open,
  busy,
  onToggle,
  onSave,
  onToggleArchive,
}: {
  vendor: Vendor
  stats: VendorStats | undefined
  first: boolean
  open: boolean
  busy: boolean
  onToggle: () => void
  onSave: (input: VendorInput) => Promise<boolean>
  onToggleArchive: () => void
}) {
  const [saved, setSaved] = useState(false)
  const site = v.website ? normalizeLinkUrl(v.website) : null
  return (
    <div className={`${first ? '' : 'border-t border-[#F3F4F6]'} ${v.active ? '' : 'opacity-60'}`}>
      <button
        onClick={onToggle}
        className="w-full text-left grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_190px_120px_110px] gap-3 px-4 py-3 hover:bg-[#FAFAFA] transition-colors items-center"
      >
        <div className="min-w-0 flex items-center gap-2">
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 text-[#9CA3AF] flex-shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[#9CA3AF] flex-shrink-0" />
          )}
          <span className="text-[14px] font-medium text-[#111] truncate">{v.name}</span>
          {!v.active && (
            <span className="text-[9.5px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#F3F4F6] text-[#6B7280]">
              Archived
            </span>
          )}
        </div>
        <div className="hidden sm:block text-[12.5px] text-[#374151] truncate">
          {v.phone || v.email ? [v.phone, v.email].filter(Boolean).join(' · ') : <span className="text-[#D1D5DB]">—</span>}
        </div>
        <div className="hidden sm:block text-[12.5px] text-[#374151] truncate">
          {v.paymentTerms || <span className="text-[#D1D5DB]">—</span>}
        </div>
        <div className="text-right text-[12.5px] font-mono tabular-nums text-[#111]">
          {stats ? money(stats.totalSpend) : <span className="text-[#D1D5DB]">—</span>}
        </div>
      </button>

      {open && (
        <div className="px-4 pb-4 pt-1 bg-[#FCFCFD] border-t border-[#F3F4F6]">
          <div className="grid grid-cols-3 gap-3 my-3">
            <Stat label="Total spend" value={stats ? money(stats.totalSpend) : '$0.00'} />
            <Stat label="Invoices" value={String(stats?.invoiceCount ?? 0)} />
            <Stat label="Last invoice" value={day(stats?.lastInvoiceDate ?? null)} />
          </div>

          <VendorForm
            key={v.id}
            initial={v}
            busy={busy}
            saveLabel={saved ? 'Saved ✓' : 'Save'}
            onSave={async (input) => {
              setSaved(await onSave(input))
            }}
            onDirty={() => setSaved(false)}
            extra={
              <>
                {site && (
                  <a href={site} target="_blank" rel="noopener noreferrer" className="text-[11.5px] text-[#2563EB] hover:underline">
                    Open website
                  </a>
                )}
                <button
                  onClick={onToggleArchive}
                  disabled={busy}
                  title={v.active ? 'Hide it from the list. Nothing is deleted; its bills stay linked.' : 'Put it back in the list.'}
                  className="ml-auto text-[11.5px] text-[#6B7280] hover:text-[#111] disabled:opacity-50"
                >
                  {v.active ? 'Archive' : 'Restore'}
                </button>
              </>
            }
          />

          <div className="mt-4">
            <div className="text-[10px] uppercase tracking-wider text-[#9CA3AF] font-semibold mb-1.5">Recent invoices</div>
            {!stats || stats.bills.length === 0 ? (
              <div className="text-[12.5px] text-[#9CA3AF] italic">No bills from this vendor yet.</div>
            ) : (
              <div className="border border-[#E5E7EB] rounded-lg overflow-hidden bg-white">
                {stats.bills.slice(0, RECENT).map((b, i) => (
                  <div
                    key={b.id}
                    className={`grid grid-cols-[100px_1fr_110px_100px] gap-3 px-3 py-2 text-[12.5px] items-center ${i === 0 ? '' : 'border-t border-[#F3F4F6]'}`}
                  >
                    <div className="text-[#6B7280]">{day(b.invoice_date || b.created_at)}</div>
                    <div className="min-w-0 truncate">
                      {b.project_id ? (
                        <Link href={`/projects/${b.project_id}`} className="text-[#2563EB] hover:underline">
                          {b.project_name || 'Project'}
                        </Link>
                      ) : (
                        <span className="text-[#9CA3AF]">No project</span>
                      )}
                    </div>
                    <div className="font-mono text-[#6B7280] truncate">{b.invoice_number ? `#${b.invoice_number}` : ''}</div>
                    <div className="text-right font-mono tabular-nums text-[#111]">{money(b.amount)}</div>
                  </div>
                ))}
                {stats.bills.length > RECENT && (
                  <div className="px-3 py-2 text-[11.5px] text-[#9CA3AF] border-t border-[#F3F4F6]">
                    + {stats.bills.length - RECENT} older
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-white border border-[#E5E7EB] rounded-lg px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-[#9CA3AF] font-semibold">{label}</div>
      <div className="text-[15px] font-semibold text-[#111] font-mono tabular-nums mt-0.5">{value}</div>
    </div>
  )
}

// ── Add / edit: every field the vendors table has ───────────────────────────

const FIELDS: { key: keyof VendorInput; label: string; placeholder: string; wide?: boolean }[] = [
  { key: 'name', label: 'Vendor name', placeholder: 'Rugby Architectural', wide: true },
  { key: 'contactName', label: 'Contact', placeholder: 'Dave at the counter' },
  { key: 'phone', label: 'Phone', placeholder: '(813) 555-0199' },
  { key: 'email', label: 'Email', placeholder: 'orders@vendor.com' },
  { key: 'website', label: 'Website', placeholder: 'vendor.com' },
  { key: 'paymentTerms', label: 'Payment terms', placeholder: 'Net 30' },
  { key: 'accountNumber', label: 'Our account #', placeholder: '44812' },
  { key: 'address', label: 'Address', placeholder: '4301 Hillsborough Ave, Tampa FL', wide: true },
  { key: 'notes', label: 'Notes', placeholder: 'Delivers Tuesdays. Min order $250.', wide: true },
]

function VendorForm({
  initial,
  busy,
  saveLabel,
  onSave,
  onCancel,
  onDirty,
  extra,
}: {
  initial?: Vendor
  busy: boolean
  saveLabel: string
  onSave: (input: VendorInput) => Promise<void>
  onCancel?: () => void
  onDirty?: () => void
  extra?: React.ReactNode
}) {
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(FIELDS.map((f) => [f.key, (initial?.[f.key as keyof Vendor] as string | null) ?? ''])),
  )
  const field =
    'w-full px-2.5 py-1.5 text-sm border border-[#E5E7EB] rounded-lg bg-white focus:outline-none focus:border-[#2563EB]'

  return (
    <div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {FIELDS.map((f) => (
          <div key={f.key} className={f.wide ? 'sm:col-span-2' : ''}>
            <label className="block text-[10px] uppercase tracking-wider text-[#9CA3AF] font-semibold mb-1">{f.label}</label>
            <input
              autoFocus={!initial && f.key === 'name'}
              value={draft[f.key]}
              onChange={(e) => {
                setDraft({ ...draft, [f.key]: e.target.value })
                onDirty?.()
              }}
              placeholder={f.placeholder}
              className={field}
            />
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button
          disabled={busy || !draft.name.trim()}
          onClick={() => void onSave(draft as unknown as VendorInput)}
          className="px-3 py-1.5 rounded-lg bg-[#2563EB] text-white text-xs font-medium hover:bg-[#1D4ED8] disabled:opacity-50"
        >
          {busy ? 'Saving…' : saveLabel}
        </button>
        {onCancel && (
          <button onClick={onCancel} className="px-3 py-1.5 rounded-lg border border-[#E5E7EB] text-[#374151] text-xs hover:bg-[#F9FAFB]">
            Cancel
          </button>
        )}
        {extra}
      </div>
    </div>
  )
}
