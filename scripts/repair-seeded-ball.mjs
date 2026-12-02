// ============================================================================
// repair-seeded-ball.mjs — one-shot: callouts the old seed left "Waiting on
// you" go back to the shop (bug fixed 2026-12-02; rule in lib/approval-ball).
// ============================================================================
//   npx tsx scripts/repair-seeded-ball.mjs            # DRY RUN — prints the plan, writes NOTHING
//   npx tsx scripts/repair-seeded-ball.mjs --apply    # writes to prod
//   npx tsx scripts/repair-seeded-ball.mjs --org=<orgId>   # limit to one org
//
// The seed used to create client-decision callouts with ball_in_court='client'
// before anything was submitted. New ones now start with the shop; this moves
// the ones already in the database.
//
// MOVED:   state = 'pending' AND ball_in_court = 'client' AND NO item_revisions
//          rows at all AND not deleted  →  ball_in_court = 'shop'.
// ⛔ LEFT ALONE, always: anything in review or approved; anything with ANY
//    history (a submittal, an approval, a change request, a material change —
//    a person or a submittal put the ball where it is); deleted callouts.
//    Those are listed, never changed.
// Only ball_in_court (+ updated_at) is written. state, last_state_change_at and
// history are untouched. Idempotent: a second run finds nothing to move.
// ============================================================================
import fs from 'fs'
import { createClient } from '@supabase/supabase-js'
import { ballRepairVerdict, SEEDED_BALL } from '../lib/approval-ball.ts'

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
const APPLY = process.argv.includes('--apply')
const orgArg = (process.argv.find((a) => a.startsWith('--org=')) || '').split('=')[1] || null
const sb = createClient(URL, SERVICE)
const die = (what, error) => { console.error(`${what}: ${error.message}`); process.exit(1) }

/** Every not-approved callout whose ball is with the client, paged. */
async function withClient() {
  const out = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb
      .from('approval_items')
      .select('id, subproject_id, label, state, ball_in_court, dismissed_at')
      .eq('ball_in_court', 'client')
      .neq('state', 'approved')
      .order('id')
      .range(from, from + 999)
    if (error) die('read approval_items', error)
    out.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return out
}
async function inChunks(table, cols, col, ids) {
  const out = []
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await sb.from(table).select(cols).in(col, ids.slice(i, i + 150))
    if (error) die(`read ${table}`, error)
    out.push(...(data || []))
  }
  return out
}

let items = await withClient()
const subs = await inChunks('subprojects', 'id, name, project_id', 'id', [...new Set(items.map((i) => i.subproject_id))])
const projects = await inChunks('projects', 'id, name, org_id', 'id', [...new Set(subs.map((s) => s.project_id))])
const subById = new Map(subs.map((s) => [s.id, s]))
const projById = new Map(projects.map((p) => [p.id, p]))
const projectOf = (it) => projById.get(subById.get(it.subproject_id)?.project_id) || null
if (orgArg) items = items.filter((it) => projectOf(it)?.org_id === orgArg)

const revs = await inChunks('item_revisions', 'approval_item_id, action', 'approval_item_id', items.map((i) => i.id))
const revCount = new Map()
for (const r of revs) revCount.set(r.approval_item_id, (revCount.get(r.approval_item_id) || 0) + 1)

const where = (it) => `${projectOf(it)?.name || '(no project)'} › ${subById.get(it.subproject_id)?.name || '(no subproject)'} · ${it.label}`
const pile = { repair: [], has_history: [], dismissed: [], ok: [] }
for (const it of items) pile[ballRepairVerdict(it, revCount.get(it.id) || 0)].push(it)

console.log(`\n${APPLY ? 'APPLY' : 'DRY RUN (nothing is written)'}${orgArg ? ` · org ${orgArg}` : ' · every org'}`)
console.log(`\nBEFORE — callouts reading "Waiting on you" (ball with the client, not approved): ${items.length}`)
console.log(`  ${pile.ok.length}  in review — really submitted, really with the client. Untouched.`)
console.log(`  ${pile.repair.length}  pending, never submitted, no history → these move to the shop`)
console.log(`  ${pile.has_history.length}  pending but WITH history → left alone`)
console.log(`  ${pile.dismissed.length}  deleted callouts → left alone`)

if (pile.repair.length) {
  console.log('\nMoving to the shop, by project:')
  const byProject = new Map()
  for (const it of pile.repair) { const n = projectOf(it)?.name || '(no project)'; byProject.set(n, [...(byProject.get(n) || []), it]) }
  for (const [name, list] of [...byProject].sort()) {
    console.log(`  ${name} — ${list.length}`)
    for (const it of list) console.log(`      ${subById.get(it.subproject_id)?.name || '?'} · ${it.label}`)
  }
}
if (pile.has_history.length) {
  console.log('\nLeft alone (pending + ball with the client, but has history — look at these by hand):')
  for (const it of pile.has_history) console.log(`  ${where(it)}  [${revs.filter((r) => r.approval_item_id === it.id).map((r) => r.action).join(', ')}]`)
}

if (!APPLY) {
  console.log(`\nAFTER (if applied) — "Waiting on you": ${items.length - pile.repair.length}.  Re-run with --apply to write.\n`)
  process.exit(0)
}

let moved = 0
const now = new Date().toISOString()
const ids = pile.repair.map((i) => i.id)
for (let i = 0; i < ids.length; i += 150) {
  // The filters are repeated on the write: a callout submitted since the read stays put.
  const { data, error } = await sb
    .from('approval_items')
    .update({ ball_in_court: SEEDED_BALL, updated_at: now })
    .in('id', ids.slice(i, i + 150))
    .eq('state', 'pending')
    .eq('ball_in_court', 'client')
    .select('id')
  if (error) die('write approval_items', error)
  moved += (data || []).length
}
let after = await withClient()
if (orgArg) after = after.filter((it) => projectOf(it)?.org_id === orgArg)
console.log(`\nMoved ${moved} of ${ids.length}.`)
console.log(`AFTER — "Waiting on you": ${after.length} (expected ${items.length - pile.repair.length}).\n`)
process.exit(moved === ids.length ? 0 : 1)
