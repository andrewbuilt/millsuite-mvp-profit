// ============================================================================
// verify-vendors.mjs — the vendor database links every bill through one path
// ============================================================================
// Run: npx tsx scripts/verify-vendors.mjs      (pure + static; a read-only
//      live section runs when .env.local is present)
// ============================================================================
import fs from 'fs'
import { execSync } from 'child_process'
import { createClient } from '@supabase/supabase-js'
import { vendorKey, cleanVendorName, isLinkableVendorName, findVendor, planVendorBackfill, vendorStats, vendorMatches } from '../lib/vendor-match.ts'

let bad = 0
const ck = (label, ok) => { if (!ok) bad++; console.log(`${ok ? '✅' : '❌'} ${label}`) }
const read = (f) => fs.readFileSync(f, 'utf8')
const grep = (pat, where) => { try { return execSync(`grep -rnE "${pat}" ${where} --include='*.ts' --include='*.tsx'`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean) } catch { return [] } }

// ── The matcher ──
ck('"ABC Supply" and "abc supply" are one vendor', vendorKey('ABC Supply') === vendorKey('abc supply'))
ck('leading/trailing/double spaces ignored', vendorKey('  ABC   Supply ') === 'abc supply')
ck('a new vendor is stored trimmed + single-spaced, case kept', cleanVendorName('  Rugby   Architectural ') === 'Rugby Architectural')
ck('blank and "Unknown vendor" never become vendors', !isLinkableVendorName('  ') && !isLinkableVendorName('Unknown vendor') && !isLinkableVendorName(null) && isLinkableVendorName('Rugby'))
const vs = [{ id: 'v1', name: 'ABC Supply' }, { id: 'v2', name: 'Rugby Architectural' }]
ck('case-variant finds the existing vendor (no fork)', findVendor(vs, 'abc  SUPPLY')?.id === 'v1')
ck('a different name finds nothing (→ create)', findVendor(vs, 'Rugby') === null)

// ── Both save paths go through the one matcher ──
const pe = read('lib/project-expenses.ts')
ck('createExpense links through ensureVendor', /export async function createExpense[\s\S]*?ensureVendor\(input\.orgId, input\.vendorName\)/.test(pe))
ck('updateExpense re-links a renamed vendor', /export async function updateExpense[\s\S]*?ensureVendor\(orgId, patch\.vendorName\)/.test(pe))
ck('a bill still saves pre-144 (retry without vendor_id)', (pe.match(/delete row\.vendor_id/g) || []).length === 2)
ck('parse path saves via createExpense', /createExpense\(\{[\s\S]*?source: 'parsed'/.test(read('components/invoice-parser.tsx')))
ck('manual path saves via createExpense', /createExpense\(/.test(read('components/project/MaterialModal.tsx')))
const inserts = grep("from\\('invoices'\\)\\.insert|from\\('invoices'\\)[^;]*\\.insert", 'lib app components')
const insertFiles = [...new Set(grep("\\.from\\('invoices'\\)", 'lib app components').map((l) => l.split(':')[0]))]
const writers = insertFiles.filter((f) => /from\('invoices'\)[\s\S]{0,40}\.insert\(/.test(read(f)))
ck(`lib/project-expenses is the only file that inserts into invoices (${writers.join(', ') || 'none'})`, writers.length === 1 && writers[0] === 'lib/project-expenses.ts')
const vl = read('lib/vendors.ts')
ck('ensureVendor uses findVendor, creates name-only, survives a unique-index race', /findVendor\(await read\(\), vendorName\)/.test(vl) && /insert\(\{ org_id: orgId, name: cleanVendorName\(vendorName\) \}\)/.test(vl) && /23505/.test(vl))
ck('ensureVendor never throws (returns null)', /catch \(e\) \{[\s\S]*?return null/.test(vl))
ck('vendor writes select the row back', (vl.match(/\.select\(COLUMNS\)/g) || []).length >= 3)

// ── Backfill ──
const bills = [
  { id: 'b1', org_id: 'o1', vendor_name: 'ABC Supply', vendor_id: null },
  { id: 'b2', org_id: 'o1', vendor_name: 'abc supply ', vendor_id: null },
  { id: 'b3', org_id: 'o1', vendor_name: 'ABC Supply', vendor_id: null },
  { id: 'b4', org_id: 'o1', vendor_name: 'Rugby Architectural', vendor_id: null },
  { id: 'b5', org_id: 'o2', vendor_name: 'ABC Supply', vendor_id: null },
  { id: 'b6', org_id: 'o1', vendor_name: 'Unknown vendor', vendor_id: null },
  { id: 'b7', org_id: 'o1', vendor_name: 'Done Co', vendor_id: 'vX' },
]
const p1 = planVendorBackfill([{ id: 'v2', org_id: 'o1', name: 'rugby architectural' }], bills)
ck('backfill: one vendor per org + name (2 created: ABC in o1, ABC in o2)', p1.create.length === 2)
ck('backfill: the commonest spelling wins', p1.create.find((c) => c.org_id === 'o1')?.name === 'ABC Supply')
ck('backfill: matches an existing vendor, case-insensitively', p1.link.find((l) => l.billId === 'b4')?.vendorId === 'v2')
ck('backfill: 5 to link, 1 already linked, 1 left alone', p1.link.length === 5 && p1.alreadyLinked === 1 && p1.skipped === 1)
const after = bills.map((b) => (b.vendor_id || !isLinkableVendorName(b.vendor_name) ? b : { ...b, vendor_id: 'linked' }))
const p2 = planVendorBackfill([{ id: 'v2', org_id: 'o1', name: 'rugby architectural' }, { id: 'v3', org_id: 'o1', name: 'ABC Supply' }, { id: 'v4', org_id: 'o2', name: 'ABC Supply' }], after)
ck('backfill is idempotent: a second run plans nothing', p2.create.length === 0 && p2.link.length === 0)
const bf = read('scripts/backfill-vendors.mjs')
ck('backfill script: dry run by default, guarded write', /const APPLY = process\.argv\.includes\('--apply'\)/.test(bf) && /\.is\('vendor_id', null\)/.test(bf))

// ── Ledger stats ──
const st = vendorStats([
  { id: '1', vendor_id: 'v1', project_id: 'p', project_name: 'P', invoice_number: '1', invoice_date: '2026-11-01', amount: 100.1, created_at: '2026-11-02T00:00:00Z' },
  { id: '2', vendor_id: 'v1', project_id: 'p', project_name: 'P', invoice_number: '2', invoice_date: '2026-11-20', amount: 200.2, created_at: '2026-11-21T00:00:00Z' },
  { id: '3', vendor_id: null, project_id: 'p', project_name: 'P', invoice_number: '3', invoice_date: '2026-11-25', amount: 999, created_at: '' },
]).get('v1')
ck('stats: total 300.30, 2 invoices, last 2026-11-20, newest first', st.totalSpend === 300.3 && st.invoiceCount === 2 && st.lastInvoiceDate === '2026-11-20' && st.bills[0].id === '2')
ck('search covers phone + terms', vendorMatches({ name: 'X', phone: '813-555', paymentTerms: 'Net 30' }, 'net 30') && vendorMatches({ name: 'X', phone: '813-555' }, '555') && !vendorMatches({ name: 'X' }, 'zzz'))

// ── Wiring ──
const mig = read('db/migrations/144_vendor_link.sql')
ck('144: vendor_id on invoices, idempotent, reloads schema', /ADD COLUMN IF NOT EXISTS vendor_id uuid NULL REFERENCES public\.vendors\(id\)/.test(mig) && /NOTIFY pgrst, 'reload schema';\s*$/.test(mig))
ck('144: vendors gets RLS + own-org policy', /ALTER TABLE public\.vendors ENABLE ROW LEVEL SECURITY/.test(mig) && /org_id = public\.current_org_id\(\)/.test(mig))
ck('144: unique index mirrors vendorKey', /lower\(regexp_replace\(btrim\(name\), '\\s\+', ' ', 'g'\)\)/.test(mig))
ck('/vendors is in the nav and is a reserved slug', /href: '\/vendors'/.test(read('components/top-nav.tsx')) && /'vendors',/.test(read('lib/reserved-slugs.ts')))
ck('archive = active flag; the page never deletes a vendor', !/\.delete\(/.test(vl) && !/\.delete\(/.test(read('components/vendors/VendorsBoard.tsx')))
const route = read('app/api/parse-invoice/route.ts') + read('lib/invoice-extract.ts')
ck('parser: retired model + pdf beta header gone', !/model: 'claude-sonnet-4-5'/.test(route) && /model: INVOICE_MODEL/.test(route) && !/'anthropic-beta'/.test(route) && /INVOICE_MODEL = 'claude-haiku-5-5'/.test(route))

// ── Live (read-only) ──
if (fs.existsSync('.env.local')) {
  const env = Object.fromEntries(read('.env.local').split('\n').filter((l) => l.includes('=') && !l.trim().startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]))
  const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)
  const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const col = await admin.from('invoices').select('id, vendor_id')
  if (col.error) console.log('⏳ live: invoices.vendor_id not there yet — migration 144 not run (not a failure)')
  else {
    const { count } = await admin.from('vendors').select('*', { count: 'exact', head: true })
    const a = await anon.from('vendors').select('id').limit(1)
    const unlinked = col.data.filter((r) => !r.vendor_id).length
    console.log(`ℹ️  live: ${count} vendors · ${col.data.length} bills, ${unlinked} unlinked`)
    if (count > 0) ck('live: the public key reads 0 vendors', !a.error ? a.data.length === 0 : true)
    else console.log('⏳ live: vendors is empty, so the public-key check proves nothing yet — re-run after the backfill')
  }
}

console.log(bad ? `\n❌ ${bad} failed` : '\n✅ verify-vendors PASS')
process.exit(bad ? 1 : 0)
