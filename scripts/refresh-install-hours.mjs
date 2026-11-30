// ============================================================================
// refresh-install-hours.mjs — one-shot: pull install prefill hours into the
// already-stored capacity cards (bug fixed 2026-11-30, commit 4b61542).
// ============================================================================
//   npx tsx scripts/refresh-install-hours.mjs            # DRY RUN — prints the plan, writes NOTHING
//   npx tsx scripts/refresh-install-hours.mjs --apply    # writes to prod
//   npx tsx scripts/refresh-install-hours.mjs --org=<orgId>   # limit to one org
//
// Stored `project_month_allocations.department_hours` / `hours_allocated` froze
// at drop-time, so they miss the install prefill hours the loaders now include.
// This mirrors the per-card "Refresh hours from estimate" (refreshAllocationHours
// in app/(app)/capacity/page.tsx) for the NON-SPLIT case EXACTLY:
//   hours_allocated   = round(loadProjectDeptHours().totalHours, 2)
//   department_hours  = the fresh dept map (null when empty)
//   hours_refreshed_at = now
// ⛔ SPLIT allocations (split_group_id set AND split_total > 1) are LEFT ALONE —
//    their slices carry sliced dept hours; refresh those by hand (it regroups).
// ⛔ A card whose estimate now reads 0h is SKIPPED, never zeroed (guards against
//    a transient/empty read wiping real hours).
// Like every refresh, this pulls the CURRENT estimate, so a card also catches
// any OTHER estimate edits made since it was dropped — review the dry run.
// ============================================================================
import fs from 'fs'

const env = Object.fromEntries(
  fs
    .readFileSync('.env.local', 'utf8')
    .split('\n')
    .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
    .map((l) => {
      const i = l.indexOf('=')
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, '')]
    }),
)
const URL = env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE = env.SUPABASE_SERVICE_ROLE_KEY
if (!URL || !SERVICE) {
  console.error('Need NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in .env.local')
  process.exit(1)
}

// loadProjectDeptHours uses the lib client — point it at the service role so it
// reads every org's estimate past RLS. Must be set BEFORE the dynamic import.
process.env.NEXT_PUBLIC_SUPABASE_URL = URL
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = SERVICE

const APPLY = process.argv.includes('--apply')
const orgArg = (process.argv.find((a) => a.startsWith('--org=')) || '').split('=')[1] || null

const { createClient } = await import('@supabase/supabase-js')
const { loadProjectDeptHours } = await import('../lib/project-hours.ts')
const sb = createClient(URL, SERVICE)

let q = sb
  .from('project_month_allocations')
  .select(
    'id, org_id, project_id, month_date, hours_allocated, department_hours, split_group_id, split_total, projects(name)',
  )
if (orgArg) q = q.eq('org_id', orgArg)
const { data: allocs, error } = await q
if (error) {
  console.error('read failed:', error.message)
  process.exit(1)
}

// Org names for readable output (a nested orgs embed is ambiguous on this schema).
const { data: orgRows } = await sb.from('orgs').select('id, name')
const orgName = Object.fromEntries((orgRows || []).map((o) => [o.id, o.name]))

const isSplit = (a) => !!a.split_group_id && (Number(a.split_total) || 1) > 1
const nonSplit = (allocs || []).filter((a) => !isSplit(a))
console.log(
  `${(allocs || []).length} allocation(s)${orgArg ? ' (org ' + orgArg + ')' : ''} · ${nonSplit.length} non-split · ${
    (allocs || []).length - nonSplit.length
  } split (left alone)\n`,
)

const cache = new Map()
const fresh = async (o, p) => {
  const k = o + ':' + p
  if (!cache.has(k)) cache.set(k, await loadProjectDeptHours(o, p))
  return cache.get(k)
}

let changed = 0,
  same = 0,
  skipped = 0,
  writes = 0,
  failed = 0
const now = new Date().toISOString()
for (const a of nonSplit) {
  const f = await fresh(a.org_id, a.project_id)
  if (!(f.totalHours > 0)) {
    skipped++
    continue // never zero a card from an empty/failed read
  }
  const hrs = Math.round(f.totalHours * 100) / 100
  const before = Number(a.hours_allocated) || 0
  const delta = Math.round((hrs - before) * 100) / 100
  if (Math.abs(delta) < 0.01) {
    same++
    continue
  }
  changed++
  const label = `${orgName[a.org_id] || a.org_id.slice(0, 8)} · ${a.projects?.name || a.project_id.slice(0, 8)} · ${a.month_date}`
  console.log(`  ${label}: ${before}h → ${hrs}h  (${delta > 0 ? '+' : ''}${delta})`)
  if (APPLY) {
    const freshMap = Object.keys(f.deptHours).length > 0 ? f.deptHours : null
    const { error: uerr } = await sb
      .from('project_month_allocations')
      .update({ hours_allocated: hrs, department_hours: freshMap, hours_refreshed_at: now })
      .eq('id', a.id)
    if (uerr) {
      failed++
      console.log('    ✗ ' + uerr.message)
    } else writes++
  }
}

console.log(
  `\n${changed} card(s) would change · ${same} already current · ${skipped} skipped (estimate reads 0 — refresh by hand if real)`,
)
console.log(
  APPLY
    ? `APPLIED: ${writes} updated${failed ? ' · ' + failed + ' FAILED' : ''}`
    : 'DRY RUN — re-run with --apply to write. Split cards are never touched.',
)
process.exit(failed ? 1 : 0)
