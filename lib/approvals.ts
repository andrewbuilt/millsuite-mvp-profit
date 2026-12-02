// ============================================================================
// approvals.ts — data access for pre-prod approval slots
// ============================================================================
// Implements the D1–D10 decisions from BUILD-PLAN.md against the schema in
// migrations/002_preprod_approval_schema.sql. This module covers Phase 1
// (slot read + state transitions + custom slot + linking). CO + drawings
// tracks live in their own modules (Phase 2 + 4).
// ============================================================================

import { supabase } from './supabase'
import { SEEDED_BALL } from './approval-ball'
import { recordProjectEvent } from './project-events'
import { PREFINISHED_FINISH_ID, type ComposerRateBook, type ComposerSlots } from './composer'
import { guessItemKind, normalizeItemKind, safeHttpUrl, type ItemKind } from './approval-kind'

// ── Types ──

export type ApprovalState = 'pending' | 'in_review' | 'approved'
export type BallInCourt = 'client' | 'shop' | 'vendor' | null

export type ItemRevisionAction =
  | 'submitted'
  | 'client_requested_change'
  | 'approved'
  | 'material_changed'

export interface ItemRevision {
  id: string
  approval_item_id: string
  action: ItemRevisionAction
  note: string | null
  actor_user_id: string | null
  /** Migration 135: the name a client typed in the approval portal. */
  actor_name?: string | null
  occurred_at: string
}

export interface ApprovalItem {
  id: string
  subproject_id: string
  source_estimate_line_id: string | null
  label: string
  rate_book_item_id: string | null
  rate_book_material_variant_id: string | null
  material: string | null
  finish: string | null
  is_custom: boolean
  // D7: custom-slot baseline (null on rate-book-sourced slots)
  custom_material_cost_per_lf: number | null
  custom_labor_hours_eng: number | null
  custom_labor_hours_cnc: number | null
  custom_labor_hours_assembly: number | null
  custom_labor_hours_finish: number | null
  custom_labor_hours_install: number | null
  linked_to_item_id: string | null
  state: ApprovalState
  last_state_change_at: string
  ball_in_court: BallInCourt
  /** Migration 032: explicit rev counter. Starts at 1; bumps on a fresh
   *  sample submission AND on CO-approval that touches an already-approved
   *  slot (post-sale dogfood pass). Replaces the prior submitted-count
   *  derivation, which under-reported the second case. */
  revision: number
  /** Migration 135: Finish / Hardware / Drawing / Other — the group this
   *  callout sits in here AND on the client's approval portal. */
  item_kind?: ItemKind | null
  /** Migration 135: a product link (hardware, mostly) the client can open. */
  link_url?: string | null
  created_at: string
  updated_at: string
  // Populated by loadApprovalItemsForSubproject
  revisions?: ItemRevision[]
}

// ── Reads ──

/**
 * Load every approval slot for a subproject, newest state-change first, with
 * all its item_revisions eager-loaded. Empty array if the subproject has no
 * slots yet (pre-sold or estimator flagged nothing).
 */
export async function loadApprovalItemsForSubproject(
  subprojectId: string
): Promise<ApprovalItem[]> {
  const { data: items, error: itemsError } = await supabase
    .from('approval_items')
    .select('*')
    .eq('subproject_id', subprojectId)
    .is('dismissed_at', null) // 122 — deleted callouts are tombstones
    .order('created_at', { ascending: true })

  if (itemsError) {
    console.error('loadApprovalItemsForSubproject items', itemsError)
    return []
  }
  if (!items || items.length === 0) return []

  const itemIds = items.map((i) => i.id)
  const { data: revs, error: revsError } = await supabase
    .from('item_revisions')
    .select('*')
    .in('approval_item_id', itemIds)
    .order('occurred_at', { ascending: true })

  if (revsError) {
    console.error('loadApprovalItemsForSubproject revs', revsError)
    // Return items without revisions rather than failing the whole load.
    return items as ApprovalItem[]
  }

  const byItem = new Map<string, ItemRevision[]>()
  for (const r of revs || []) {
    const bucket = byItem.get(r.approval_item_id) || []
    bucket.push(r as ItemRevision)
    byItem.set(r.approval_item_id, bucket)
  }

  return (items as ApprovalItem[]).map((i) => ({
    ...i,
    revisions: byItem.get(i.id) || [],
  }))
}

/**
 * Load other approval slots on the same project (across subprojects) that
 * share a label — used to populate the "link to existing slot?" suggestion
 * chip per D4.
 */
export async function loadLinkSuggestionsForLabel(
  projectId: string,
  label: string,
  excludeItemId?: string
): Promise<{ id: string; subproject_id: string; subproject_name: string; label: string; state: ApprovalState }[]> {
  // Join through subprojects to project_id. Supabase can do this implicitly
  // when we .select with foreign-key syntax.
  const { data, error } = await supabase
    .from('approval_items')
    .select('id, subproject_id, label, state, subprojects!inner(name, project_id)')
    .eq('label', label)
    .eq('subprojects.project_id', projectId)
    .is('dismissed_at', null)

  if (error) {
    console.error('loadLinkSuggestionsForLabel', error)
    return []
  }
  return (data || [])
    .filter((row: any) => row.id !== excludeItemId)
    .map((row: any) => ({
      id: row.id,
      subproject_id: row.subproject_id,
      subproject_name: row.subprojects?.name ?? '',
      label: row.label,
      state: row.state,
    }))
}

// ── State transitions ──
//
// Every transition writes an item_revisions audit row AND updates the slot's
// state, last_state_change_at, and ball_in_court per D5's rules:
//   client flips in when state → in_review
//   shop flips in when state → pending after a change request
//   ball clears on approved

interface TransitionArgs {
  actorUserId?: string
  note?: string
}

/**
 * pending/in_review → in_review via 'submitted'. Ball flips to client.
 */
export async function submitSample(
  itemId: string,
  args: TransitionArgs = {}
): Promise<void> {
  await applyTransition(itemId, {
    newState: 'in_review',
    action: 'submitted',
    newBallInCourt: 'client',
    ...args,
  })
}

/**
 * in_review → pending via 'client_requested_change'. Ball flips to shop.
 */
export async function requestChange(
  itemId: string,
  args: TransitionArgs = {}
): Promise<void> {
  await applyTransition(itemId, {
    newState: 'pending',
    action: 'client_requested_change',
    newBallInCourt: 'shop',
    ...args,
  })
}

/**
 * in_review → approved via 'approved'. Ball clears. Per D6, shop user marks
 * this on the client's behalf after verbal/email sign-off.
 *
 * Post-sale dogfood pass: spec-gated COs auto-finalize here. Any draft CO
 * with approval_item_id = itemId gets flipped to approved + its proposed
 * value applied to the spec + the underlying line. See
 * finalizeSpecCosOnApproval for the full contract. Best-effort — failure
 * logs but doesn't roll back the approval.
 */
export async function approve(
  itemId: string,
  args: TransitionArgs = {}
): Promise<void> {
  await applyTransition(itemId, {
    newState: 'approved',
    action: 'approved',
    newBallInCourt: null,
    ...args,
  })
  try {
    const { finalizeSpecCosOnApproval } = await import('./change-orders')
    await finalizeSpecCosOnApproval(itemId)
  } catch (err) {
    console.error('approve: spec-CO finalize failed', err)
  }
}

/**
 * approved → in_review: undo an approval marked by mistake. Logged as a
 * 'submitted' row with a note (the revision-action enum has no 'unapproved'
 * value, and adding one would need a migration). Ball goes back to the
 * client — the item is waiting on their approval again.
 * ⚠ It does NOT undo a spec change order that approve() auto-finalized.
 */
export async function unapprove(
  itemId: string,
  args: TransitionArgs = {}
): Promise<void> {
  await applyTransition(itemId, {
    newState: 'in_review',
    action: 'submitted',
    newBallInCourt: 'client',
    note: 'Approval undone — marked by mistake',
    ...args,
  })
}

/**
 * approved → pending via 'material_changed'. Used when a CO triggers a
 * material swap that invalidates the prior approval. Ball flips to shop
 * (new sample round).
 */
export async function changeMaterial(
  itemId: string,
  args: TransitionArgs = {}
): Promise<void> {
  await applyTransition(itemId, {
    newState: 'pending',
    action: 'material_changed',
    newBallInCourt: 'shop',
    ...args,
  })
}

async function applyTransition(
  itemId: string,
  opts: {
    newState: ApprovalState
    action: ItemRevisionAction
    newBallInCourt: BallInCourt
    actorUserId?: string
    note?: string
  }
): Promise<void> {
  const now = new Date().toISOString()

  const { error: updErr } = await supabase
    .from('approval_items')
    .update({
      state: opts.newState,
      last_state_change_at: now,
      ball_in_court: opts.newBallInCourt,
      updated_at: now,
    })
    .eq('id', itemId)
  if (updErr) throw updErr

  const { error: revErr } = await supabase.from('item_revisions').insert({
    approval_item_id: itemId,
    action: opts.action,
    note: opts.note || null,
    actor_user_id: opts.actorUserId || null,
    occurred_at: now,
  })
  if (revErr) throw revErr

  // When a linked slot's source changes state, propagate. Per D4, the link
  // means one approval covers both; we treat the source's state as canonical
  // and mirror it to dependents. Only propagates to slots that link TO this
  // one (i.e., this is the source).
  const { data: dependents } = await supabase
    .from('approval_items')
    .select('id')
    .eq('linked_to_item_id', itemId)
  for (const dep of dependents || []) {
    await supabase
      .from('approval_items')
      .update({
        state: opts.newState,
        last_state_change_at: now,
        ball_in_court: opts.newBallInCourt,
        updated_at: now,
      })
      .eq('id', dep.id)
    await supabase.from('item_revisions').insert({
      approval_item_id: dep.id,
      action: opts.action,
      note: `(auto) linked to ${itemId}`,
      actor_user_id: opts.actorUserId || null,
      occurred_at: now,
    })
  }
}

// ── Custom slot creation ──

/**
 * Create a new custom approval slot on a subproject. Per D7, the baseline
 * fields are optional at creation time; if skipped, the CO panel will refuse
 * to auto-reprice and prompt manual entry later.
 */
export async function createCustomSlot(
  subprojectId: string,
  input: {
    label: string
    material: string
    finish: string | null
    /** 135 — the type picked in the add form. Omitted → guessed from the words. */
    item_kind?: ItemKind
    link_url?: string | null
    baseline?: {
      material_cost_per_lf: number
      labor_hours_eng: number
      labor_hours_cnc: number
      labor_hours_assembly: number
      labor_hours_finish: number
      labor_hours_install: number
    }
  }
): Promise<ApprovalItem | null> {
  const now = new Date().toISOString()
  const row: any = {
    subproject_id: subprojectId,
    label: input.label,
    material: input.material,
    finish: input.finish,
    is_custom: true,
    state: 'pending' as ApprovalState,
    last_state_change_at: now,
    ball_in_court: SEEDED_BALL as BallInCourt,
    item_kind: input.item_kind ? normalizeItemKind(input.item_kind) : guessItemKind(input),
    link_url: safeHttpUrl(input.link_url),
  }
  if (input.baseline) {
    row.custom_material_cost_per_lf = input.baseline.material_cost_per_lf
    row.custom_labor_hours_eng = input.baseline.labor_hours_eng
    row.custom_labor_hours_cnc = input.baseline.labor_hours_cnc
    row.custom_labor_hours_assembly = input.baseline.labor_hours_assembly
    row.custom_labor_hours_finish = input.baseline.labor_hours_finish
    row.custom_labor_hours_install = input.baseline.labor_hours_install
  }

  const { data, error } = await supabase
    .from('approval_items')
    .insert(row)
    .select()
    .single()
  if (error) {
    console.error('createCustomSlot', error)
    return null
  }
  return data as ApprovalItem
}

// ── Linking ──

/**
 * Link slot `itemId` to `linkedToItemId` so that the target's approval state
 * propagates to this slot. Per D4, always user-initiated — no auto-linking.
 */
export async function linkSlot(itemId: string, linkedToItemId: string): Promise<void> {
  const { error } = await supabase
    .from('approval_items')
    .update({ linked_to_item_id: linkedToItemId, updated_at: new Date().toISOString() })
    .eq('id', itemId)
  if (error) throw error
}

export async function unlinkSlot(itemId: string): Promise<void> {
  const { error } = await supabase
    .from('approval_items')
    .update({ linked_to_item_id: null, updated_at: new Date().toISOString() })
    .eq('id', itemId)
  if (error) throw error
}

// ── Handoff: estimate_lines → approval_items generation ──

/**
 * Preview shape of a slot that would be created during sold-handoff. Pure —
 * caller passes already-loaded estimate_lines + rate-book items. No DB write.
 */
export interface ProposedApprovalSlot {
  subproject_id: string
  subproject_name: string
  source_estimate_line_id: string
  source_line_description: string
  rate_book_item_id: string | null
  rate_book_material_variant_id: string | null
  material: string | null
  finish: string | null
  label: string
  // Heuristic owner: 'client' = finish/material decision (default for
  // finish-spec cards), 'vendor' = hardware PO, 'shop' = locked from estimate.
  owner: 'client' | 'shop' | 'vendor'
}

const CLIENT_KEYWORDS = [
  'color',
  'finish',
  'paint',
  'stain',
  'sheen',
  'pull',
  'knob',
  'handle',
  'hardware',
  'selection',
  'style',
  'cushion',
  'upholstery',
]
const VENDOR_KEYWORDS = [
  'hinge',
  'slide',
  'glide',
  'blum',
  'hettich',
  'order',
  'vendor',
  'po',
  'purchase',
]

/** Heuristic bucket — drives the three groups on the handoff review page. */
export function guessSlotOwner(label: string): 'client' | 'shop' | 'vendor' {
  const l = (label || '').toLowerCase()
  if (VENDOR_KEYWORDS.some((k) => l.includes(k))) return 'vendor'
  if (CLIENT_KEYWORDS.some((k) => l.includes(k))) return 'client'
  return 'shop'
}

/**
 * Resolve composer slot ids → human names against the composer rate book.
 * Used by proposeSlotsFromComposerLine so the approval-card material/finish
 * text reads "White oak", not "<uuid>".
 *
 * Door pricing v2: doorMaterial reads slots.doorMaterialId from
 * door_type_materials; exteriorFinish reads slots.doorFinishId from
 * door_type_material_finishes. The "Door/drawer material" + "Exterior finish"
 * approval-card labels stay so existing post-sale UX keeps reading the
 * same column headers — only the lookup source moved.
 */
export function resolveComposerSlotNames(
  slots: ComposerSlots,
  rateBook: ComposerRateBook
): {
  carcassMaterial: { id: string; name: string } | null
  doorMaterial: { id: string; name: string } | null
  exteriorFinish: { id: string; name: string } | null
  backPanelMaterial: { id: string; name: string } | null
  interiorFinish: { id: string; name: string } | null
  /** "2 × Dovetail" — count + resolved style, or null when no drawers. */
  drawerSpec: string | null
  /** "15 LF LED COB strip", "Face frame" — resolved feature rows + toggles. */
  features: string[]
} {
  const carcass = slots.carcassMaterial
    ? rateBook.carcassMaterials.find((m) => m.id === slots.carcassMaterial) ?? null
    : null
  const door = slots.doorMaterialId
    ? rateBook.doorTypeMaterials.find((m) => m.id === slots.doorMaterialId) ?? null
    : null
  const finish = slots.doorFinishId
    ? rateBook.doorTypeMaterialFinishes.find((f) => f.id === slots.doorFinishId) ?? null
    : null
  const back = slots.backPanelMaterial
    ? rateBook.backPanelMaterials.find((m) => m.id === slots.backPanelMaterial) ?? null
    : null
  const interior = slots.interiorFinish
    ? rateBook.finishes.find((f) => f.id === slots.interiorFinish) ?? null
    : null
  const drawerStyle =
    slots.drawerCount > 0 && slots.drawerStyle
      ? rateBook.drawerStyles.find((d) => d.id === slots.drawerStyle) ?? null
      : null
  const features: string[] = []
  for (const row of slots.featureRuns ?? []) {
    const lf = Number(row?.lf) || 0
    const f = row?.typeId ? rateBook.cabinetFeatures.find((x) => x.id === row.typeId) : null
    if (f && lf > 0) features.push(`${lf} LF ${f.name}`)
  }
  for (const id of slots.featureToggles ?? []) {
    const f = rateBook.cabinetFeatures.find((x) => x.id === id)
    if (f) features.push(f.name)
  }
  return {
    carcassMaterial: carcass ? { id: carcass.id, name: carcass.name } : null,
    doorMaterial: door ? { id: door.id, name: door.material_name } : null,
    exteriorFinish: finish ? { id: finish.id, name: finish.finish_name } : null,
    backPanelMaterial: back ? { id: back.id, name: back.name } : null,
    interiorFinish: interior ? { id: interior.id, name: interior.name } : null,
    drawerSpec: drawerStyle ? `${slots.drawerCount} × ${drawerStyle.name}` : null,
    features,
  }
}

/**
 * ⛔ A "NONE" ENTRY IS THE ABSENCE OF A DECISION, NOT A SPEC. Rate books carry
 * literal "None" / "No Door" rows so the composer can price an open cabinet —
 * and the seeder used to turn them into approval cards reading "Door/drawer
 * material · None", which the client was then asked to approve (Andrew's
 * Oliveira report, 2026-09-23). Nothing named like this ever proposes.
 */
export function isNoneLikeSpecName(name: string | null | undefined): boolean {
  const n = (name || '').trim().toLowerCase()
  if (!n) return true
  return n === 'none' || n === 'n/a' || n === 'no door' || n.startsWith('no ') || n === '-'
}

/**
 * Expand a composer line (product_key set) into approval slots — one per
 * filled slot on the line:
 *   - carcassMaterial → "Carcass material"
 *   - doorMaterial    → "Door/drawer material"
 *   - exteriorFinish  → "Exterior finish" (skipped when value is the
 *                        Prefinished sentinel)
 * Caller resolves slot ids → names via resolveComposerSlotNames before
 * passing the line in. Cards are deduped at write time by
 * (subproject_id, label, material, finish) so identical specs on multiple
 * lines collapse but distinct material picks under the same label survive.
 */
export function proposeSlotsFromComposerLine(
  line: {
    id: string
    subproject_id: string
    description: string
    rate_book_item_id: string | null
  },
  resolved: ReturnType<typeof resolveComposerSlotNames>,
  ctx: { subproject_name: string }
): ProposedApprovalSlot[] {
  const out: ProposedApprovalSlot[] = []
  const baseRow = {
    subproject_id: line.subproject_id,
    subproject_name: ctx.subproject_name,
    source_estimate_line_id: line.id,
    source_line_description: line.description,
    rate_book_item_id: line.rate_book_item_id,
    rate_book_material_variant_id: null as string | null,
    owner: 'client' as const,
  }
  // ⛔ EVERY spec on the line proposes, EXCEPT None-likes (Andrew's rule,
  // 2026-09-23). Before this, only the first three ever did — LED runs,
  // drawer specs and tambour finishes never reached the approval list.
  if (resolved.carcassMaterial && !isNoneLikeSpecName(resolved.carcassMaterial.name)) {
    out.push({
      ...baseRow,
      label: 'Carcass material',
      material: resolved.carcassMaterial.name,
      finish: null,
    })
  }
  if (resolved.doorMaterial && !isNoneLikeSpecName(resolved.doorMaterial.name)) {
    out.push({
      ...baseRow,
      label: 'Door/drawer material',
      material: resolved.doorMaterial.name,
      finish: null,
    })
  }
  if (resolved.exteriorFinish && !isNoneLikeSpecName(resolved.exteriorFinish.name)) {
    out.push({
      ...baseRow,
      label: 'Exterior finish',
      material: null,
      finish: resolved.exteriorFinish.name,
    })
  }
  if (resolved.backPanelMaterial && !isNoneLikeSpecName(resolved.backPanelMaterial.name)) {
    out.push({
      ...baseRow,
      label: 'Back panel material',
      material: resolved.backPanelMaterial.name,
      finish: null,
    })
  }
  if (resolved.interiorFinish && !isNoneLikeSpecName(resolved.interiorFinish.name)) {
    out.push({
      ...baseRow,
      label: 'Interior finish',
      material: null,
      finish: resolved.interiorFinish.name,
    })
  }
  if (resolved.drawerSpec && !isNoneLikeSpecName(resolved.drawerSpec)) {
    out.push({
      ...baseRow,
      label: 'Drawer spec',
      material: resolved.drawerSpec,
      finish: null,
    })
  }
  for (const f of resolved.features) {
    if (isNoneLikeSpecName(f)) continue
    // Distinct feature strings survive the (sub, label, material, finish)
    // write-time dedup because the material differs per feature.
    out.push({
      ...baseRow,
      label: 'Feature',
      material: f,
      finish: null,
    })
  }
  return out
}

/**
 * Expand a freeform line that opted into the approval flow via spec_label
 * (migration 034) into a single approval slot. Label = the operator's
 * spec_label ("Custom doors", "Toe kick", etc.); material = the line's
 * description so the spec card carries the same words the operator typed.
 * Returns [] when spec_label is empty — the freeform line stays a back-of-
 * house cost item with no client-facing decision.
 */
export function proposeSlotsFromFreeformLine(
  line: {
    id: string
    subproject_id: string
    description: string
    spec_label: string | null
    rate_book_item_id: string | null
  },
  ctx: { subproject_name: string }
): ProposedApprovalSlot[] {
  const label = (line.spec_label || '').trim()
  if (!label) return []
  return [
    {
      subproject_id: line.subproject_id,
      subproject_name: ctx.subproject_name,
      source_estimate_line_id: line.id,
      source_line_description: line.description,
      rate_book_item_id: line.rate_book_item_id,
      rate_book_material_variant_id: null,
      label,
      material: line.description || null,
      finish: null,
      owner: 'client',
    },
  ]
}

/**
 * Expand a single estimate_line into the approval slots it would create on
 * handoff. Composer lines (product_key set) belong on
 * proposeSlotsFromComposerLine — this path handles freeform / rate-book
 * lines that pre-date the composer or carry only finish_specs.
 *
 * finish_specs are the primary source. Each {material, finish} spec on a
 * line becomes one card. Cards with identical (label, material, finish)
 * across lines inside the same subproject merge via the dedupe in
 * createApprovalItemsFromProposals.
 *
 * Back-compat: if a line has no finish_specs but does have legacy callouts,
 * fall through to callout-based slot creation so old projects still generate
 * cards on re-handoff.
 *
 * Returns [] if the line has no finish_specs AND no callouts — a "lump" line
 * with no client-facing decisions doesn't need approval.
 */
export function proposeSlotsForLine(
  line: {
    id: string
    subproject_id: string
    description: string
    finish_specs?: Array<{ material?: string; finish?: string; edge?: string; notes?: string }> | null
    callouts: string[] | null
    rate_book_item_id: string | null
    rate_book_material_variant_id?: string | null
  },
  ctx: {
    subproject_name: string
    item_default_callouts: string[] | null
    variant_name: string | null
  }
): ProposedApprovalSlot[] {
  // Primary path: structured finish_specs → one card each.
  const specs = (line.finish_specs || []).filter(
    (s) => (s?.material || '').trim().length > 0 || (s?.finish || '').trim().length > 0
  )
  if (specs.length > 0) {
    return specs.map((s) => {
      const mat = (s.material || '').trim()
      const fin = (s.finish || '').trim()
      // Label is the dedupe key — "Material · Finish" reads cleanly and
      // collapses identical specs on other lines of the same sub.
      const label = [mat, fin].filter(Boolean).join(' · ') || 'Finish spec'
      return {
        subproject_id: line.subproject_id,
        subproject_name: ctx.subproject_name,
        source_estimate_line_id: line.id,
        source_line_description: line.description,
        rate_book_item_id: line.rate_book_item_id,
        rate_book_material_variant_id: line.rate_book_material_variant_id ?? null,
        material: mat || ctx.variant_name,
        finish: fin || null,
        label,
        // Finish decisions always need client sign-off.
        owner: 'client' as const,
      }
    })
  }

  // Back-compat: legacy callouts. Kept so re-handoff on pre-Phase-2 projects
  // still spawns cards. New projects should use finish_specs.
  const callouts = line.callouts ?? ctx.item_default_callouts ?? []
  return callouts
    .filter((c) => (c || '').trim().length > 0)
    .map((label) => ({
      subproject_id: line.subproject_id,
      subproject_name: ctx.subproject_name,
      source_estimate_line_id: line.id,
      source_line_description: line.description,
      rate_book_item_id: line.rate_book_item_id,
      rate_book_material_variant_id: line.rate_book_material_variant_id ?? null,
      material: ctx.variant_name,
      finish: null,
      label,
      owner: guessSlotOwner(label),
    }))
}

/**
 * Write proposed slots to the approval_items table. De-duplicates by
 * (subproject_id, label) so re-running on a project that already had a
 * partial handoff won't create duplicates.
 *
 * Called from the sold-handoff confirmation flow after the user reviews the
 * preview. Returns the number of new rows inserted.
 */
export async function createApprovalItemsFromProposals(
  proposals: ProposedApprovalSlot[]
): Promise<number> {
  if (proposals.length === 0) return 0

  // De-dupe against existing slots per subproject so a re-run is idempotent.
  // Composite key is (subproject_id, label, material, finish) so two lines
  // on the same sub picking different materials under the same slot label
  // (e.g. "Carcass material · White oak" vs "Carcass material · Black liner")
  // each get their own card — they're genuinely distinct decisions.
  const subIds = Array.from(new Set(proposals.map((p) => p.subproject_id)))
  // ⛔ DISMISSED ROWS INCLUDED ON PURPOSE (122). A deleted callout is a
  // tombstone precisely so its key stays here — filter it out and the next
  // pre-production load re-proposes what someone just deleted.
  const { data: existing } = await supabase
    .from('approval_items')
    .select('subproject_id, label, material, finish, source_estimate_line_id')
    .in('subproject_id', subIds)

  // Spec key merges same-spec cards across lines (two lines both "White oak
  // carcass" → one card). Line key catches a slot whose card already exists
  // for this exact line even if its material/finish drifted — which happens
  // after a spec-change CO updates the card but not product_slots; without
  // this, the re-seed would insert a SECOND card for the same slot.
  const specK = (r: { subproject_id: string; label: string; material: string | null; finish: string | null }) =>
    `${r.subproject_id}::${r.label}::${r.material ?? ''}::${r.finish ?? ''}`
  const lineK = (r: { subproject_id: string; label: string; source_estimate_line_id: string | null }) =>
    `${r.subproject_id}::${r.label}::${r.source_estimate_line_id ?? ''}`
  const existingSpec = new Set((existing || []).map((r: any) => specK(r)))
  const existingLine = new Set((existing || []).map((r: any) => lineK(r)))

  // Dedupe within the incoming proposals too — multiple lines on the same
  // sub with the same (label, material, finish) collapse to one card.
  const seenSpec = new Set<string>()
  const uniqueProposals = proposals.filter((p) => {
    if (existingSpec.has(specK(p)) || existingLine.has(lineK(p))) return false
    if (seenSpec.has(specK(p))) return false
    seenSpec.add(specK(p))
    return true
  })

  const toInsert = uniqueProposals.map((p) => ({
    subproject_id: p.subproject_id,
    source_estimate_line_id: p.source_estimate_line_id,
    rate_book_item_id: p.rate_book_item_id,
    rate_book_material_variant_id: p.rate_book_material_variant_id,
    material: p.material,
    finish: p.finish,
    label: p.label,
    state: 'pending' as ApprovalState,
    // ⛔ ALWAYS THE SHOP (lib/approval-ball). Not `p.owner`: that says whose
    // decision it is, not whose move. Seeding 'client' told a brand-new job's
    // client "Waiting on you" with nothing submitted. submitSample is the
    // only thing that hands the ball to the client.
    ball_in_court: SEEDED_BALL as BallInCourt,
    // 135 — same rule the migration's backfill ran, so a callout seeded after
    // it lands in the same group one seeded before it would have.
    item_kind: guessItemKind(p),
  }))

  if (toInsert.length === 0) return 0

  const { error } = await supabase.from('approval_items').insert(toInsert)
  if (error) {
    console.error('createApprovalItemsFromProposals', error)
    throw error
  }
  return toInsert.length
}

/**
 * Build the full proposal set for a project from estimate lines + the
 * composer rate book, then write idempotently into approval_items via
 * createApprovalItemsFromProposals. Used by:
 *   - sold-handoff page: fires once when the user marks the project sold.
 *   - pre-production page: fires on every page load to self-heal existing
 *     sold projects whose composer lines didn't produce cards under the
 *     pre-Phase-12 finish_specs reader (the original bug). Dedupe makes
 *     repeated calls a no-op.
 *
 * Returns the count of new rows inserted (0 when everything was already
 * deduped).
 */
export async function seedApprovalItemsFromEstimate(
  projectId: string,
  orgId: string
): Promise<number> {
  // Local imports to keep the top-of-file deps minimal — these helpers are
  // only needed when actually seeding.
  const { loadEstimateLines } = await import('./estimate-lines')
  const { loadComposerRateBook } = await import('./composer-loader')

  const { data: subsData, error: subsErr } = await supabase
    .from('subprojects')
    .select('id, name')
    .eq('project_id', projectId)
    .order('sort_order')
  if (subsErr || !subsData) {
    console.error('seedApprovalItemsFromEstimate subs', subsErr)
    return 0
  }
  const subs = subsData as Array<{ id: string; name: string }>
  if (subs.length === 0) return 0

  const composerRb = await loadComposerRateBook(orgId)

  const proposals: ProposedApprovalSlot[] = []
  for (const sub of subs) {
    const lines = await loadEstimateLines(sub.id)
    for (const line of lines) {
      if (line.product_key && line.product_slots) {
        const resolved = resolveComposerSlotNames(
          line.product_slots as unknown as ComposerSlots,
          composerRb,
        )
        proposals.push(
          ...proposeSlotsFromComposerLine(
            {
              id: line.id,
              subproject_id: line.subproject_id,
              description: line.description,
              rate_book_item_id: line.rate_book_item_id,
            },
            resolved,
            { subproject_name: sub.name },
          ),
        )
        continue
      }
      // Freeform line with spec_label (migration 034): one slot, label =
      // spec_label, material = description.
      if (line.spec_label) {
        proposals.push(
          ...proposeSlotsFromFreeformLine(
            {
              id: line.id,
              subproject_id: line.subproject_id,
              description: line.description,
              spec_label: line.spec_label,
              rate_book_item_id: line.rate_book_item_id,
            },
            { subproject_name: sub.name },
          ),
        )
        continue
      }
      // Legacy freeform / rate-book reader (finish_specs / callouts).
      const firstFinish = (line.finish_specs || [])[0]
      const variantName = firstFinish?.material
        ? [firstFinish.material, firstFinish.finish].filter(Boolean).join(' / ')
        : null
      proposals.push(
        ...proposeSlotsForLine(line as any, {
          subproject_name: sub.name,
          item_default_callouts: null,
          variant_name: variantName,
        }),
      )
    }
  }

  if (proposals.length === 0) return 0
  return createApprovalItemsFromProposals(proposals)
}

// ── Derived helpers ──

/**
 * Rev counter shown next to the slot badge ("rev 1", "rev 2", …). Reads
 * approval_items.revision (migration 032). Falls back to the prior
 * submitted-count heuristic on rows from before the column existed, and
 * never returns < 1 — a freshly-created slot reads as rev 1.
 */
export function revNumber(item: ApprovalItem): number {
  if (typeof item.revision === 'number' && item.revision > 0) {
    return item.revision
  }
  const submittedCount = (item.revisions || []).filter(
    (r) => r.action === 'submitted',
  ).length
  return Math.max(1, submittedCount)
}

/**
 * Days since last_state_change_at. Drives the ball-in-court warning chip per
 * D5: neutral 0–3 days, warning 3–7, red 7+.
 */
export function daysSinceStateChange(item: ApprovalItem): number {
  const ms = Date.now() - new Date(item.last_state_change_at).getTime()
  return Math.floor(ms / (1000 * 60 * 60 * 24))
}

export function ballChipTone(item: ApprovalItem): 'neutral' | 'warning' | 'red' {
  const days = daysSinceStateChange(item)
  if (days >= 7) return 'red'
  if (days >= 3) return 'warning'
  return 'neutral'
}

// ── Manual callout editing (2026-10-26, migration 122) ──────────────────────
// Imported jobs had nothing to approve (slots derive from composer lines
// only). The pre-production page can now ADD (createCustomSlot, is_custom),
// EDIT and DELETE callouts by hand; manual and derived callouts share one list
// and gate identically (n of m ready, the What's-left rail, the portal).
// ⚠️ This reverses the post-sale dogfood pass that removed custom-spec
// creation as "a content mutation on a locked estimate" — Andrew re-scoped it
// 2026-10-26 because imported jobs had no way to get a spec sheet at all.

async function projectOfSubproject(subprojectId: string): Promise<{ projectId: string; orgId: string } | null> {
  const { data } = await supabase
    .from('subprojects')
    .select('project_id, org_id')
    .eq('id', subprojectId)
    .maybeSingle()
  const r = data as { project_id: string | null; org_id: string | null } | null
  return r?.project_id && r?.org_id ? { projectId: r.project_id, orgId: r.org_id } : null
}

/**
 * Edit a callout's label / material / finish.
 *
 * ⛔ CHANGING WHAT WAS APPROVED RE-OPENS IT. If the callout was approved (or in
 * review) and its material or finish changes, it goes back to PENDING — the
 * client approved the OLD spec, not this one. A label-only fix leaves the
 * state alone. Either way it's recorded on the project timeline.
 */
export async function updateApprovalCallout(
  item: ApprovalItem,
  next: { label: string; material: string; finish: string | null; item_kind?: ItemKind; link_url?: string | null },
  actorUserId?: string | null,
): Promise<void> {
  const label = next.label.trim()
  if (!label) throw new Error('A callout needs a label.')
  const material = next.material.trim()
  const finish = next.finish?.trim() || null
  const specChanged = (item.material || '') !== material || (item.finish || null) !== finish
  const reopen = specChanged && item.state !== 'pending'
  const now = new Date().toISOString()
  const patch: Record<string, unknown> = { label, material, finish, updated_at: now }
  // 135 — re-filing a callout or fixing its link never re-opens an approval:
  // neither changes WHAT the client approved.
  if (next.item_kind !== undefined) patch.item_kind = normalizeItemKind(next.item_kind)
  if (next.link_url !== undefined) patch.link_url = safeHttpUrl(next.link_url)
  if (reopen) {
    patch.state = 'pending'
    patch.ball_in_court = 'shop'
    patch.last_state_change_at = now
  }
  const { data, error } = await supabase.from('approval_items').update(patch).eq('id', item.id).select('id')
  if (error) throw new Error(/item_kind|link_url/.test(error.message) ? 'Run migration 135 first.' : error.message)
  if (!data || data.length === 0) throw new Error('The callout could not be updated.')
  const where = await projectOfSubproject(item.subproject_id)
  if (where && (reopen || item.state !== 'pending')) {
    await recordProjectEvent({
      orgId: where.orgId,
      projectId: where.projectId,
      eventType: 'approval_callout_edited',
      label: reopen ? `${label} changed — back to pending (was ${item.state})` : `${label} edited`,
      meta: { itemId: item.id, before: { label: item.label, material: item.material, finish: item.finish, state: item.state }, after: { label, material, finish } },
      actorUserId: actorUserId ?? null,
    })
  }
}

/**
 * Delete a callout — as a TOMBSTONE (`dismissed_at`, 122): history survives,
 * and the re-seed's de-dup key survives with it, so a derived callout doesn't
 * come back on the next pre-production load. Callouts that linked TO this one
 * are unlinked (they'd otherwise mirror a callout nobody can see).
 * Anything past pending is recorded on the project timeline.
 */
export async function dismissApprovalCallout(item: ApprovalItem, actorUserId?: string | null): Promise<void> {
  const now = new Date().toISOString()
  const { data, error } = await supabase
    .from('approval_items')
    .update({ dismissed_at: now, dismissed_by: actorUserId ?? null, updated_at: now })
    .eq('id', item.id)
    .select('id')
  if (error) throw new Error(/dismissed_at/.test(error.message) ? 'Run migration 122 first.' : error.message)
  if (!data || data.length === 0) throw new Error('The callout could not be deleted.')
  await supabase.from('approval_items').update({ linked_to_item_id: null, updated_at: now }).eq('linked_to_item_id', item.id)
  const where = await projectOfSubproject(item.subproject_id)
  if (where && item.state !== 'pending') {
    await recordProjectEvent({
      orgId: where.orgId,
      projectId: where.projectId,
      eventType: 'approval_callout_deleted',
      label: `${item.label} removed from approvals (was ${item.state})`,
      meta: { itemId: item.id, label: item.label, material: item.material, finish: item.finish, state: item.state },
      actorUserId: actorUserId ?? null,
    })
  }
}
