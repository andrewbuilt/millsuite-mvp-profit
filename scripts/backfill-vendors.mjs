// ============================================================================
// backfill-vendors.mjs — one-shot: bills saved before 144 get a vendor
// ============================================================================
//   npx tsx scripts/backfill-vendors.mjs            # DRY RUN — prints the plan, writes NOTHING
//   npx tsx scripts/backfill-vendors.mjs --apply    # writes to prod
//   npx tsx scripts/backfill-vendors.mjs --org=<orgId>
//
// ⛔ Run migration 144 first (it adds invoices.vendor_id).
//
// Every bill on the material ledger (`invoices`) with no vendor_id: match its
// vendor_name to a vendor in the same org (case + spacing ignored — the same
// lib/vendor-match rule a new bill uses); no match → create a bare vendor
// (name only), spelled the way most of its bills spell it. Then stamp
// vendor_id. vendor_name is never changed. Blank and "Unknown vendor" bills
// are left alone. Idempotent: linked bills are skipped, so a second run plans
// nothing.
// ============================================================================
import fs from 'fs'
import { createClient } from '@supabase/supabase-js'
import { planVendorBackfill, findVendor } from '../lib/vendor-match.ts'

const env = Object.fromEntries(
  fs
    .readFileSync('.env.local', 'utf8')
    .split('\n')
    .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
)
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)
const APPLY = process.argv.includes('--apply')
const ORG = process.argv.find((a) => a.startsWith('--org='))?.slice(6)

let bq = db.from('invoices').select('id, org_id, vendor_name, vendor_id')
if (ORG) bq = bq.eq('org_id', ORG)
const { data: bills, error: bErr } = await bq
if (bErr) {
  console.log(/vendor_id/.test(bErr.message) ? '⛔ invoices.vendor_id does not exist — run migration 144 first.' : `⛔ ${bErr.message}`)
  process.exit(1)
}
const readVendors = async () => {
  let q = db.from('vendors').select('id, org_id, name')
  if (ORG) q = q.eq('org_id', ORG)
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return data
}

const plan = planVendorBackfill(await readVendors(), bills)
const toExisting = plan.link.filter((l) => l.vendorId).length
console.log(`${APPLY ? 'APPLY' : 'DRY RUN (nothing written)'}${ORG ? ` · org ${ORG}` : ''}`)
console.log(`bills on the ledger:        ${bills.length}`)
console.log(`  already linked:           ${plan.alreadyLinked}`)
console.log(`  left alone (no name/org): ${plan.skipped}`)
console.log(`  to link:                  ${plan.link.length}  (${toExisting} to an existing vendor, ${plan.link.length - toExisting} to a new one)`)
console.log(`vendors to create:          ${plan.create.length}`)
for (const c of plan.create) {
  const n = plan.link.filter((l) => l.org_id === c.org_id && l.key === c.key).length
  console.log(`   + ${c.name}  (${n} bill${n === 1 ? '' : 's'})  org ${c.org_id.slice(0, 8)}`)
}
if (!APPLY) {
  console.log('\nRe-run with --apply to write.')
  process.exit(0)
}

let created = 0
for (const c of plan.create) {
  const { error } = await db.from('vendors').insert({ org_id: c.org_id, name: c.name })
  if (error && error.code !== '23505') { console.log(`❌ create ${c.name}: ${error.message}`); process.exit(1) }
  if (!error) created++
}
const vendors = await readVendors()
let linked = 0
for (const l of plan.link) {
  const vendorId = l.vendorId ?? findVendor(vendors.filter((v) => v.org_id === l.org_id), l.key)?.id
  if (!vendorId) { console.log(`❌ no vendor for bill ${l.billId}`); continue }
  // Re-check "still unlinked" on the write, so a bill someone linked meanwhile is left alone.
  const { data, error } = await db.from('invoices').update({ vendor_id: vendorId }).eq('id', l.billId).is('vendor_id', null).select('id')
  if (error) { console.log(`❌ link ${l.billId}: ${error.message}`); continue }
  linked += data.length
}
console.log(`\ncreated ${created} vendor${created === 1 ? '' : 's'} · linked ${linked} bill${linked === 1 ? '' : 's'}`)
