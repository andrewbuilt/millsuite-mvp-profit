'use client'

// ============================================================================
// /projects/[id] — the project cover
// ============================================================================
// One stage-aware surface that travels with the project from bidding through
// complete. Combines the rollup view (subproject cards + sticky financial
// panel + QB preview + editable milestones) with a stage strip, attention
// strip, and a stage-specific action bar across the bottom.
//
// Stage machinery lives in the small section labeled "Stage-aware layer"
// below — strip + attention + action bar. Everything under "Data flow" is
// the rollup content that was at /projects/[id]/rollup before.
//
// Stages (projects.stage):
//   new_lead → fifty_fifty → ninety_percent → sold → production →
//   installed → complete; terminal 'lost' from any pre-sold stage.
// The visible stage strip collapses the three pre-sold variants into one
// "Bidding" node so the shop sees the 5-node pipeline from the mockup:
//   Bidding → Sold → Production → Installed → Complete
//
// Data flow:
//   1. Load project + subprojects + estimate_lines for every sub + rate_book
//   2. Per-subproject rollup via computeSubprojectRollup from lib/estimate-lines
//   3. Sum those rollups into a project-level snapshot (labor by dept, material,
//      consumables, hardware, install subtotal)
//   4. Render cards + panel; maintain editable QB-export copy in local state
//
// Deferred until there's a real integration story / user ask:
//   · Persistence for the QB-export descriptions / specs / terms
//     (currently live-only in component state)
//   · Historical-comparison backing data — stubbed with the three most
//     recently-sold sibling projects by the same org, no similarity scoring
//   · Actual Send-to-QuickBooks handoff — stubbed with a toast
//   · Client proposal toggle + send-proposal button — hidden until the
//     proposal engine lands
// ============================================================================

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import {
  ArrowLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  Circle,
  FileText,
  Pencil,
  Plus,
  Copy,
  Wrench,
  GripVertical,
  FilePlus2,
  Mail,
  Check,
} from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/lib/auth-context'
import { announce } from '@/lib/tour-events'
import {
  loadRateBook,
  loadEstimateLines,
  computeSubprojectRollup,
  type EstimateLine,
  type SubprojectRollup,
  type PricingContext,
} from '@/lib/estimate-lines'
import {
  computeBucketedPrice,
  resolveMarginsForNewScope,
  resolveBucketMargins,
  isSubFrozen,
  priceMixedBuckets,
  emptyBuckets,
  addBuckets,
  effectiveShopRate,
  effectiveConsumablePct,
  type CostBuckets,
  type BucketMargins,
} from '@/lib/pricing'
import { allocateRounded, allocationDrift } from '@/lib/allocate'
import { projectReceivedTotal, todayStamp } from '@/lib/payments'
import { ProjectPaymentLedger } from '@/components/project/ProjectPaymentLedger'
import ProjectPnlPanel from '@/components/project/ProjectPnlPanel'
import TimeDashboardModal from '@/components/project/TimeDashboardModal'
import MaterialModal from '@/components/project/MaterialModal'
import { computeProjectPnl, pnlRate } from '@/lib/project-pnl'
import { listProjectExpenses, sumExpenses, type ProjectExpense } from '@/lib/project-expenses'
import { loadRosterNamesByUserId } from '@/lib/roster-names'
import type { LaborDept } from '@/lib/rate-book-seed'
import {
  loadProjectActuals,
  loadSubprojectActualHours,
  fmtActualHours,
  type SubActualsMap,
} from '@/lib/actual-hours'
import {
  loadMilestones,
  markMilestoneReceived,
  saveMilestones,
  sumMilestonePct,
  TRIGGER_LABEL,
  TRIGGER_ORDER,
  type MilestoneTrigger,
  type ProjectMilestone,
} from '@/lib/milestones'
import {
  loadInvoicesForProject,
  createInvoice,
  getInvoice,
  isOverdue as isInvoiceOverdue,
  qbInvoiceUrl,
  type InvoiceStatus,
  type Invoice,
  type InvoiceLineItem,
} from '@/lib/invoices'
import CreateInvoiceModal from '@/components/invoices/CreateInvoiceModal'
import QbPushModal from '@/components/QbPushModal'
import ProjectDocuments from '@/components/projects/ProjectDocuments'
import ClientPortalPanel from '@/components/projects/ClientPortalPanel'
import { invoicingMode } from '@/lib/org-settings'
import { buildRichDescription, DEFAULT_ACTIVITY_TYPE } from '@/lib/subproject-description'
import {
  loadChangeOrdersForProject,
  sumApprovedNetChange,
  openCoCount,
  sendCoToClient,
  approveCo,
  rejectCo,
  voidCo,
  type ChangeOrder,
} from '@/lib/change-orders'
import { downloadChangeOrderPdf } from '@/lib/change-order-pdf'
import { type EstimatePdfPayload, downloadEstimatePdf } from '@/lib/estimate-pdf'
import SendEstimateModal from '@/components/estimates/SendEstimateModal'
import ReparseModal from '@/components/reparse/ReparseModal'
import { Trash2, AlertCircle } from 'lucide-react'
import { updateProjectName, updateProjectStage } from '@/lib/sales'
import { recordProjectEvent } from '@/lib/project-events'
import { computeInstallCost, computeInstallHours, subCardHours } from '@/lib/install-prefill'
import { countFinishSpecsFromSlots } from '@/lib/composer'
import {
  loadSubprojectStatusMap,
  type SubprojectStatus,
} from '@/lib/subproject-status'
import ClientPicker from '@/components/project/ClientPicker'
import NewSubprojectModal from '@/components/project/NewSubprojectModal'
import { DuplicateProjectModal } from '@/components/project/DuplicateProjectModal'
import LeadSourcePill from '@/components/project/LeadSourcePill'
import DueDatePill from '@/components/project/DueDatePill'
import CoDraftPanel from '@/components/project/CoDraftPanel'
import NewScopeDraftModal from '@/components/project/NewScopeDraftModal'
import ReviseScopeModal, { type ContractLine } from '@/components/project/ReviseScopeModal'
import {
  acceptDoc,
  addAdjustment,
  addNewScopeDraft,

  priceContractLinesIndividually,
  saveEditDraft,
  sendCoDocToClient,
  addRemoval,
  deleteCoDocItem,
  ensureOpenDoc,
  loadCoDocsWithItems,
  loadProjectPricing,
  priceAddition,
  setCoDocItemDescription,
  setCoDocShowLineDetail,
  updateNewScopeDraft,
  voidCoDoc,
} from '@/lib/co-docs'
import {
  canAddLinesToSub,
  coLabel,
  type AddSubDraft,
  type CoDoc,
  type CoDocItem,
  type EditSubDraft,
} from '@/lib/co-doc-math'
import { downloadCoDocPdf, generateCoDocPdf } from '@/lib/co-doc-pdf'
import { useConfirm } from '@/components/confirm-dialog'
import { isReadyForProduction, startProduction, forceStartProduction, isDepositReceived, markDepositReceived } from '@/lib/project-stage'
import ProjectNotes from '@/components/project/ProjectNotes'

// ── Types ──

import { isPresold, type ProjectStage } from '@/lib/types'
import {
  computeSwtFeatureRollup,
  defaultSqft,
  describeSwtFeatures,
  listSwtFeatures,
  type SwtFeatureUse,
} from '@/lib/swt-features'
import type { LockedMargins } from '@/lib/pricing'
import ShopRateBanner from '@/components/project/ShopRateBanner'
import MarginBanner from '@/components/project/MarginBanner'
import StageStrip from '@/components/project/StageStrip'
import StagePill, {
  coverStageOf,
  COVER_STAGE_LABEL,
  COVER_STAGE_ORDER,
  type CoverStage,
} from '@/components/project/StagePill'
import ProjectTaskButton from '@/components/tasks/ProjectTaskButton'
import TimelineDrawer from '@/components/project/TimelineDrawer'
import ImportedBadge from '@/components/imported-badge'
import PracticeBadge from '@/components/practice-badge'
import TempProjectView from '@/components/projects/TempProjectView'
import { usePracticeProjects } from '@/hooks/usePracticeProjects'

interface Project {
  id: string
  name: string
  client_id: string | null
  client_name: string | null
  delivery_address: string | null
  stage: ProjectStage
  bid_total: number
  notes: string | null
  created_at: string
  updated_at: string
  // Phase 12 dogfood-2 Issue 12 — pinned target margin override
  // (NULL = inherit org default). Legacy single-knob field; kept as a
  // fallback. The live model is the three per-bucket pins below (052).
  target_margin_pct: number | null
  // Per-bucket margin pins (migration 052). NULL = inherit org default.
  labor_margin_pct: number | null
  install_margin_pct?: number | null
  material_margin_pct: number | null
  consumable_margin_pct: number | null
  /** Non-null when the job came from Built OS (6c, migration 080). */
  imported_at?: string | null
  /** Labor rate pinned to this job — wins over the org shop rate so a sold
   *  job's cost doesn't move when the shop rate changes (6c). */
  locked_shop_rate?: number | null
}

interface Subproject {
  id: string
  project_id: string
  name: string
  sort_order: number
  description: string | null
  activity_type: string | null
  material_finish: string | null
  quality_type: string | null
  details_json: unknown
  exclusions_json: unknown
  spec_lines_json: unknown
  dimensions: string | null
  linear_feet: number | null
  consumable_markup_pct: number | null
  profit_margin_pct: number | null
  /** Migration 108 — this sub's stored cost IS its price (a migrated Built
   *  room). Optional because the select is `*`: before 108 it's simply absent,
   *  and `isSubFrozen` reads absent as the old project-level answer. */
  price_frozen?: boolean | null
  ready_for_production: boolean | null
  // Phase 12 item 9 — install prefill columns. Compute install cost at
  // display time so a shop-rate change in ShopRateWalkthrough flows in.
  install_guys: number | null
  install_days: number | null
  install_complexity_pct: number | null
  install_rate_per_hour: number | null
  install_included: boolean | null
}

// The mockup distinguishes install-type subprojects (dashed border + purple
// tag). We don't have a first-class is_install column on subprojects yet, so
// we heuristic it from activity_type / name. Safe because it's purely visual.
function isInstallSub(sub: Subproject): boolean {
  const a = (sub.activity_type || '').toLowerCase()
  const n = (sub.name || '').toLowerCase()
  return a.includes('install') || n === 'install' || n.startsWith('install ')
}

// Per-subproject card data + its computed rollup.
interface SubCardData {
  sub: Subproject
  rollup: SubprojectRollup
  lineCount: number
  finishSpecCount: number
  /** Phase 12 item 9 — subproject-level install prefill cost. Computed
   *  off the install_* columns + the shop install rate. Added on top of
   *  rollup.total for the displayed subproject + project totals. */
  installPrefillCost: number
  /** Hours implied by the install prefill (guys × days × 8). Folds into
   *  the project rollup's hoursByDept.install + totalHours so the
   *  breakdown's labor row reflects on-site install time. */
  installPrefillHours: number
}

// Aggregate project-level rollup.
//
// Pricing-architecture cleanup: every cost bucket is at COST. Margin is
// applied exactly once at the project total and is exposed as three
// fields:
//   costTotal    — sum of all cost buckets (no markup)
//   marginAmount — priceTotal - costTotal
//   priceTotal   — costTotal × markup (customer-facing)
// `total` and `subtotal` are deprecated aliases kept for downstream
// readers that haven't migrated yet (most should use priceTotal /
// costTotal explicitly).
interface ProjectRollup {
  total: number          // alias for priceTotal — DEPRECATED
  subtotal: number       // alias for costTotal — DEPRECATED
  marginPct: number      // = blended (effective) margin across the project
  costTotal: number
  marginAmount: number
  priceTotal: number
  // Per-bucket group costs + prices (migration 052) for the transparent
  // breakdown. labor group = labor; install group = install (125); material
  // group = material+hardware+options; consumable group = consumables.
  laborGroupCost: number
  installGroupCost: number
  materialGroupCost: number
  consumableGroupCost: number
  laborPrice: number
  installPrice: number
  materialPrice: number
  consumablePrice: number
  blendedMarginPct: number
  hoursByDept: { eng: number; cnc: number; assembly: number; finish: number; install: number }
  totalHours: number
  laborCost: number
  materialCost: number
  hardwareCost: number
  installCost: number
  consumablesCost: number
  optionsCost: number
  customCost: number
  installSubprojectTotal: number
  finishSpecCount: number
  // Phase 8: actuals summed across every subproject's time_entries.
  actualMinutes: number
  actualByDept: { eng: number; cnc: number; assembly: number; finish: number; install: number }
  actualUnmappedMinutes: number
}

// QB export line — editable, client-facing copy. Lives in component state only.
interface QbLine {
  subId: string
  desc: string
  spec: string
  /** Subproject activity type → QB service item (ItemRef) on push. */
  activityType: string
  qty: string
  rate: number
  amount: number
  /** 097 — how many of this "(TYP)" subproject the job includes.
   *  ⛔ SEPARATE FROM `qty`, deliberately. `qty` drives the QuickBooks push and
   *  is left alone; this drives the ESTIMATE's Qty column. Andrew asked for the
   *  estimate only, and quietly changing how lines reach a real invoice is not
   *  a change to make in passing. */
  subQty?: number
}

// ── Helpers ──

function money(n: number): string {
  if (!n && n !== 0) return '$0'
  const rounded = Math.round(n)
  return rounded < 0
    ? `-$${Math.abs(rounded).toLocaleString()}`
    : `$${rounded.toLocaleString()}`
}

function hoursFmt(n: number): string {
  return `${(Math.round(n * 10) / 10).toFixed(1)}h`
}

// Cover stage collapses the three pre-sold stages (new_lead / fifty_fifty /
// ninety_percent) into the single 'bidding' node on the 5-node strip. 'lost'
// is shown as a pill instead of occupying a strip node.
// Cover-stage mapping + the pill now live in components/project/StagePill so
// the pre-production page shows the identical pill (wave-2 item 5).

// ── Page ──

/** Sold and beyond — the stages that live on the /projects board. */
function isSoldStage(stage: string | null | undefined): boolean {
  return stage === 'sold' || stage === 'production' || stage === 'installed' || stage === 'complete'
}

export default function ProjectCoverPage() {
  const { id: projectId } = useParams() as { id: string }
  const router = useRouter()
  const { org, user } = useAuth()
  const practiceIds = usePracticeProjects(org?.id)
  const { confirm } = useConfirm()

  const orgShopRate = org?.shop_rate ?? 0

  const [project, setProject] = useState<Project | null>(null)
  // Rate precedence (6c): a job's locked rate wins over the org's current
  // rate, so a sold job's cost doesn't move when the shop rate changes.
  // Both rules (imported ⇒ 0, else locked-beats-org) live in lib/pricing so
  // this page and the handoff page can't answer differently — they did, and
  // handoff was about to write the wrong contract total on sale.
  const shopRate = effectiveShopRate(project, orgShopRate)
  const isImported = !!project?.imported_at
  const pricingCtx: PricingContext = useMemo(
    () => ({
      shopRate,
      consumableMarkupPct: effectiveConsumablePct(project, org?.consumable_markup_pct),
      profitMarginPct: isImported ? 0 : (org?.profit_margin_pct ?? 35),
    }),
    [isImported, shopRate, project, org?.consumable_markup_pct, org?.profit_margin_pct]
  )
  // Migration 052: three per-bucket margins (labor / material / consumables).
  // Each resolves project pin → the project's lock (121) → org default → 35. Subproject rollups stay
  // at cost; margin is applied once at the project rollup via
  // computeBucketedPrice so the editor UI reads raw cost numbers.
  const margins: BucketMargins = useMemo(
    () => resolveMarginsForNewScope(project, org),
    [
      (project as { locked_margins?: unknown } | null)?.locked_margins,
      project?.imported_at,
      project?.labor_margin_pct,
      project?.install_margin_pct,
      project?.material_margin_pct,
      project?.consumable_margin_pct,
      org?.labor_margin_pct,
      org?.install_margin_pct,
      org?.material_margin_pct,
      org?.consumable_margin_pct,
    ],
  )
  const [cards, setCards] = useState<SubCardData[]>([])
  // Imported jobs carry Built's per-sub material budget on subprojects.material_cost.
  const importedMaterialBudget = useMemo(
    () =>
      cards.reduce(
        (a, c) => a + (Number((c.sub as { material_cost?: number | null }).material_cost) || 0),
        0,
      ),
    [cards],
  )

  const [changeOrders, setChangeOrders] = useState<ChangeOrder[]>([])

  // ── P&L panel (2026-10-29) ── vendor bills against this job (the `invoices`
  // ledger, 124) + the two drill-in modals.
  const [expenses, setExpenses] = useState<ProjectExpense[]>([])
  const [expenseUserNames, setExpenseUserNames] = useState<Record<string, string>>({})
  /** Net cash in on this job (project_payments) — the P&L's Amount received. */
  const [received, setReceived] = useState(0)
  const [timeOpen, setTimeOpen] = useState(false)
  const [materialOpen, setMaterialOpen] = useState(false)
  const reloadExpenses = useCallback(async () => {
    if (!projectId) return
    const rows = await listProjectExpenses(projectId)
    setExpenses(rows)
    // Who entered / edited each bill — names from the ROSTER, not `users`
    // (RLS hides other people's rows; lib/roster-names).
    if (org?.id && rows.some((r) => r.entered_by || r.edited_by)) {
      const roster = await loadRosterNamesByUserId(org.id)
      setExpenseUserNames(Object.fromEntries(Object.entries(roster).map(([uid, r]) => [uid, r.name])))
    }
  }, [projectId, org?.id])
  useEffect(() => {
    void reloadExpenses()
  }, [reloadExpenses])
  useEffect(() => {
    if (!projectId) return
    void projectReceivedTotal(projectId).then(setReceived)
  }, [projectId])
  const [coListOpen, setCoListOpen] = useState(false)

  // ── Change orders v2 (migration 107) ──────────────────────────────────────
  // ⛔ THE ONE DELIBERATE OPT-IN. A draft is not a `subprojects` row, so it is
  // invisible to every other read on this page — which is exactly why it can't
  // leak into bid_total, the schedule, capacity, pre-production, the portal or
  // QuickBooks. The cost of that safety is this: the ONE place that should see
  // drafts has to ask for them explicitly. It does, here.
  const [coDoc, setCoDoc] = useState<CoDoc | null>(null)
  const [coItems, setCoItems] = useState<CoDocItem[]>([])
  /** Accepted + voided docs, newest last. The signed record. */
  const [coHistory, setCoHistory] = useState<Array<{ doc: CoDoc; items: CoDocItem[] }>>([])
  // ⚠️ `coV2Busy`, because `coBusy` below is v1's and holds a CO id, not a
  // boolean. Two change-order systems coexist until v1's authoring retires.
  const [coV2Busy, setCoV2Busy] = useState(false)
  const [coError, setCoError] = useState<string | null>(null)
  const [scopeDraftFor, setScopeDraftFor] = useState<{ item: CoDocItem | null } | null>(null)
  /** The subproject being revised on the open doc, with its contract lines. */
  const [reviseFor, setReviseFor] = useState<{
    sub: Subproject
    lines: ContractLine[]
    item: CoDocItem | null
  } | null>(null)
  /** Priced synchronously in the revise modal, so the credit half has to be
   *  pre-resolved — it needs the sub's contract lines from the database. */
  const [revisePricing, setRevisePricing] = useState<{ delta: number; credit: number; charge: number } | null>(
    null,
  )
  const [coPricing, setCoPricing] = useState<Awaited<
    ReturnType<typeof loadProjectPricing>
  > | null>(null)
  // Rename: the project name is set once in NewProjectModal and had no edit
  // path. Pencil on the h1 swaps it for an input — Enter or the check saves,
  // Escape or blur-with-no-change backs out.
  const [renaming, setRenaming] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [renameSaving, setRenameSaving] = useState(false)
  // "Copy project" — options for the customer (2026-09-23). The modal and the
  // copy itself live in components/project/DuplicateProjectModal +
  // lib/duplicate-project, shared with the kanban card menu.
  const [dupOpen, setDupOpen] = useState(false)
  const [invoices, setInvoices] = useState<Invoice[]>([])
  // Item 1 of post-sale-2: per-sub readiness map from
  // subproject_approval_status. Drives the AttentionStrip banner +
  // the subproject card badge so they don't lie about "approvals
  // pending" once the pre-prod page already says "ready".
  const [subStatusMap, setSubStatusMap] = useState<Record<string, SubprojectStatus>>({})
  // Phase 8: actuals come from time_entries and are surfaced next to every
  // estimated-hours number on this page.
  const [subActuals, setSubActuals] = useState<SubActualsMap>({})
  /** ALL time clocked to this project, including hours with no subproject
   *  picked. ⛔ Not the sum of `subActuals` — see the load site. */
  const [projectActualMinutes, setProjectActualMinutes] = useState(0)
  /** The same total, split by department id. Feeds the Hours section so it
   *  can't disagree with the progress bar above it. */
  const [projectActualByDeptId, setProjectActualByDeptId] = useState<Record<string, number>>({})
  // Map department_id → canonical LaborDept key (by matching on departments.name).
  // Needed because hoursByDept is keyed by LaborDept but time_entries.department_id
  // is a UUID. Falls back to null for custom / unmapped departments.
  const [deptKeyById, setDeptKeyById] = useState<Record<string, LaborDept>>({})

  /**
   * Department id → LaborDept key, over the PROJECT's actuals.
   *
   * ⚠️ The rows won't always add up to the total, and that's honest rather
   * than broken: time clocked with no department picked belongs to no row.
   * The totals line carries it. Same rule the subproject path already used
   * (`actualUnmappedMinutes`).
   */
  const projectActualByDept = useMemo(() => {
    const out = { eng: 0, cnc: 0, assembly: 0, finish: 0, install: 0 }
    for (const [deptId, mins] of Object.entries(projectActualByDeptId)) {
      const key = deptKeyById[deptId]
      if (key) out[key] += mins
    }
    return out
  }, [projectActualByDeptId, deptKeyById])

  const [loading, setLoading] = useState(true)
  const [historicalOpen, setHistoricalOpen] = useState(false)
  const [qbLines, setQbLines] = useState<QbLine[]>([])
  const [toast, setToast] = useState<string | null>(null)
  const [historical, setHistorical] = useState<
    { id: string; name: string; client: string | null; meta: string; total: number }[]
  >([])
  const [milestones, setMilestones] = useState<ProjectMilestone[]>([])
  const [milestonesDirty, setMilestonesDirty] = useState(false)
  const [milestonesSaving, setMilestonesSaving] = useState(false)

  // Estimate terms — derive the deposit % from the ACTUAL payment schedule
  // (first milestone) so the terms line can't contradict the printed schedule.
  // No milestones → drop the deposit sentence (the schedule is the truth).
  const qbTerms = useMemo(() => {
    const depositPct =
      milestones.length > 0 && milestones[0].pct > 0 ? Math.round(milestones[0].pct) : null
    const depositSentence = depositPct ? `${depositPct}% deposit due at contract signing. ` : ''
    return (
      `Estimate valid for 30 days. ${depositSentence}` +
      'Remaining balance billed per production milestones. Lead time quoted ' +
      'separately. Change orders in writing only.'
    )
  }, [milestones])

  // Derived "ready for production" gate (computed async by the effect
  // below) + the in-flight flag for the manual Start production action.
  const [readyForProduction, setReadyForProduction] = useState(false)
  const [depositReceived, setDepositReceived] = useState(true)
  /** Avoids a flash of the builder before the schedule has loaded. */
  const [milestonesLoaded, setMilestonesLoaded] = useState(false)
  const [markingDeposit, setMarkingDeposit] = useState(false)
  const [startingProduction, setStartingProduction] = useState(false)
  const [newSubOpen, setNewSubOpen] = useState(false)
  // Milestone id → linked-invoice summary. Drives both the "Generate
  // invoice" button hiding and the read-only status pill that mirrors
  // the invoice's status (PR: invoice-milestone-sync). Void invoices
  // are excluded so a voided invoice releases the milestone back to
  // its manual mark-received affordance.
  const [milestoneInvoiceMap, setMilestoneInvoiceMap] = useState<
    Map<string, { id: string; status: InvoiceStatus; invoice_number: string; due_date: string }>
  >(new Map())
  // One project invoice = the contract. QB mode pushes it to QB
  // (projectInvoiceOpen); internal mode builds it via the ad-hoc modal.
  // Replaces per-milestone invoicing.
  const [projectInvoiceOpen, setProjectInvoiceOpen] = useState(false)
  // Manual push of the rolling CO invoice to QuickBooks (step 4b, QB mode).
  const [coPushOpen, setCoPushOpen] = useState(false)
  const [coPushInvoice, setCoPushInvoice] = useState<Invoice | null>(null)
  const [coPushLines, setCoPushLines] = useState<InvoiceLineItem[]>([])
  const [adHocInvoiceOpen, setAdHocInvoiceOpen] = useState(false)
  // Send-estimate modal (MillSuite-native PDF).
  const [sendEstimateOpen, setSendEstimateOpen] = useState(false)
  // Re-parse drawings modal. Opens when the operator clicks the
  // action-bar button; reads source_pdf_paths from intake_context,
  // re-runs the parser, and surfaces a diff against current scope.
  const [reparseOpen, setReparseOpen] = useState(false)

  // ── Load ──

  // Refactored to a useCallback so the page can reload itself on focus
  // change. Pre-prod approve clicks happen on a different page; without a
  // refresh hook the project page banner / subproject card would still
  // read stale subproject_approval_status data when the user navigates
  // back here. (Item 1 of the post-sale-2 cleanup.)
  const reload = useCallback(async () => {
    if (!projectId || !org?.id) return
    setLoading(true)
    const [projRes, subsRes, rateBook, deptRes, swtFeatures] = await Promise.all([
      supabase.from('projects').select('*').eq('id', projectId).single(),
      supabase
        .from('subprojects')
        .select('*')
        .eq('project_id', projectId)
        .order('sort_order'),
      loadRateBook(org!.id),
      supabase
        .from('departments')
        .select('id, name')
        .eq('org_id', org!.id),
      // Solid Wood Top features (120) — only for WORDING the estimate's
      // Features block; pricing never reads this (the lines carry it).
      listSwtFeatures(org!.id),
    ])
    const subs = (subsRes.data || []) as Subproject[]

    // Load estimate lines for every subproject in parallel, then roll each up.
    const linesBySub = await Promise.all(
      subs.map(async (sub) => {
        const lines = await loadEstimateLines(sub.id)
        return { subId: sub.id, lines }
      })
    )

    // Use the rate off the row we just loaded (not the render-time `shopRate`,
    // which is a tick behind on first load) so cards price at the job's
    // locked rate immediately.
    const loadedProject = projRes.data as Project | null

    const cardData: SubCardData[] = subs.map((sub) => {
      const subLines =
        linesBySub.find((x) => x.subId === sub.id)?.lines || ([] as EstimateLine[])
      // ⛔ THE FREEZE IS PER-SUBPROJECT (108), so the rate is resolved INSIDE
      // the map, not once above. New scope on an imported job prices at the
      // real rate; Built's migrated rooms stay frozen at their quoted lump.
      const perSubCtx: PricingContext = {
        shopRate: effectiveShopRate(loadedProject, orgShopRate, sub),
        consumableMarkupPct: effectiveConsumablePct(
          loadedProject,
          org?.consumable_markup_pct,
          sub.consumable_markup_pct,
          sub,
        ),
        // Subproject rollups always run at COST. Margin is applied
        // exactly once at the project total below.
        profitMarginPct: 0,
      }
      const rollup = computeSubprojectRollup(
        subLines,
        rateBook.itemsById,
        new Map(),
        perSubCtx,
        (sub as { quantity?: number }).quantity ?? 1,
      )
      // Finish-spec count comes from:
      //   - composer slots (carcassMaterial / doorMaterial / exteriorFinish
      //     ≠ Prefinished sentinel) on each composer line, AND
      //   - freeform lines that opted into the approval flow via
      //     spec_label (migration 034) — one spec per such line.
      // Lines with neither contribute 0 — they're back-of-house cost
      // items with no client-facing decision.
      const finishSpecCount = subLines.reduce((s, l) => {
        if (l.product_key && l.product_slots) {
          return s + countFinishSpecsFromSlots(l.product_slots as any)
        }
        if (l.spec_label && l.spec_label.trim().length > 0) {
          return s + 1
        }
        return s
      }, 0)
      const installPrefill = {
        guys: sub.install_guys,
        days: sub.install_days,
        complexityPct: sub.install_complexity_pct,
        ratePerHour: sub.install_rate_per_hour,
        included: sub.install_included ?? false,
      }
      // Same per-sub rate as the rollup above, off the LOADED row — the
      // render-time `shopRate` is a tick behind on first load (it fell back to
      // the org's current rate), and it isn't per-sub (108). Matches
      // lib/project-totals, which prices a frozen sub's install at 0.
      const installPrefillCost = computeInstallCost(installPrefill, perSubCtx.shopRate)
      const installPrefillHours = computeInstallHours(installPrefill)
      return {
        sub,
        rollup,
        lineCount: subLines.length,
        finishSpecCount,
        installPrefillCost,
        installPrefillHours,
      }
    })

    // Phase 8 actuals: load time_entries totals per subproject + build a
    // deptId → LaborDept key map so the per-dept drawer can show actuals
    // alongside estimates. Matches by departments.name (case-insensitive)
    // against the canonical LaborDept labels; custom depts stay unmapped.
    const subIds = subs.map((s) => s.id)
    const actuals = subIds.length > 0
      ? await loadSubprojectActualHours(subIds)
      : ({} as SubActualsMap)

    // ⛔ THE PROJECT'S TOTAL, SEPARATELY, AND IT IS NOT THE SUM OF THE SUBS.
    // `loadSubprojectActualHours` filters `.in('subproject_id', …)` and skips
    // any row whose subproject_id is null — but clocking in only requires a
    // PROJECT (`/time` gates its button on `timerProjectId` alone, and the
    // insert writes `subproject_id: timerSubprojectId || null`). So every
    // hour logged without picking a sub was invisible to this page, and the
    // production progress bar it feeds sat at 0% while time was being
    // tracked. /projects has always used this loader and shown the bigger
    // number, so the two pages disagreed.
    const projActuals = await loadProjectActuals(projectId)
    const deptKeyMap: Record<string, LaborDept> = {}
    for (const d of (deptRes.data || []) as Array<{ id: string; name: string }>) {
      const n = (d.name || '').toLowerCase()
      if (n.includes('eng')) deptKeyMap[d.id] = 'eng'
      else if (n.includes('cnc')) deptKeyMap[d.id] = 'cnc'
      else if (n.includes('assembly') || n.includes('bench')) deptKeyMap[d.id] = 'assembly'
      else if (n.includes('finish') || n.includes('paint') || n.includes('sand')) deptKeyMap[d.id] = 'finish'
      else if (n.includes('install')) deptKeyMap[d.id] = 'install'
    }

    // Item 1: subproject_approval_status for the live banner + card badges.
    // Only matters post-sold (the view returns rows for every sub regardless,
    // but pre-sold UI doesn't read it). Always loaded so the focus refresh
    // path doesn't need to branch on stage.
    const statuses = subIds.length > 0
      ? await loadSubprojectStatusMap(subIds)
      : ({} as Record<string, SubprojectStatus>)

    // Historical: three most-recently-sold projects by the same org, other
    // than this one. Good enough for "similar past projects" MVP.
    const { data: histData } = await supabase
      .from('projects')
      .select('id, name, client_name, bid_total, updated_at, stage')
      .eq('org_id', org!.id)
      .eq('stage', 'sold')
      .neq('id', projectId)
      .order('updated_at', { ascending: false })
      .limit(3)

    // Milestones.
    const ms = await loadMilestones(projectId)
    // Invoices for this project — used to (a) hide the "Generate
    // invoice" button on milestones that already have a non-void
    // invoice, and (b) lock the milestone's status pill to mirror
    // the linked invoice's status. Void invoices are excluded so the
    // milestone reverts to its normal manual toggle.
    const invs = await loadInvoicesForProject(projectId)
    setInvoices(invs)
    const milestoneMap = new Map<
      string,
      { id: string; status: InvoiceStatus; invoice_number: string; due_date: string }
    >()
    for (const i of invs) {
      if (i.status === 'void' || !i.linked_milestone_id) continue
      // If multiple non-void invoices reference the same milestone
      // (rare — would mean an old draft + a new active), keep the
      // first one we hit (loadInvoicesForProject orders by date desc,
      // so this is the latest).
      if (!milestoneMap.has(i.linked_milestone_id)) {
        milestoneMap.set(i.linked_milestone_id, {
          id: i.id,
          status: i.status,
          invoice_number: i.invoice_number,
          due_date: i.due_date,
        })
      }
    }
    setMilestoneInvoiceMap(milestoneMap)

    setProject(projRes.data as Project)
    setCards(cardData)
    setSubActuals(actuals)
    setProjectActualMinutes(projActuals.totalMinutes)
    setProjectActualByDeptId(projActuals.byDeptMinutes)
    setDeptKeyById(deptKeyMap)
    setSubStatusMap(statuses)
    setMilestones(ms)
    setMilestonesLoaded(true)
    setMilestonesDirty(false)
    setHistorical(
      (histData || []).map((h: any) => ({
        id: h.id,
        name: h.name,
        client: h.client_name,
        meta: new Date(h.updated_at).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        }),
        total: Number(h.bid_total) || 0,
      }))
    )

    // Seed QB lines from the computed per-subproject totals. Descriptions
    // start as "<Name> — custom millwork" (the mockup convention) but the
    // user is expected to edit each one before sending.
    // Pricing-architecture cleanup: subproject rollups are at COST now, so
    // we apply the per-bucket margins here (migration 052) to surface
    // customer-facing prices on each QB line. Because computeBucketedPrice
    // is linear per bucket, the sum of the QB line prices equals the
    // project total. Install prefill cost rides in the install bucket.
    // ⛔ PER-SUB FREEZE (108) APPLIES HERE TOO — these numbers go onto a CLIENT
    // INVOICE. Marking up a migrated room bills Built's price twice; leaving a
    // change order's new scope at cost invoices it with no margin at all.
    const qbMargins = resolveMarginsForNewScope(projRes.data as Project | null, org)
    // One plain string per Solid Wood Top line that carries features, for the
    // estimate / QB description ("2 × Bowtie · Hand-rubbed finish").
    const swtFeatureWording = (subId: string): string[] => {
      const lines = linesBySub.find((x) => x.subId === subId)?.lines || []
      const out: string[] = []
      for (const l of lines) {
        if (l.product_key !== 'countertop') continue
        const slots = (l.product_slots || {}) as { swtFeatures?: SwtFeatureUse[]; pieceLengthIn?: number; pieceWidthIn?: number }
        const rows = computeSwtFeatureRollup(
          slots.swtFeatures,
          swtFeatures,
          defaultSqft(Number(slots.pieceLengthIn) || 0, Number(slots.pieceWidthIn) || 0),
        ).rows
        if (rows.length === 0) continue
        const words = describeSwtFeatures(rows)
        const n = Number(l.quantity) || 1
        out.push(n > 1 ? `${words} (each of ${n} tops)` : words)
      }
      return out
    }
    setQbLines(
      cardData.map(({ sub, rollup, installPrefillCost }) => {
        const price = Math.round(
          computeBucketedPrice(
            {
              laborCost: rollup.laborCost,
              materialCost: rollup.materialCost,
              hardwareCost: rollup.hardwareCost,
              consumablesCost: rollup.consumablesCost,
              installCost: rollup.installCost + installPrefillCost,
              optionsCost: rollup.optionsCost,
              customCost: rollup.customCost,
            },
            isSubFrozen(loadedProject, sub)
              ? { laborMarginPct: 0, installMarginPct: 0, materialMarginPct: 0, consumableMarginPct: 0 }
              : qbMargins,
          ).priceTotal,
        )
        return {
          subId: sub.id,
          // Line headline = the subproject name. The QB service item (activity
          // type) is the line's Product/Service; the scope goes in `spec`.
          desc: sub.name,
          // Rich scope description (material / details / exclusions) — the same
          // text the QB line item gets on push. Editable in the preview.
          spec: buildRichDescription(sub, { features: swtFeatureWording(sub.id) }),
          activityType: sub.activity_type || DEFAULT_ACTIVITY_TYPE,
          qty: '1',
          rate: price,
          amount: price,
          subQty: Math.max(1, Math.round(Number((sub as { quantity?: number }).quantity) || 1)),
        }
      })
    )

    setLoading(false)
  }, [projectId, org?.id, org?.consumable_markup_pct, org?.profit_margin_pct, shopRate])

  useEffect(() => {
    reload()
  }, [reload])

  // Change orders for the project (v2 flow). Loaded separately from the rollup.
  const refreshCOs = useCallback(() => {
    loadChangeOrdersForProject(projectId).then(setChangeOrders)
  }, [projectId])
  useEffect(() => {
    refreshCOs()
  }, [refreshCOs])

  // ── CO v2: the open doc + its drafts ──────────────────────────────────────
  const refreshCoDocs = useCallback(async () => {
    const docs = await loadCoDocsWithItems(projectId)
    const open = docs.find((d) => d.doc.status === 'open') || null
    setCoDoc(open?.doc ?? null)
    setCoItems(open?.items ?? [])
    // ⛔ ACCEPTED DOCS MUST STAY REACHABLE. Once accepted a doc is no longer
    // the open one, so the panel above stops rendering it — and without this
    // list the signed document, its PDF and the record of what was agreed all
    // become unreachable at exactly the moment they start to matter.
    setCoHistory(docs.filter((d) => d.doc.status !== 'open'))
  }, [projectId])
  useEffect(() => {
    void refreshCoDocs()
  }, [refreshCoDocs])

  // Pricing context for the draft modal. Loaded once per project: the modal
  // prices on every keystroke and must not hit the database to do it.
  useEffect(() => {
    let alive = true
    void loadProjectPricing(projectId).then((p) => {
      if (alive) setCoPricing(p)
    })
    return () => {
      alive = false
    }
  }, [projectId])

  /**
   * Run a change-order mutation, then reload.
   *
   * ⚠️ RELOADS THE PROJECT TOO, not just the doc. Acceptance materialises
   * subprojects and moves `bid_total`; refreshing only the CO panel would
   * leave the cards and the header showing the pre-acceptance job while the
   * panel said it was applied.
   */
  const runCo = useCallback(
    async (fn: () => Promise<string | null>) => {
      if (coV2Busy) return
      setCoV2Busy(true)
      setCoError(null)
      try {
        const err = await fn()
        if (err) setCoError(err)
      } catch (e) {
        setCoError(e instanceof Error ? e.message : 'Something went wrong.')
      } finally {
        await refreshCoDocs()
        reload()
        setCoV2Busy(false)
      }
    },
    [coV2Busy, refreshCoDocs, reload],
  )

  const subNameById = useMemo(() => {
    const m = new Map<string, string>()
    for (const c of cards) m.set(c.sub.id, c.sub.name)
    return m
  }, [cards])

  /** lineId → its contract value, for the revise modal's credit half. */
  const [lineContractPrices, setLineContractPrices] = useState<Record<string, number>>({})

  /** Open the revise modal for a sub: its contract lines + their prices. */
  const openRevise = useCallback(
    async (sub: Subproject) => {
      if (!coDoc) return
      setCoError(null)
      const { data, error } = await supabase
        .from('estimate_lines')
        .select('id, description, quantity, unit, product_key, product_slots, sort_order')
        .eq('subproject_id', sub.id)
        .order('sort_order', { ascending: true })
      if (error) {
        setCoError('Could not read that scope’s lines.')
        return
      }
      const existing = coItems.find(
        (i) => i.subproject_id === sub.id && i.kind === 'edit_sub',
      )
      if (coPricing) {
        setLineContractPrices(await priceContractLinesIndividually(coPricing, sub.id))
      }
      setReviseFor({
        sub,
        lines: (data || []) as ContractLine[],
        item: existing ?? null,
      })
    },
    [coDoc, coItems, coPricing],
  )

  /** subproject id → what the OPEN change order does to it. Drives the card
   *  highlight; empty when there's no open doc, which is the common case. */
  const coTouch = useMemo(() => {
    const m = new Map<string, CoDocItem['kind']>()
    for (const i of coItems) if (i.subproject_id) m.set(i.subproject_id, i.kind)
    return m
  }, [coItems])

  const [coBusy, setCoBusy] = useState<string | null>(null)
  async function handleCoAction(co: ChangeOrder, action: 'send' | 'accept' | 'decline' | 'delete' | 'pdf') {
    if (coBusy) return
    setCoBusy(co.id)
    try {
      if (action === 'pdf') {
        await downloadChangeOrderPdf(co.id)
      } else if (action === 'send') {
        await sendCoToClient(co.id)
      } else if (action === 'accept') {
        await approveCo(co.id)
      } else if (action === 'decline') {
        await rejectCo(co.id)
      } else if (action === 'delete') {
        await voidCo(co.id)
      }
      if (action !== 'pdf') {
        refreshCOs()
        // Accepting a priced CO opens/appends the rolling CO invoice; reload
        // so the invoice summary + totals reflect it.
        if (action === 'accept') reload()
      }
    } catch (err: any) {
      showToast(err?.message || 'Change order action failed.')
    } finally {
      setCoBusy(null)
    }
  }

  // Recompute the derived "ready for production" gate whenever the project
  // or its approval / deposit inputs change. Read-only — production starts
  // manually via the Start production button (no auto-advance).
  useEffect(() => {
    if (!project || project.stage !== 'sold') {
      setReadyForProduction(false)
      setDepositReceived(true)
      return
    }
    let cancelled = false
    isReadyForProduction(projectId).then((ready) => {
      if (!cancelled) setReadyForProduction(ready)
    })
    isDepositReceived(projectId).then((got) => {
      if (!cancelled) setDepositReceived(got)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, project?.stage, subStatusMap, milestones])

  async function handleMarkDeposit() {
    if (markingDeposit) return
    // QB mode: this is a manual OVERRIDE (rare failsafe) — no internal invoice
    // is created; it just pushes past the deposit gate. Confirm to avoid a
    // mis-click, since the real path is the QB watcher.
    if (qbMode) {
      const ok = await confirm({
        title: 'Override the deposit check?',
        message:
          'Use only when a QuickBooks payment is confirmed or forthcoming and the sync hasn’t caught it yet. This pushes the project past the deposit gate without recording a payment.',
        confirmLabel: 'Override — deposit forthcoming',
      })
      if (!ok) return
    }
    setMarkingDeposit(true)
    try {
      const done = await markDepositReceived(projectId)
      if (!done) {
        showToast('No project total to invoice yet — add priced subprojects first.')
        return
      }
      setDepositReceived(true)
      announce('ms:deposit-received')
      showToast(qbMode ? 'Deposit override applied.' : 'Deposit recorded on the contract invoice.')
      const ready = await isReadyForProduction(projectId)
      setReadyForProduction(ready)
      reload()
    } catch (err: any) {
      showToast(err?.message || 'Could not mark the deposit.')
    } finally {
      setMarkingDeposit(false)
    }
  }

  // Operator-driven sold → production transition — the only writer. Guards
  // on the readiness gate, flips the stage, and seeds schedule allocations
  // (the seeding the old auto-advance used to do).
  async function handleStartProduction() {
    if (startingProduction) return
    setStartingProduction(true)
    try {
      const ok = await startProduction(projectId)
      if (!ok) {
        showToast('Not ready for production yet — check approvals, deposit and the handoff on the pre-production page.')
        return
      }
      setProject((p) => (p ? { ...p, stage: 'production' } : p))
      announce('ms:production-started')
      showToast('Production started. Schedule allocations seeded.')
      reload()
    } finally {
      setStartingProduction(false)
    }
  }

  // Approval override (6c item 3) — owner-only, confirm-gated. For jobs whose
  // sign-off happened outside MillSuite (Built-OS imports): closes the
  // remaining approval cards with an audit note, then starts production. The
  // deposit gate still applies.
  async function handleForceStartProduction() {
    if (startingProduction) return
    const ok = await confirm({
      title: 'Force start production?',
      message:
        'This closes every remaining approval card on this project and marks them approved ' +
        'with a note that sign-off happened outside MillSuite. Sample approvals and drawing ' +
        'reviews will be skipped — the audit trail will show they were overridden, not obtained. ' +
        'Use this for imported jobs that were already approved in Built OS. The deposit is still required.',
      confirmLabel: 'Force start production',
      variant: 'danger',
    })
    if (!ok) return
    setStartingProduction(true)
    try {
      const res = await forceStartProduction(projectId, { actorUserId: user?.id })
      if (!res.ok) {
        showToast(
          res.reason === 'deposit'
            ? 'Approvals overridden, but the deposit still needs recording before production.'
            : 'Could not start production — try again.',
        )
        reload()
        return
      }
      setProject((p) => (p ? { ...p, stage: 'production' } : p))
      announce('ms:production-started')
      showToast(
        `Production started. ${res.approvedCount} approval card(s) overridden; allocations seeded.`,
      )
      reload()
    } finally {
      setStartingProduction(false)
    }
  }

  // (Removed the refresh-on-tab-focus hook — it re-ran the full rollup load on
  // every return to the tab, which read as a jarring reload. The page already
  // loads fresh on navigation; approval-status staleness from another tab is a
  // narrow edge not worth the constant refetch.)

  // ── Project-level rollup (summed across subs) ──

  const proj: ProjectRollup = useMemo(() => {
    // Cost buckets stay at COST. Project markup is applied exactly once
    // at the project total, surfacing as marginAmount + priceTotal.
    // Subproject views display the same cost numbers — no double-markup,
    // no surprise discrepancies between subproject card and breakdown.
    const acc: ProjectRollup = {
      total: 0,
      subtotal: 0,
      marginPct: 0,
      costTotal: 0,
      marginAmount: 0,
      priceTotal: 0,
      laborGroupCost: 0,
      installGroupCost: 0,
      materialGroupCost: 0,
      consumableGroupCost: 0,
      laborPrice: 0,
      installPrice: 0,
      materialPrice: 0,
      consumablePrice: 0,
      blendedMarginPct: 0,
      hoursByDept: { eng: 0, cnc: 0, assembly: 0, finish: 0, install: 0 },
      totalHours: 0,
      laborCost: 0,
      materialCost: 0,
      hardwareCost: 0,
      installCost: 0,
      consumablesCost: 0,
      optionsCost: 0,
      customCost: 0,
      installSubprojectTotal: 0,
      finishSpecCount: 0,
      actualMinutes: 0,
      actualByDept: { eng: 0, cnc: 0, assembly: 0, finish: 0, install: 0 },
      actualUnmappedMinutes: 0,
    }
    for (const {
      sub,
      rollup,
      finishSpecCount,
      installPrefillCost,
      installPrefillHours,
    } of cards) {
      // Cost buckets — install prefill cost lands in installCost.
      acc.laborCost += rollup.laborCost
      acc.materialCost += rollup.materialCost
      acc.hardwareCost += rollup.hardwareCost
      acc.installCost += rollup.installCost + installPrefillCost
      acc.consumablesCost += rollup.consumablesCost
      acc.optionsCost += rollup.optionsCost
      acc.customCost += rollup.customCost

      // Hours — install prefill hours land ONLY on hoursByDept.install,
      // not in totalHours (dogfood3 invariant 17b). Install hours
      // surface on the Install breakdown row alongside their $; Labor
      // row reflects line-driven labor only.
      acc.hoursByDept.eng += rollup.hoursByDept.eng
      acc.hoursByDept.cnc += rollup.hoursByDept.cnc
      acc.hoursByDept.assembly += rollup.hoursByDept.assembly
      acc.hoursByDept.finish += rollup.hoursByDept.finish
      acc.hoursByDept.install += rollup.hoursByDept.install + installPrefillHours
      acc.totalHours += rollup.totalHours

      acc.finishSpecCount += finishSpecCount
      // installSubprojectTotal is at COST now (subproject rollups run
      // at cost). Kept for any downstream reader; can drop in follow-up.
      if (isInstallSub(sub))
        acc.installSubprojectTotal += rollup.total + installPrefillCost

      // Phase 8: fold in actuals for this sub.
      const a = subActuals[sub.id]
      if (a) {
        acc.actualMinutes += a.totalMinutes
        for (const [deptId, mins] of Object.entries(a.byDeptMinutes)) {
          const key = deptKeyById[deptId]
          if (key) acc.actualByDept[key] += mins
          else acc.actualUnmappedMinutes += mins
        }
      }
    }

    // Migration 052: apply the three per-bucket margins via the shared
    // helper (same code path as lib/project-totals.ts — no divergence).
    //
    // ⛔ SPLIT BY FREEZE (108), exactly as recomputeProjectBidTotal does. A
    // frozen sub's cost IS its price; a live sub's cost carries margin. One
    // sum through one margin gets one of the two wrong by the whole margin —
    // and this page's number is what the header shows against bid_total, so a
    // divergence here reads as the contract total being wrong.
    const frozenB = emptyBuckets()
    const liveB = emptyBuckets()
    for (const { sub, rollup, installPrefillCost } of cards) {
      addBuckets(isSubFrozen(project, sub) ? frozenB : liveB, {
        ...rollup,
        installCost: rollup.installCost + installPrefillCost,
      })
    }
    const mixed = priceMixedBuckets(frozenB, liveB, margins)
    const priced = {
      ...computeBucketedPrice(
        {
          laborCost: acc.laborCost,
          materialCost: acc.materialCost,
          hardwareCost: acc.hardwareCost,
          consumablesCost: acc.consumablesCost,
          installCost: acc.installCost,
          optionsCost: acc.optionsCost,
          customCost: acc.customCost,
        },
        margins,
      ),
      // ⚠️ Only the PRICE side is re-derived from the split; the cost-side
      // group figures above are margin-independent and stay as they were.
      priceTotal: mixed.priceTotal,
      marginAmount: mixed.priceTotal - (acc.laborCost + acc.materialCost + acc.hardwareCost + acc.consumablesCost + acc.installCost + acc.optionsCost + acc.customCost),
    }
    priced.blendedMarginPct =
      priced.priceTotal > 0 ? (priced.marginAmount / priced.priceTotal) * 100 : 0
    acc.costTotal = priced.costTotal
    acc.priceTotal = priced.priceTotal
    acc.marginAmount = priced.marginAmount
    acc.marginPct = priced.blendedMarginPct
    acc.blendedMarginPct = priced.blendedMarginPct
    acc.laborGroupCost = priced.laborGroupCost
    acc.installGroupCost = priced.installGroupCost
    acc.materialGroupCost = priced.materialGroupCost
    acc.consumableGroupCost = priced.consumableGroupCost
    acc.laborPrice = priced.laborPrice
    acc.installPrice = priced.installPrice
    acc.materialPrice = priced.materialPrice
    acc.consumablePrice = priced.consumablePrice

    // Deprecated aliases kept for downstream readers.
    acc.subtotal = acc.costTotal
    acc.total = acc.priceTotal

    return acc
  }, [cards, subActuals, deptKeyById, margins])

  /**
   * Each subproject's PRICE, in whole dollars, guaranteed to sum to the
   * project total.
   *
   * The cards used to show pre-margin COST while the header showed PRICE, so a
   * project read as though its parts didn't add up to its total — Andrew:
   * "it shows premargin but the project total is the correct price".
   *
   * ⛔ THE MARGINS OBJECT IS THE PROJECT'S, NOT A FRESH ONE. That is what keeps
   * an IMPORTED job frozen: the importer pins its margins to 0, so price ==
   * cost and these cards keep showing the number Built quoted. Re-deriving
   * margins here would be the fourth surface to re-price a frozen job.
   *
   * ⛔ install prefill rides in the install bucket, exactly as the project
   * total folds it in above — it is NOT scaled by `quantity` (097), and it is
   * not part of `rollup`'s own buckets.
   */
  const subPriceById = useMemo(() => {
    const out: Record<string, number> = {}
    if (cards.length === 0) return out

    // Same bucket mapping the project total uses, one subproject at a time.
    // ⛔ AND THE SAME PER-SUB FREEZE (108): a migrated room prices at cost, a
    // change order's new scope prices at margin. Using one rule for both makes
    // these cards stop summing to the header — which is the exact complaint
    // this map was built to fix.
    const exact = cards.map(({ sub, rollup, installPrefillCost }) =>
      computeBucketedPrice(
        {
          laborCost: rollup.laborCost,
          materialCost: rollup.materialCost,
          hardwareCost: rollup.hardwareCost,
          consumablesCost: rollup.consumablesCost,
          installCost: rollup.installCost + installPrefillCost,
          optionsCost: rollup.optionsCost,
          customCost: rollup.customCost,
        },
        isSubFrozen(project, sub)
          ? { laborMarginPct: 0, installMarginPct: 0, materialMarginPct: 0, consumableMarginPct: 0 }
          : margins,
      ).priceTotal,
    )

    // computeBucketedPrice is linear per bucket, so these MUST already sum to
    // the project price bar rounding. If they don't, something is in the total
    // that belongs to no subproject — and forcing the sum would smear that
    // amount invisibly across the cards instead of showing it. Say so and
    // leave the numbers honest.
    const drift = allocationDrift(exact, proj.priceTotal)
    if (drift > 1) {
      console.warn(
        `subproject prices are $${drift.toFixed(2)} away from the project total — ` +
          'not allocating. Something in the total belongs to no subproject.',
      )
      cards.forEach(({ sub }, i) => {
        out[sub.id] = Math.round(exact[i])
      })
      return out
    }

    const allocated = allocateRounded(exact, proj.priceTotal)
    cards.forEach(({ sub }, i) => {
      out[sub.id] = allocated[i]
    })
    return out
  }, [cards, margins, proj.priceTotal])

  // Item 6 + dashboard fix: keep projects.bid_total in sync with the live
  // priceTotal so every list surface that reads it (sales card, kanban,
  // /projects card, dashboard report, pre-prod header) stays current. We
  // only write when the diff is > $1 to avoid a churning update loop on
  // floating-point rounding noise. Best-effort — failures here log and
  // don't block render.
  useEffect(() => {
    if (!project) return
    // Temp projects (117) are hours only — never write a price for them.
    if ((project as { temp_at?: string | null }).temp_at) return
    // ⛔ NEVER ON SOLD WORK (2026-10-22). Past sold, bid_total is the CONTRACT:
    // the handoff writes it at the sale and change-order acceptance moves it
    // through lib/project-totals on purpose. A difference seen here is drift
    // (a pricing-path bug, a settings change, bad data), and writing it would
    // silently re-price a signed job just because someone opened the page —
    // Batia · Final would have dropped $232,891 → $208,251. Leave it, say so.
    if (!isPresold(project.stage)) {
      const stored = Number(project.bid_total) || 0
      if (proj.priceTotal > 0 && Math.abs(stored - proj.priceTotal) > 1) {
        console.warn(`bid_total drift on a sold job — stored ${stored}, live ${Math.round(proj.priceTotal)}; not written`)
      }
      return
    }
    if (proj.priceTotal <= 0) return
    const stored = Number(project.bid_total) || 0
    if (Math.abs(stored - proj.priceTotal) <= 1) return
    const next = Math.round(proj.priceTotal)
    ;(async () => {
      const { error } = await supabase
        .from('projects')
        .update({ bid_total: next, updated_at: new Date().toISOString() })
        .eq('id', project.id)
      if (error) {
        console.error('bid_total writeback', error)
        return
      }
      setProject((prev) => (prev ? { ...prev, bid_total: next } : prev))
    })()
  }, [project?.id, project?.bid_total, project?.stage, proj.priceTotal])

  // ── Actions ──

  // The actual sold commit lives on /projects/[id]/handoff, which walks the
  // user through pre-prod + schedule + invoice + lock review before flipping
  // the stage. This button just routes there — no confirm-dialog surprise.
  function handleMarkSold() {
    if (!project) return
    router.push(`/projects/${project.id}/handoff`)
  }

  function showToast(msg: string) {
    setToast(msg)
    setTimeout(() => setToast(null), 2600)
  }

  function startRename() {
    if (!project) return
    setNameDraft(project.name)
    setRenaming(true)
  }

  async function saveProjectName() {
    if (!project || renameSaving) return
    const clean = nameDraft.trim()
    // Empty or unchanged = just close; nothing to write.
    if (!clean || clean === project.name) {
      setRenaming(false)
      return
    }
    setRenameSaving(true)
    try {
      await updateProjectName(project.id, clean, org?.id)
      setProject((p) => (p ? { ...p, name: clean } : p))
      setRenaming(false)
      showToast('Project renamed')
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not rename this project')
    } finally {
      setRenameSaving(false)
    }
  }

  // ── Estimate: direct download + explicit "mark as sent" ──
  const [downloadingEstimate, setDownloadingEstimate] = useState(false)
  async function handleDownloadEstimate() {
    if (downloadingEstimate) return
    setDownloadingEstimate(true)
    try {
      await downloadEstimatePdf(projectId, buildEstimatePayload())
    } catch (err: any) {
      showToast(err?.message || 'Could not download the estimate.')
    } finally {
      setDownloadingEstimate(false)
    }
  }
  async function handleMarkEstimateSent() {
    const now = new Date().toISOString()
    const { error } = await supabase
      .from('projects')
      .update({ estimate_sent_at: now })
      .eq('id', projectId)
    if (error) {
      showToast('Could not mark the estimate sent.')
      return
    }
    setProject((p) => (p ? ({ ...p, estimate_sent_at: now } as typeof p) : p))
    if (org?.id) {
      void recordProjectEvent({
        orgId: org.id,
        projectId,
        eventType: 'estimate_sent',
        label: 'Estimate marked sent',
        actorUserId: user?.id ?? null,
      })
    }

    // Sending the estimate IS the move from "new lead" to a real opportunity,
    // so advance the stage rather than making the operator drag the card.
    //
    // ⛔ ONLY from new_lead. Re-sending an estimate on a 90% or sold project
    // must never walk it backwards — a stage is the shop's own judgement of
    // where a job stands, and this is the one place it could be silently
    // overwritten. Drag on the kanban stays free to move it anywhere after.
    if (project?.stage === 'new_lead') {
      try {
        await updateProjectStage(projectId, 'fifty_fifty')
        setProject((p) => (p ? { ...p, stage: 'fifty_fifty' } : p))
        showToast('Estimate sent · moved to 50/50.')
        return
      } catch (e) {
        // The send itself already landed; a failed stage bump is not worth
        // telling the operator the send failed.
        console.error('auto-advance to fifty_fifty', e)
      }
    }
    showToast('Estimate marked as sent.')
  }

  // ── Reorder subprojects (drag handle → persist sort_order) ──
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  async function reorderSubprojects(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= cards.length || to >= cards.length) return
    const next = [...cards]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    // Optimistic: renumber sort_order to match the new positions.
    setCards(next.map((c, i) => ({ ...c, sub: { ...c.sub, sort_order: i } })))
    await Promise.all(
      next.map((c, i) =>
        supabase.from('subprojects').update({ sort_order: i }).eq('id', c.sub.id),
      ),
    )
  }

  // ── Add install block (project-level) ──
  // Creates the project's install subproject in one click: an install activity
  // type + the QB item's install terms auto-filled as the description. Install
  // labor is priced via the InstallPrefill card on its editor (guys/days/rate).
  // One per project — if one exists, jump to it instead of making a second.
  const [addingInstall, setAddingInstall] = useState(false)
  async function addInstallBlock() {
    if (!org?.id || addingInstall) return
    const existing = cards.find((c) => isInstallSub(c.sub))
    if (existing) {
      router.push(`/projects/${projectId}/subprojects/${existing.sub.id}`)
      return
    }
    setAddingInstall(true)
    const activityType = 'Delivery, Install & Project Management - Commercial'
    // Auto-fill the install terms from the QB item description (best-effort).
    let details: string[] = []
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()
      const res = await fetch('/api/qb/items', {
        headers: { Authorization: `Bearer ${session?.access_token ?? ''}` },
      })
      if (res.ok) {
        const json = await res.json()
        const item = (json.items || []).find(
          (i: { name?: string | null }) =>
            (i.name || '').toLowerCase() === activityType.toLowerCase(),
        )
        if (item?.description) {
          details = String(item.description)
            .split('\n')
            .map((s: string) => s.trim())
            .filter(Boolean)
        }
      }
    } catch {
      /* cache cold / offline — create with an empty description */
    }
    const nextOrder = cards.reduce((m, c) => Math.max(m, c.sub.sort_order ?? 0), -1) + 1
    const { data, error } = await supabase
      .from('subprojects')
      .insert({
        project_id: projectId,
        org_id: org.id,
        name: 'Installation',
        sort_order: nextOrder,
        activity_type: activityType,
        details_json: details,
        description: details.length ? details.join('\n\n') : null,
        consumable_markup_pct: org.consumable_markup_pct ?? null,
        install_included: true,
      })
      .select('id')
      .single()
    setAddingInstall(false)
    if (error || !data) {
      showToast('Could not add install.')
      return
    }
    router.push(`/projects/${projectId}/subprojects/${data.id}`)
  }

  const qbTotal = qbLines.reduce((s, l) => s + (l.amount || 0), 0)

  // CO invoices (step 4, batch-and-lock): a project can have several — each is
  // a batch of approved COs. The open (un-pushed) one keeps taking new COs;
  // once pushed to QB it locks and a fresh one opens. Surfaced as rows in the
  // CO section with per-invoice QB status.
  const coInvoiceIds = new Set(
    changeOrders.map((c) => c.co_invoice_id).filter((x): x is string => !!x),
  )
  const coInvoices = invoices
    .filter((i) => coInvoiceIds.has(i.id) && i.status !== 'void')
    .sort((a, b) => a.invoice_number.localeCompare(b.invoice_number))
  // Contract invoice(s) for the Documents section = non-void invoices that
  // aren't CO invoices.
  const contractInvoices = invoices
    .filter((i) => !coInvoiceIds.has(i.id) && i.status !== 'void')
    .sort((a, b) => a.invoice_number.localeCompare(b.invoice_number))
  // Stage-progression button moved below the project price (from the old
  // bottom action bar). One button per stage.
  const stageCover = project ? coverStageOf(project.stage) : null

  // ── P&L (sold jobs) — lib/project-pnl, pinned by verify-project-pnl ──
  // Money out (labor + material spent) vs money in (received) so far.
  // Budget hours are Σ hoursByDept, NOT proj.totalHours: install-prefill hours
  // live only on hoursByDept.install (invariant 17b) and install time is
  // tracked like any other, so leaving them out would put every install over.
  // The material allowance is every non-labor cost bucket (+ consumables);
  // change orders are lines by now, so both budgets are CO-aware. An imported
  // job's allowance is Built's per-sub material budget.
  const pnl = useMemo(() => {
    const estHours =
      proj.hoursByDept.eng + proj.hoursByDept.cnc + proj.hoursByDept.assembly + proj.hoursByDept.finish + proj.hoursByDept.install
    const materialAllowance = isImported
      ? importedMaterialBudget
      : proj.materialCost + proj.hardwareCost + proj.optionsCost + proj.customCost + proj.consumablesCost
    return computeProjectPnl({
      contract: Number(project?.bid_total) || proj.priceTotal,
      estHours,
      trackedHours: projectActualMinutes / 60,
      // TODAY's shop rate (Andrew 10-29: "the current hourly rate not what we
      // billed") — lib/project-pnl's header says why.
      rate: pnlRate(orgShopRate, project?.locked_shop_rate),
      materialAllowance,
      materialSpent: sumExpenses(expenses),
      received,
    })
  }, [proj, isImported, importedMaterialBudget, project?.bid_total, project?.locked_shop_rate, orgShopRate, projectActualMinutes, expenses, received])

  // ── Estimate PDF (MillSuite-native; available in both modes) ──
  // Builds the same computed lines shown on screen so the PDF total reconciles
  // with the project price. Consumed by SendEstimateModal (template picker +
  // download).
  function buildEstimatePayload(): EstimatePdfPayload {
    const taxPct = Number((org as any)?.default_tax_pct) || 0
    const subtotal = qbTotal
    const taxAmount = Math.round(subtotal * (taxPct / 100))
    return {
      lineItems: qbLines.map((l) => {
        // ⛔ The row must RECONCILE: qty × rate has to equal amount exactly, on
        // a document a client checks with a calculator. `amount` stays
        // authoritative (it's what makes the estimate total equal the project
        // total), so the rate is derived from it — NOT the other way round.
        // Rounding the rate to whole dollars and multiplying back would print
        // 4 × $2,968 = $11,871, which is visibly wrong; the PDF prints cents
        // on a rate that needs them.
        const q = Math.max(1, Math.round(l.subQty ?? 1))
        return {
          description: [l.desc, (l.spec || '').trim()].filter(Boolean).join('\n'),
          quantity: q,
          unit: null,
          unit_price: q > 1 ? l.amount / q : l.rate,
          amount: l.amount,
        }
      }),
      schedule: milestones.map((m) => ({
        label: m.label,
        pct: m.pct,
        trigger: TRIGGER_LABEL[m.trigger] ?? m.trigger,
        amount: Math.round((subtotal * m.pct) / 100),
      })),
      totals: { subtotal, taxPct, taxAmount, total: subtotal + taxAmount },
      terms: qbTerms,
    }
  }

  // ── QuickBooks push (only when the org's invoicing backend is QuickBooks) ──
  const qbMode = invoicingMode(org) === 'quickbooks'

  async function qbPost(path: string, payload: unknown) {
    const {
      data: { session },
    } = await supabase.auth.getSession()
    const res = await fetch(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session?.access_token ?? ''}`,
      },
      body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data?.error || 'QuickBooks push failed')
    return data
  }

  async function pushProjectInvoiceToQb() {
    if (!org?.id) return
    const fmt = (n: number) => '$' + Math.round(n).toLocaleString('en-US')
    const scheduleNote = milestones
      .map(
        (m) =>
          `${m.label} (${m.pct.toFixed(0)}%): ${fmt((qbTotal * m.pct) / 100)} — ${TRIGGER_LABEL[m.trigger]}`,
      )
      .join('\n')
    // 1. Push to QB first — if it fails, we don't leave an orphan MillSuite invoice.
    const data = await qbPost('/api/qb/push-invoice', {
      projectId,
      customerName: project?.client_name,
      lineItems: qbLines.map((l) => ({
        subprojectId: l.subId,
        activityType: l.activityType,
        description: [l.desc, (l.spec || '').trim()].filter(Boolean).join('\n'),
        amount: l.amount,
        qty: Number(l.qty) || 1,
        unitPrice: l.rate,
      })),
      memo: scheduleNote || undefined,
    })
    // 2. Record the MillSuite invoice (the contract), linked to the QB invoice,
    //    so AR/balance/draws track it and the watcher can apply payments.
    const inv = await createInvoice({
      invoice: {
        org_id: org.id,
        project_id: projectId,
        client_id: project?.client_id ?? null,
        invoice_date: new Date().toISOString().slice(0, 10),
        due_date: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
        tax_pct: Number((org as any)?.default_tax_pct) || 0,
        notes: scheduleNote || null,
      },
      lineItems: qbLines.map((l, i) => ({
        sort_order: i,
        description: [l.desc, (l.spec || '').trim()].filter(Boolean).join('\n'),
        quantity: Number(l.qty) || 1,
        unit: null,
        unit_price: l.rate,
        amount: l.amount,
        source_type: 'subproject',
        source_id: l.subId,
      })),
      markSent: true,
    })
    if (data?.qbInvoiceId) {
      await supabase
        .from('client_invoices')
        .update({ qbo_invoice_id: data.qbInvoiceId })
        .eq('id', inv.id)
    }
    setProjectInvoiceOpen(false)
    showToast(
      `Invoice ${inv.invoice_number} pushed to QuickBooks${data.docNumber ? ` (QB #${data.docNumber})` : ''}.`,
    )
    await reload()
  }

  // ── CO invoice → QuickBooks (step 4b; manual, operator-initiated) ──
  // Load a CO invoice's current lines and open the preview modal. From there
  // the operator confirms the push. Only offered in QB mode, before a push.
  async function openCoPush(inv: Invoice) {
    const full = await getInvoice(inv.id)
    if (!full) {
      showToast('Could not load the change-order invoice.')
      return
    }
    setCoPushInvoice(inv)
    setCoPushLines(full.lineItems)
    setCoPushOpen(true)
  }

  async function pushCoInvoiceToQb() {
    if (!coPushInvoice) return
    const data = await qbPost('/api/qb/push-invoice', {
      projectId,
      customerName: project?.client_name,
      invoiceId: coPushInvoice.id, // route stamps qbo_invoice_id back onto this row
      lineItems: coPushLines.map((l) => ({
        // CO lines aren't tied to a subproject activity; map to the org's
        // default QB item. Operator reviews in the preview before pushing.
        activityType: DEFAULT_ACTIVITY_TYPE,
        description: l.description,
        amount: l.amount,
        qty: Number(l.quantity) || 1,
        unitPrice: l.unit_price,
      })),
      memo: 'Change orders',
    })
    setCoPushOpen(false)
    showToast(
      `Change-order invoice ${coPushInvoice.invoice_number} pushed to QuickBooks${data.docNumber ? ` (QB #${data.docNumber})` : ''}.`,
    )
    await reload()
  }

  // ── Render states ──

  if (loading || !project) {
    return (
      <>
        <div className="min-h-[60vh] flex items-center justify-center text-sm text-[#9CA3AF]">
          Loading rollup…
        </div>
      </>
    )
  }

  // Temp project (117): hours only — the whole money page is replaced by a
  // name, its subs and est vs tracked. `select('*')` above carries temp_at
  // once the column exists; pre-117 it's simply undefined.
  if ((project as { temp_at?: string | null }).temp_at && org?.id) {
    return <TempProjectView orgId={org.id} projectId={projectId} name={project.name} />
  }

  return (
    <>
      <div className="min-h-screen bg-[#F9FAFB]" data-tour="project-home">
        {/* Project sub-bar — sticks below the global Nav (Nav is sticky
            top-0 z-50). top-14 = 56px = the Nav's natural height. */}
        <div className="sticky top-14 z-30 bg-white border-b border-[#E5E7EB] px-6 py-3 flex items-center justify-between">
          {/* Back goes to the board the job lives on (Andrew 2026-10-29):
              sold and beyond → the projects kanban, anything unsold (bids,
              lost) → the sales kanban. */}
          <button
            onClick={() => router.push(isSoldStage(project?.stage) ? '/projects' : '/sales/kanban')}
            className="flex items-center gap-2 text-sm text-[#6B7280] hover:text-[#111] transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            {isSoldStage(project?.stage) ? 'Back to projects' : 'Back to sales'}
          </button>
          <StagePill stage={project.stage} />
        </div>

      {/* Project header */}
      <div className="px-8 py-6 bg-white border-b border-[#E5E7EB]">
        <div className="max-w-[1240px] mx-auto grid grid-cols-1 md:grid-cols-[1fr_auto] gap-4 items-start">
          <div>
            <h1 className="text-[22px] font-semibold text-[#111] tracking-tight mb-2 flex items-center gap-2 group">
              {renaming ? (
                <>
                  <input
                    autoFocus
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') saveProjectName()
                      if (e.key === 'Escape') setRenaming(false)
                    }}
                    disabled={renameSaving}
                    className="text-[22px] font-semibold text-[#111] tracking-tight px-2 py-0.5 -ml-2 border border-[#D1D5DB] rounded-md focus:outline-none focus:border-[#1E40AF] min-w-[280px] max-w-full disabled:opacity-60"
                  />
                  <button
                    onClick={saveProjectName}
                    disabled={renameSaving}
                    title="Save name"
                    className="p-1.5 rounded-md text-[#1E40AF] hover:bg-[#EFF6FF] transition-colors disabled:opacity-50"
                  >
                    <Check className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setRenaming(false)}
                    disabled={renameSaving}
                    className="text-xs font-normal text-[#6B7280] hover:text-[#111] transition-colors disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  {project.name}
                  <button
                    onClick={startRename}
                    title="Rename project"
                    className="p-1.5 rounded-md text-[#9CA3AF] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[#111] hover:bg-[#F3F4F6] transition-all"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <ImportedBadge importedAt={project.imported_at} />
                  {practiceIds.has(project.id) && <PracticeBadge />}
                  {/* Internal due date (141) = install done. Planning target only. */}
                  <span className="ml-3">
                    <DueDatePill
                      projectId={projectId}
                      initial={(project as { due_date?: string | null }).due_date ?? null}
                      done={project.stage === 'installed' || project.stage === 'complete'}
                    />
                  </span>
                </>
              )}
            </h1>
            <div className="flex gap-2.5 flex-wrap items-center text-xs text-[#6B7280]">
              {project.client_name && (
                <span className="px-2.5 py-1 bg-[#F3F4F6] rounded-full text-[#374151]">
                  {project.client_name}
                </span>
              )}
              {project.delivery_address && (
                <span className="px-2.5 py-1 bg-[#F3F4F6] rounded-full text-[#374151]">
                  {project.delivery_address}
                </span>
              )}
              {/* Lead source (116) — editable here because most projects
                  predate the create-time picker. */}
              {org?.id && (
                <LeadSourcePill
                  projectId={projectId}
                  orgId={org.id}
                  initial={(project as { lead_source?: string | null }).lead_source ?? null}
                />
              )}
              <span className="text-[#9CA3AF]">·</span>
              <span className="text-[#9CA3AF]">
                Created{' '}
                {new Date(project.created_at).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                })}
                {' · Updated '}
                {new Date(project.updated_at).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                })}
              </span>
            </div>
          </div>
          <div className="text-right">
            <div className="text-[28px] font-semibold text-[#111] font-mono tabular-nums tracking-tight">
              {money(proj.priceTotal)}
            </div>
            <div className="text-xs font-semibold mt-1 text-[#059669] font-mono tabular-nums">
              {proj.blendedMarginPct.toFixed(0)}% margin · {money(proj.marginAmount)}
            </div>
            {/* Quick-capture pre-linked to this project, plus a count that
                opens the panel filtered to it. Renders nothing for workers. */}
            <div className="flex items-center justify-end gap-2 mt-3">
              <button
                onClick={() => setDupOpen(true)}
                title="Copy this project as another option for the customer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] text-[#374151] border border-[#E5E7EB] rounded-md hover:bg-[#F9FAFB] transition-colors"
              >
                <Copy className="w-3 h-3 text-[#9CA3AF]" /> Duplicate
              </button>
              <ProjectTaskButton projectId={projectId} />
              {/* Hidden until asked for (wave-3 item 6) — a history log is
                  something you go looking for, not something to keep on
                  screen. */}
              <TimelineDrawer
                project={{
                  id: projectId,
                  created_at: project.created_at,
                  imported_at: (project as { imported_at?: string | null }).imported_at ?? null,
                  estimate_sent_at:
                    (project as { estimate_sent_at?: string | null }).estimate_sent_at ?? null,
                  sold_at: (project as { sold_at?: string | null }).sold_at ?? null,
                }}
              />
            </div>
            {/* Stage actions — in the HEADER beside the price since the P&L
                panel took the side panel (2026-10-29); before that, the old
                bottom bar. One primary button per stage + a Pre-production
                link once sold. data-tour: the sell-it guide rings this row for
                its deposit, approvals, and start-production steps — one hook,
                since the buttons come and go with stage state (and Start
                production renders twice when ready: here and in the green
                banner). */}
              <div data-tour="stage-actions" className="mt-3 flex flex-wrap items-center justify-end gap-2">
                {stageCover === 'bidding' && (
                  <button
                    onClick={handleMarkSold}
                    disabled={cards.length === 0}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium bg-[#2563EB] text-white hover:bg-[#1D4ED8] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    <CheckCircle2 className="w-4 h-4" /> Mark as sold
                  </button>
                )}
                {stageCover === 'sold' && readyForProduction && (
                  /* data-tour: only THIS instance is tagged — the green
                     banner renders a second Start production button, and two
                     tags would break querySelector. Also the guide's
                     "finish the approvals" step advances when this appears. */
                  <button
                    onClick={handleStartProduction}
                    data-tour="start-production"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition-colors"
                  >
                    Start production
                  </button>
                )}
                {stageCover === 'sold' && !readyForProduction && user?.role === 'owner' && (
                  <button
                    onClick={handleForceStartProduction}
                    disabled={startingProduction}
                    title="Override the approval gate — for jobs already approved outside MillSuite (imported from Built OS). Deposit still required."
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] hover:bg-[#FEF3C7] disabled:opacity-50 transition-colors"
                  >
                    Force start production
                  </button>
                )}
                {stageCover === 'sold' && !depositReceived && (
                  <button
                    onClick={handleMarkDeposit}
                    data-tour="mark-deposit"
                    disabled={markingDeposit}
                    title={
                      qbMode
                        ? 'Override the deposit gate — only when the money genuinely hasn’t arrived yet. If it HAS, log it on the payments board instead and this gate opens by itself.'
                        : 'Record the deposit on the contract invoice. Creates the invoice if needed.'
                    }
                    className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium disabled:opacity-50 transition-colors ${
                      qbMode
                        ? 'text-[#92400E] bg-[#FEF3C7] border border-[#FDE68A] hover:bg-[#FDE68A]'
                        : 'text-[#15803D] bg-[#DCFCE7] border border-[#BBF7D0] hover:bg-[#BBF7D0]'
                    }`}
                  >
                    <CheckCircle2 className="w-4 h-4" />{' '}
                    {markingDeposit
                      ? 'Working…'
                      : qbMode
                        ? 'Override: deposit forthcoming'
                        : 'Mark deposit received'}
                  </button>
                )}
                {/* ⛔ THE OVERRIDE IS THE FAILSAFE, NOT THE HAPPY PATH.
                    Logging the real payment opens this gate by itself now
                    (isDepositReceived reads the ledger), so the action that
                    records what actually happened has to be at least as easy
                    to find as the one that skips the check. Before the ledger,
                    a QB org had no way to satisfy the gate at all and override
                    was the ONLY route — which is why it reads as the default. */}
                {stageCover === 'sold' && !depositReceived && (
                  <Link
                    href="/payments"
                    title="Record the deposit that actually arrived. That opens this gate on its own — no override needed."
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium text-[#15803D] bg-[#DCFCE7] border border-[#BBF7D0] hover:bg-[#BBF7D0] transition-colors"
                  >
                    <CheckCircle2 className="w-4 h-4" /> Log the deposit
                  </Link>
                )}
                {stageCover === 'production' && (
                  <button
                    onClick={async () => {
                      await updateProjectStage(projectId, 'installed')
                      setProject((p) => (p ? { ...p, stage: 'installed' } : p))
                      showToast('Marked installed.')
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition-colors"
                  >
                    Mark installed
                  </button>
                )}
                {stageCover === 'installed' && (
                  <button
                    onClick={async () => {
                      await updateProjectStage(projectId, 'complete')
                      setProject((p) => (p ? { ...p, stage: 'complete' } : p))
                      showToast('Marked complete.')
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition-colors"
                  >
                    Mark complete
                  </button>
                )}
                {stageCover === 'complete' && (
                  <span className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium bg-[#DCFCE7] text-[#15803D]">
                    <CheckCircle2 className="w-4 h-4" /> Complete
                  </span>
                )}
                {(stageCover === 'sold' ||
                  stageCover === 'production' ||
                  stageCover === 'installed' ||
                  stageCover === 'complete') && (
                  <Link
                    href={`/projects/${projectId}/pre-production`}
                    data-tour="pre-production-link"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium text-[#6B7280] hover:text-[#111] hover:bg-[#F3F4F6] border border-[#E5E7EB] transition-colors"
                  >
                    <CheckCircle2 className="w-4 h-4" /> Pre-production
                  </Link>
                )}
              </div>
          </div>
        </div>
      </div>

      {/* Stage-aware layer: 5-node stage strip + attention strip */}
      <StageStrip
        stage={project.stage}
        soldGateMet={readyForProduction}
        // ⛔ projectActualMinutes, NOT proj.actualMinutes. The latter is the
        // sum over subprojects and silently excludes any hour clocked without
        // a subproject — which is allowed, so the bar read 0% on a job with
        // real time against it.
        production={{
          actualMinutes: projectActualMinutes,
          estimatedHours: proj.totalHours,
        }}
      />
      <AttentionStrip
        projectId={projectId}
        stage={project.stage}
        cards={cards}
        milestones={milestones}
        subStatusMap={subStatusMap}
        readyForProduction={readyForProduction}
        onStartProduction={handleStartProduction}
        starting={startingProduction}
      />

      {!isPresold(project.stage) && <SoldLockBanner projectId={projectId} />}
      {org && org.shop_rate == null && <ShopRateNotConfiguredBanner />}
      {/* The shop-rate gateway (118): an open bid prices at its own pinned
          rate; a new org rate is OFFERED here, never applied by itself. */}
      {org && (
        <ShopRateBanner
          project={project as unknown as Parameters<typeof ShopRateBanner>[0]['project']}
          orgShopRate={orgShopRate}
          currentTotal={proj.priceTotal}
          onChanged={reload}
        />
      )}
      {org && (
        <MarginBanner
          project={project as unknown as Parameters<typeof MarginBanner>[0]['project']}
          org={org}
          currentTotal={proj.priceTotal}
          onChanged={reload}
        />
      )}
      {(() => {
        const openCos = changeOrders.filter(
          (c) => c.state === 'draft' || c.state === 'sent_to_client',
        )
        if (openCos.length === 0) return null
        // A CO on an in-production job is a big deal → loud red.
        const inProduction = project.stage === 'production' || project.stage === 'installed'
        const n = openCos.length
        return (
          <div className="px-8 pt-4">
            <div
              className={`max-w-[1240px] mx-auto px-4 py-3 rounded-xl border ${
                inProduction
                  ? 'bg-[#FEF2F2] border-[#FCA5A5]'
                  : 'bg-[#FFFBEB] border-[#FDE68A]'
              }`}
            >
              <div className={`text-[13px] font-semibold ${inProduction ? 'text-[#B91C1C]' : 'text-[#92400E]'}`}>
                {inProduction ? '⚠ ' : ''}
                {n} open change order{n === 1 ? '' : 's'}
                {inProduction ? ' on an in-production job' : ''}
              </div>
              <div className={`text-[12px] mt-0.5 ${inProduction ? 'text-[#991B1B]' : 'text-[#78350F]'}`}>
                {inProduction
                  ? 'Review before it affects work already underway — send + get client sign-off, then Accept below.'
                  : 'Send them to the client and Accept once approved (in the Change orders section below).'}
              </div>
            </div>
          </div>
        )
      })()}

      {/* Main grid */}
      <div className="px-8 py-6">
        <div className="max-w-[1240px] mx-auto grid grid-cols-1 lg:grid-cols-[1fr_380px] gap-6">
          {/* LEFT — subproject cards */}
          <div>
            <div className="text-[11px] font-semibold text-[#9CA3AF] uppercase tracking-wider mb-3">
              Subprojects · click any to {isPresold(project.stage) ? 'edit' : 'view'}
            </div>
            {/* data-tour: the first-job guide's "Here it is, your first
                project" step points at the subproject list. */}
            <div data-tour="project-subprojects" className="space-y-2.5">
              {cards.length === 0 && (
                <div className="p-6 bg-white border border-[#E5E7EB] rounded-xl text-center text-sm text-[#9CA3AF]">
                  No subprojects yet.
                </div>
              )}
              {cards.map(({ sub, rollup, lineCount, finishSpecCount, installPrefillCost, installPrefillHours }, index) => {
                const install = isInstallSub(sub)
                // Card hours = lines + this sub's install prefill, so an
                // Installation sub (0 lines) doesn't read "0.0h est".
                const cardHours = subCardHours(rollup, installPrefillHours)
                const canReorder = isPresold(project.stage) && cards.length > 1
                // COST — still shown, as the quiet second figure, because a
                // shop reads these cards to sanity-check what a box costs to
                // build. The headline is now the PRICE.
                const subTotalWithInstall = rollup.total + installPrefillCost
                // PRICE — allocated so the cards sum to the project total.
                // Falls back to cost only before the memo has an entry (a sub
                // added mid-render), never silently to a marked-up guess.
                const subPrice = subPriceById[sub.id] ?? subTotalWithInstall
                // With no margin (an imported job, or a shop running at cost)
                // the two are the same number and printing both is noise.
                const priceDiffersFromCost = Math.abs(subPrice - subTotalWithInstall) >= 1
                // Item 3 of post-sale-2: badge depends on stage + live
                // approval-status readiness, not the legacy
                // subprojects.ready_for_production column.
                //   pre-sold      → "DRAFT"
                //   post-sold     → "X / Y approved" (or "READY" when both
                //                   slots and drawings are 100%)
                const status = subStatusMap[sub.id]
                const presold = isPresold(project.stage)
                const slotsApproved = status?.slots_approved ?? 0
                const slotsTotal = status?.slots_total ?? 0
                const allReady = !!status?.ready_for_scheduling
                // Phase 8 actuals for this sub (may be undefined briefly on first paint).
                const actual = subActuals[sub.id]
                const actualHrs = (actual?.totalMinutes || 0) / 60
                const hasActuals = actualHrs > 0
                const actualPctOfEst =
                  cardHours.est > 0 ? (actualHrs / cardHours.est) * 100 : 0
                return (
                  <div
                    key={sub.id}
                    onDragOver={canReorder ? (e) => e.preventDefault() : undefined}
                    onDrop={
                      canReorder
                        ? () => {
                            if (dragIndex !== null) reorderSubprojects(dragIndex, index)
                            setDragIndex(null)
                          }
                        : undefined
                    }
                    className={`flex items-stretch gap-1.5 ${dragIndex === index ? 'opacity-50' : ''}`}
                  >
                    {canReorder && (
                      <div
                        draggable
                        onDragStart={(e) => {
                          setDragIndex(index)
                          e.dataTransfer.effectAllowed = 'move'
                          // Firefox won't start a drag without data set.
                          e.dataTransfer.setData('text/plain', String(index))
                        }}
                        onDragEnd={() => setDragIndex(null)}
                        title="Drag to reorder"
                        className="flex-shrink-0 flex items-center px-0.5 text-[#D1D5DB] hover:text-[#6B7280] cursor-grab active:cursor-grabbing"
                      >
                        <GripVertical className="w-4 h-4" />
                      </div>
                    )}
                    <Link
                      href={`/projects/${projectId}/subprojects/${sub.id}`}
                      className={`flex-1 min-w-0 block border rounded-xl px-5 py-4 transition-all hover:shadow-sm ${
                        // ⛔ THE DRAFT STATES, ON THE REAL CARD. A sub the open
                        // change order touches is flagged where the operator is
                        // already looking — not only inside the CO panel — so
                        // "this goes away if the client signs" reads straight
                        // off the scope list.
                        coTouch.get(sub.id) === 'remove_sub'
                          ? 'bg-[#FEF2F2] border-2 border-dashed border-[#FCA5A5] hover:border-[#EF4444]'
                          : coTouch.has(sub.id)
                            ? 'bg-[#FFFBEB] border-2 border-dashed border-[#FCD34D] hover:border-[#F59E0B]'
                            : install
                              ? 'bg-white border-dashed border-[#D1D5DB] hover:border-[#2563EB]'
                              : 'bg-white border-[#E5E7EB] hover:border-[#2563EB]'
                      }`}
                    >
                    <div className="grid grid-cols-[1fr_auto] gap-5 items-center">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5 mb-1">
                          <div className="text-[15px] font-semibold text-[#111] truncate">
                            {sub.name}
                          </div>
                          {install && (
                            <span className="text-[9.5px] px-1.5 py-0.5 rounded font-bold uppercase tracking-wider bg-[#EDE9FE] text-[#6D28D9]">
                              install
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#6B7280] mb-2">
                          {[
                            sub.activity_type,
                            sub.material_finish,
                            sub.linear_feet ? `${sub.linear_feet} LF` : null,
                            sub.dimensions,
                          ]
                            .filter(Boolean)
                            .join(' · ') ||
                          /* Item 2 of post-sale-2: only show the empty-state
                              prompt when the sub genuinely has nothing — if
                              there's at least one line, the scope row
                              suppresses entirely so the dept-hour strip and
                              line count carry the message. */
                          lineCount > 0 ? null : (
                            <span className="italic text-[#9CA3AF]">
                              No scope yet — click to add lines
                            </span>
                          )}
                        </div>
                        <div className="flex gap-4 text-xs text-[#6B7280]">
                          <span>
                            <span className="font-mono text-[#111] mr-1">
                              {lineCount}
                            </span>
                            lines
                          </span>
                          <span
                            title={
                              hasActuals
                                ? `${fmtActualHours(actual!.totalMinutes)} clocked against ${hoursFmt(cardHours.est)} estimated (${actualPctOfEst.toFixed(0)}% of estimate)`
                                : 'No time clocked yet'
                            }
                          >
                            <span className="font-mono text-[#111] mr-1">
                              {hoursFmt(cardHours.est)}
                            </span>
                            est
                            {hasActuals && (
                              <>
                                <span className="mx-1 text-[#D1D5DB]">·</span>
                                <span
                                  className={`font-mono mr-1 ${
                                    actualPctOfEst > 100
                                      ? 'text-[#DC2626]'
                                      : 'text-[#059669]'
                                  }`}
                                >
                                  {fmtActualHours(actual!.totalMinutes)}
                                </span>
                                actual
                              </>
                            )}
                          </span>
                          <span>
                            <span className="font-mono text-[#111] mr-1">
                              {finishSpecCount}
                            </span>
                            finish{finishSpecCount === 1 ? ' spec' : ' specs'}
                          </span>
                        </div>
                        {/* dept-hour mini-strip: small bars per dept so the
                            user can eyeball the labor mix without opening
                            the sub */}
                        <div className="mt-2 flex gap-1 text-[10px] font-mono tabular-nums text-[#6B7280]">
                          {(
                            [
                              ['Eng', 'eng'],
                              ['CNC', 'cnc'],
                              ['Asm', 'assembly'],
                              ['Fin', 'finish'],
                              ['Ins', 'install'],
                            ] as const
                          ).map(([label, key]) => {
                            const h = cardHours.byDept[key]
                            if (h <= 0) return null
                            return (
                              <span
                                key={key}
                                className="px-1.5 py-0.5 bg-[#F3F4F6] rounded"
                              >
                                {label}{' '}
                                <span className="text-[#111]">{hoursFmt(h)}</span>
                              </span>
                            )
                          })}
                        </div>
                      </div>
                      <div className="text-right">
                        <div
                          className="text-[18px] font-semibold text-[#111] font-mono tabular-nums"
                          title={
                            priceDiffersFromCost
                              ? `Price ${money(subPrice)} · cost ${money(subTotalWithInstall)}`
                              : undefined
                          }
                        >
                          {money(subPrice)}
                        </div>
                        {priceDiffersFromCost && (
                          <div className="text-[10px] text-[#9CA3AF] font-mono tabular-nums mt-0.5">
                            cost {money(subTotalWithInstall)}
                          </div>
                        )}
                        {installPrefillCost > 0 && (
                          <div className="text-[10px] text-[#9CA3AF] font-mono tabular-nums mt-0.5">
                            + {money(installPrefillCost)} install
                          </div>
                        )}
                        <div
                          className={`text-[10px] mt-1.5 uppercase tracking-wider font-medium flex items-center gap-1 justify-end ${
                            presold
                              ? 'text-[#9CA3AF]'
                              : allReady
                              ? 'text-[#059669]'
                              : 'text-[#D97706]'
                          }`}
                        >
                          {presold ? (
                            <>
                              <Circle className="w-2.5 h-2.5" /> Draft
                            </>
                          ) : allReady ? (
                            <>
                              <CheckCircle2 className="w-2.5 h-2.5" /> Ready
                            </>
                          ) : (
                            <span className="font-mono tabular-nums">
                              {slotsApproved} / {slotsTotal} approved
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    </Link>
                    {/* ⛔ REMOVING SCOPE IS A CHANGE ORDER, NOT A DELETE. The
                        sub keeps existing — it may hold tracked hours — and is
                        only flagged; acceptance is what applies it. Outside the
                        Link so clicking it doesn't navigate. */}
                    {/* ⛔ ONE CHIP PER ROW, NAMED AFTER THE CHANGE ORDER.
                        This was two bordered buttons — "Remove in CO" and
                        "Revise in CO" — sitting as siblings of the card in an
                        `items-stretch` row, so they inherited its full height
                        and read as two more cards. Andrew, looking at the live
                        page: "what do these buttons do".
                        ⚠️ `self-center` is load-bearing: without it flexbox
                        stretches this to the card's height again.
                        Removal moved INSIDE the revise modal — it's the
                        destructive option and doesn't belong one stray click
                        away from a price. */}
                    {coDoc && !install && (
                      <button
                        onClick={() => void openRevise(sub)}
                        disabled={coV2Busy}
                        title={`Change this scope in ${coLabel(coDoc)}`}
                        className={`flex-shrink-0 self-center px-2 py-1 rounded-md text-[10px] font-semibold transition-colors disabled:opacity-40 ${
                          coTouch.get(sub.id) === 'remove_sub'
                            ? 'bg-[#FEE2E2] text-[#991B1B]'
                            : coTouch.get(sub.id) === 'edit_sub'
                              ? 'bg-[#FEF3C7] text-[#92400E]'
                              : 'text-[#C4B5FD] hover:bg-[#F5F3FF] hover:text-[#7C3AED]'
                        }`}
                      >
                        {coTouch.get(sub.id) === 'remove_sub'
                          ? 'REMOVING'
                          : coTouch.get(sub.id) === 'edit_sub'
                            ? 'CHANGED'
                            : coLabel(coDoc)}
                      </button>
                    )}
                  </div>
                )
              })}
              {/* Add subproject — jumps into the new-subproject form, which
                  persists and routes to the editor on save. Hidden post-sold
                  (stage strip locks the estimate; CO is the only edit path). */}
              {isPresold(project.stage) && (
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    onClick={() => setNewSubOpen(true)}
                    data-tour="add-subproject"
                    className="block w-full border border-dashed border-[#D1D5DB] rounded-xl px-4 py-3.5 text-center text-sm text-[#6B7280] hover:text-[#2563EB] hover:border-[#2563EB] hover:bg-[#EFF6FF] transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5 inline mr-1" />
                    Add subproject
                  </button>
                  <button
                    onClick={addInstallBlock}
                    disabled={addingInstall}
                    className="block w-full border border-dashed border-[#D1D5DB] rounded-xl px-4 py-3.5 text-center text-sm text-[#6B7280] hover:text-[#7C3AED] hover:border-[#7C3AED] hover:bg-[#F5F3FF] transition-colors disabled:opacity-50"
                  >
                    <Wrench className="w-3.5 h-3.5 inline mr-1" />
                    {addingInstall
                      ? 'Adding…'
                      : cards.some((c) => isInstallSub(c.sub))
                        ? 'Go to install'
                        : 'Add install'}
                  </button>
                </div>
              )}
            </div>

            {/* ⛔ THE OPEN CHANGE ORDER AND ITS DRAFTS, ON THE PROJECT PAGE.
                Andrew's condition for storing drafts as payloads rather than
                flagged subprojects: they must still READ as highlighted subs
                here while staying inert everywhere else. This panel is the one
                deliberate opt-in that makes them visible; nothing else on this
                page — or in the other 60 `from('subprojects')` call sites —
                can see them at all. */}
            {coError && (
              <div className="mt-4 px-3 py-2 bg-[#FEF2F2] border border-[#FECACA] rounded-lg text-xs text-[#B91C1C]">
                {coError}
              </div>
            )}
            {!isPresold(project.stage) && (
              <>
                {coDoc ? (
                  <CoDraftPanel
                    doc={coDoc}
                    items={coItems}
                    subNameById={subNameById}
                    busy={coV2Busy}
                    onAddScope={() => setScopeDraftFor({ item: null })}
                    onAddAdjustment={(amount, description) =>
                      void runCo(async () =>
                        (await addAdjustment({
                          orgId: org!.id,
                          doc: coDoc,
                          amount,
                          description,
                        }))
                          ? null
                          : 'Could not add that amount — has migration 111 run?',
                      )
                    }
                    onEditDraft={(item) => setScopeDraftFor({ item })}
                    onSaveDescription={(item, text) =>
                      void runCo(async () =>
                        (await setCoDocItemDescription(item.id, text))
                          ? null
                          : 'Could not save that description.',
                      )
                    }
                    showLineDetail={!!coDoc.show_line_detail}
                    onToggleLineDetail={(next) =>
                      void runCo(async () =>
                        (await setCoDocShowLineDetail(coDoc.id, next))
                          ? null
                          : 'Could not change the PDF setting — has migration 113 run?',
                      )
                    }
                    onRemoveItem={(item) =>
                      void runCo(async () =>
                        (await deleteCoDocItem(item.id))
                          ? null
                          : 'Could not take that off the change order.',
                      )
                    }
                    onVoid={() =>
                      void runCo(async () =>
                        (await voidCoDoc(coDoc.id)) ? null : 'Could not void this change order.',
                      )
                    }
                    onSend={() =>
                      void runCo(async () =>
                        (await sendCoDocToClient(coDoc.id))
                          ? null
                          : 'Could not send this to the client — has migration 110 run?',
                      )
                    }
                    onPdf={() => {
                      // ⚠️ NOT through `runCo` — that reloads the whole project
                      // afterwards, and opening a PDF changes nothing. It also
                      // sets the busy flag, which would disable the panel while
                      // a new tab is opening.
                      setCoError(null)
                      void downloadCoDocPdf(coDoc.id).catch((e) =>
                        setCoError(
                          e instanceof Error ? e.message : 'Could not open the change order PDF.',
                        ),
                      )
                    }}
                    onAccept={({ billToInvoice }) =>
                      void runCo(async () => {
                        const res = await acceptDoc({
                          doc: coDoc,
                          items: coItems,
                          acceptedBy: user?.id ?? null,
                          billToInvoice,
                        })
                        if (!res.ok) return res.reason
                        // ⛔ TAKE THE SNAPSHOT NOW. 107 calls `pdf_url` "an
                        // immutable snapshot taken at acceptance", and the
                        // route only stamps it when asked — so if nobody opens
                        // the PDF, an accepted doc never gets one. Best-effort:
                        // the scope is already applied and a failed render must
                        // not read as a failed acceptance.
                        try {
                          await generateCoDocPdf(coDoc.id)
                        } catch (e) {
                          console.error('acceptDoc: PDF snapshot failed', e)
                        }
                        // ⛔ DRIFT IS REPORTED, NEVER SWALLOWED. If the contract
                        // moved by something other than what the client agreed
                        // to, say so — the usual cause is an imported job whose
                        // pricing rule differs from the quote's.
                        if (Math.abs(res.drift) >= 1) {
                          return `Accepted, but the contract moved by ${money(
                            res.moved,
                          )} while the change order was priced at ${money(
                            res.agreed,
                          )} — a ${money(Math.abs(res.drift))} difference worth checking.`
                        }
                        // Billing is REPORTED, never silent (2026-10-26): the CO
                        // lands on the primary invoice — or says why it didn't.
                        const b = res.billing
                        if (b && !b.ok) {
                          return `Accepted, and the draws were updated — but the invoice wasn't: ${b.error}. Add the line to the invoice by hand (in QuickBooks if it's linked).`
                        }
                        if (b?.skipped === 'no_primary_invoice') {
                          return `Accepted. There's no contract invoice yet, so nothing was appended — when it's raised it will include this change (${money(res.agreed)}).`
                        }
                        return null
                      })
                    }
                  />
                ) : (
                  <button
                    onClick={() =>
                      void runCo(async () => {
                        if (!org?.id) return 'No organisation.'
                        const doc = await ensureOpenDoc(org.id, projectId)
                        if (!doc) return 'Could not start a change order.'
                        return null
                      })
                    }
                    disabled={coV2Busy}
                    className="mt-6 w-full border border-dashed border-[#DDD6FE] rounded-xl px-4 py-3 text-center text-[12.5px] text-[#7C3AED] hover:bg-[#FAF5FF] transition-colors disabled:opacity-50"
                  >
                    <FilePlus2 className="w-3.5 h-3.5 inline mr-1" />
                    Start a change order
                  </button>
                )}
              </>
            )}

            {/* ⛔ THE SIGNED RECORD. An accepted doc leaves the panel above, so
                without this its PDF and the list of what was agreed would be
                unreachable the moment they start to matter. */}
            {coHistory.length > 0 && (
              <div className="mt-4 rounded-xl border border-[#E5E7EB] bg-white overflow-hidden">
                <div className="px-4 py-2 border-b border-[#F3F4F6] text-[10px] font-semibold text-[#9CA3AF] uppercase tracking-wider">
                  Change order history
                </div>
                <div className="divide-y divide-[#F3F4F6]">
                  {coHistory.map(({ doc, items }) => {
                    const delta = items.reduce((s, i) => s + (Number(i.delta_amount) || 0), 0)
                    const voided = doc.status === 'void'
                    return (
                      <div key={doc.id} className="px-4 py-2.5 flex items-center gap-3">
                        <span
                          className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded flex-shrink-0 ${
                            voided
                              ? 'bg-[#F3F4F6] text-[#9CA3AF]'
                              : 'bg-[#ECFDF5] text-[#047857]'
                          }`}
                        >
                          {coLabel(doc)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[12.5px] text-[#111] truncate">
                            {doc.title || `${items.length} change${items.length === 1 ? '' : 's'}`}
                          </div>
                          <div className="text-[10.5px] text-[#9CA3AF]">
                            {voided
                              ? 'Voided'
                              : `Accepted${
                                  doc.accepted_at
                                    ? ` ${new Date(doc.accepted_at).toLocaleDateString()}`
                                    : ''
                                }${doc.signed_name ? ` · signed by ${doc.signed_name}` : ''}`}
                          </div>
                        </div>
                        {!voided && (
                          <span
                            className={`text-[12.5px] font-mono tabular-nums flex-shrink-0 ${
                              delta < 0 ? 'text-[#B91C1C]' : 'text-[#111]'
                            }`}
                          >
                            {delta >= 0 ? '+' : ''}
                            {money(delta)}
                          </span>
                        )}
                        {!voided && (
                          <button
                            onClick={() => {
                              setCoError(null)
                              void downloadCoDocPdf(doc.id).catch((e) =>
                                setCoError(
                                  e instanceof Error ? e.message : 'Could not open that PDF.',
                                ),
                              )
                            }}
                            title="Open the signed change order"
                            className="flex-shrink-0 text-[11px] text-[#2563EB] hover:underline"
                          >
                            PDF
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* Change orders (v1). Created from a subproject header; listed here
                so the project view shows scope changes + the additive total. */}
            {changeOrders.length > 0 && (
              <div className="mt-6 bg-white border border-[#E5E7EB] rounded-xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setCoListOpen((v) => !v)}
                  className="w-full flex items-center gap-2 px-4 py-3 hover:bg-[#F9FAFB] focus:outline-none group"
                >
                  {coListOpen ? (
                    <ChevronUp className="w-3.5 h-3.5 text-[#9CA3AF]" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-[#9CA3AF]" />
                  )}
                  <span className="text-[11px] font-semibold text-[#9CA3AF] uppercase tracking-wider group-hover:text-[#6B7280]">
                    Change orders
                  </span>
                  <span className="text-[11px] text-[#9CA3AF]">
                    {changeOrders.length} total
                    {openCoCount(changeOrders) > 0 ? ` · ${openCoCount(changeOrders)} open` : ''}
                  </span>
                  {sumApprovedNetChange(changeOrders) !== 0 && (
                    <span className="ml-auto text-[12px] font-mono tabular-nums font-semibold text-[#15803D]">
                      {sumApprovedNetChange(changeOrders) < 0 ? '−' : '+'}
                      {money(Math.abs(sumApprovedNetChange(changeOrders)))} approved
                    </span>
                  )}
                </button>
                {coListOpen && (
                <div className="border-t border-[#E5E7EB]">
                  {changeOrders.map((co) => {
                    const price = Number(co.client_price) || 0
                    // A free ($0) CO applies on creation but the physical
                    // sample still needs sign-off — so it reads "Approval
                    // pending", not "Accepted" (which implies it's all done).
                    const isFreeApplied = co.state === 'approved' && price === 0
                    const stateLabel =
                      co.state === 'approved'
                        ? isFreeApplied
                          ? 'Approval pending'
                          : 'Accepted'
                        : co.state === 'rejected'
                          ? 'Declined'
                          : co.state === 'sent_to_client'
                            ? 'Sent'
                            : co.state === 'void'
                              ? 'Void'
                              : 'Draft'
                    const busy = coBusy === co.id
                    const dim = co.state === 'rejected' || co.state === 'void'
                    const actBtn =
                      'text-[11px] px-2 py-1 rounded-md border transition-colors disabled:opacity-50'
                    return (
                      <div
                        key={co.id}
                        className={`px-4 py-2.5 border-b border-[#F3F4F6] last:border-b-0 ${dim ? 'opacity-60' : ''}`}
                      >
                        <div className="flex items-center gap-3">
                          <div className="text-[11px] font-mono font-semibold text-[#6B7280] w-12 flex-shrink-0">
                            CO-{String(co.co_number ?? 0).padStart(2, '0')}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-[13px] text-[#111] truncate">{co.title}</div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[11px] text-[#9CA3AF]">{stateLabel}</span>
                              {co.drawing_revision_required && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A]">
                                  Drawing revision required
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="text-[13px] font-mono tabular-nums font-semibold flex-shrink-0">
                            {price === 0 ? (
                              <span className="text-[#6B7280]">No charge</span>
                            ) : (
                              <span className="text-[#111]">+${price.toLocaleString()}</span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 mt-2 pl-[60px]">
                          <button
                            onClick={() => handleCoAction(co, 'pdf')}
                            disabled={busy}
                            className={`${actBtn} border-[#E5E7EB] text-[#6B7280] hover:bg-[#F9FAFB]`}
                          >
                            PDF
                          </button>
                          {co.state === 'draft' && (
                            <>
                              <button
                                onClick={() => handleCoAction(co, 'send')}
                                disabled={busy}
                                className={`${actBtn} border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8]`}
                              >
                                Send
                              </button>
                              <button
                                onClick={() => handleCoAction(co, 'delete')}
                                disabled={busy}
                                className={`${actBtn} border-[#FECACA] text-[#B91C1C] hover:bg-[#FEF2F2]`}
                              >
                                Delete
                              </button>
                            </>
                          )}
                          {co.state === 'sent_to_client' && (
                            <>
                              <button
                                onClick={() => handleCoAction(co, 'accept')}
                                disabled={busy}
                                className={`${actBtn} border-[#BBF7D0] bg-[#DCFCE7] text-[#15803D]`}
                              >
                                Accept
                              </button>
                              <button
                                onClick={() => handleCoAction(co, 'decline')}
                                disabled={busy}
                                className={`${actBtn} border-[#FECACA] text-[#B91C1C] hover:bg-[#FEF2F2]`}
                              >
                                Decline
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })}
                  {/* Additive contract total (Option A: bid_total frozen). */}
                  {sumApprovedNetChange(changeOrders) > 0 && (
                    <div className="flex items-center justify-between px-4 py-2.5 bg-[#F9FAFB] border-t border-[#E5E7EB]">
                      <span className="text-[11px] font-semibold text-[#6B7280] uppercase tracking-wider">
                        + Approved change orders
                      </span>
                      <span className="text-[13px] font-mono tabular-nums font-semibold text-[#15803D]">
                        +${sumApprovedNetChange(changeOrders).toLocaleString()}
                      </span>
                    </div>
                  )}
                  {/* CO invoices — the receivables for approved priced COs.
                      Batch-and-lock: a pushed invoice locks; later COs open a
                      new one. Each shows outstanding + its QB status. A net-
                      credit batch flags a QB credit memo instead of a push. */}
                  {coInvoices.map((inv) => {
                    const isCredit = inv.total < 0
                    return (
                      <div key={inv.id} className="px-4 py-2.5 bg-white border-t border-[#E5E7EB]">
                        <div className="flex items-center justify-between">
                          <a href={`/invoices/${inv.id}`} className="min-w-0 hover:underline">
                            <div className="text-[12px] font-medium text-[#111]">
                              Change order invoice · {inv.invoice_number}
                            </div>
                            <div className="text-[11px] text-[#9CA3AF]">
                              {money(inv.total)} billed
                              {inv.amount_received > 0
                                ? ` · ${money(inv.amount_received)} received`
                                : ''}
                            </div>
                          </a>
                          <div className="text-right flex-shrink-0">
                            <div className="text-[13px] font-mono tabular-nums font-semibold text-[#B45309]">
                              {money(inv.total - inv.amount_received)}
                            </div>
                            <div className="text-[10px] text-[#9CA3AF] uppercase tracking-wider">
                              {isCredit ? 'credit' : 'outstanding'}
                            </div>
                          </div>
                        </div>
                        {qbMode && (
                          <div className="flex items-center justify-end gap-2 mt-2">
                            {inv.qbo_invoice_id ? (
                              <a
                                href={qbInvoiceUrl(inv.qbo_invoice_id)}
                                target="_blank"
                                rel="noreferrer"
                                className="text-[11px] text-[#15803D] hover:underline"
                              >
                                ✓ View in QuickBooks ↗
                              </a>
                            ) : isCredit ? (
                              <span className="text-[11px] text-[#B45309]">
                                Credit — issue a credit memo in QuickBooks for{' '}
                                {money(Math.abs(inv.total))}
                              </span>
                            ) : (
                              <>
                                <span className="text-[11px] text-[#B45309] mr-auto">
                                  Not in QuickBooks yet
                                </span>
                                <button
                                  onClick={() => openCoPush(inv)}
                                  className="text-[11px] px-2 py-1 rounded-md border border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8] hover:bg-[#DBEAFE]"
                                >
                                  Push to QuickBooks
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
                )}
              </div>
            )}

            {/* Notes (125) — timestamped, with @mentions; the same pane as the
                pre-production page. Never shown on the client portal. */}
            <ProjectNotes projectId={projectId} className="mt-6" />

            {/* Documents (CO step 7) — every doc tied to the project in one
                place: estimate, contract + CO invoices, and manual links. */}
            <ProjectDocuments
              projectId={projectId}
              contractInvoices={contractInvoices}
              coInvoices={coInvoices}
              onDownloadEstimate={async () => {
                await downloadEstimatePdf(projectId, buildEstimatePayload())
              }}
              onEmailEstimate={() => setSendEstimateOpen(true)}
              onMarkEstimateSent={handleMarkEstimateSent}
              estimateSentAt={(project as { estimate_sent_at?: string | null }).estimate_sent_at ?? null}
              onCreateContractInvoice={() =>
                qbMode ? setProjectInvoiceOpen(true) : setAdHocInvoiceOpen(true)
              }
              onCreateAdHocInvoice={() => setAdHocInvoiceOpen(true)}
              qbMode={qbMode}
            />

            {/* Client portal — the shop's side of it: the client's link, the
                shop-photo feed, and the Finishing toggle (which exists only
                because there's no 'finishing' stage to derive it from). */}
            <ClientPortalPanel
              projectId={projectId}
              orgId={org?.id ?? null}
              clientId={project.client_id}
              finishingAt={(project as { finishing_at?: string | null }).finishing_at ?? null}
              stage={project.stage}
              onToast={showToast}
            />
          </div>

          {/* RIGHT — financial panel */}
          {/* Pricing-architecture cleanup: contractor-style cost-plus quote.
              Header shows final PRICE + margin amount. Breakdown rows show
              COST (not marked up) so they reconcile with subproject cards.
              Margin is applied exactly ONCE at the end — explicit row,
              then PROJECT PRICE. */}
          <div>
            <div className="sticky top-[72px] bg-white border border-[#E5E7EB] rounded-xl p-5 shadow-sm">
              {/* ⛔ BIDS keep the estimating panel (Project total, the margin
                  editor, the cost build-up) — it's the pricing tool. A SOLD job
                  gets the P&L instead: contract, labor + material budget vs
                  actual, margin to date (Andrew 2026-10-29). Payments below. */}
              {!isPresold(project.stage) ? (
                <ProjectPnlPanel
                  pnl={pnl}
                  spendCount={expenses.length}
                  onOpenTime={() => setTimeOpen(true)}
                  onOpenMaterial={() => setMaterialOpen(true)}
                />
              ) : (
              <>
              <div className="pb-4 border-b border-[#F3F4F6]">
                <div className="text-[11px] font-semibold text-[#9CA3AF] uppercase tracking-wider mb-1.5">
                  Project total
                </div>
                <div className="text-[32px] font-semibold text-[#111] font-mono tabular-nums tracking-tight leading-none">
                  {money(proj.priceTotal)}
                </div>
                {isImported ? (
                  <div className="text-[11.5px] text-[#6B7280] mt-1.5 leading-snug">
                    Quoted in Built OS — price is fixed. Margin is measured at the
                    end from actuals.
                  </div>
                ) : (
                  <div className="text-xs text-[#6B7280] mt-1.5 font-mono tabular-nums">
                    {proj.blendedMarginPct.toFixed(0)}% blended margin ·{' '}
                    <span className="text-[#059669]">
                      {money(proj.marginAmount)}
                    </span>
                  </div>
                )}
                {!isImported && (
                <BucketMarginEditor
                  projectId={projectId}
                  pins={{
                    labor: project.labor_margin_pct,
                    install: project.install_margin_pct ?? null,
                    material: project.material_margin_pct,
                    consumable: project.consumable_margin_pct,
                  }}
                  // What an unpinned bucket INHERITS: the project's lock (121),
                  // not today's org default — that's what it actually prices at.
                  orgDefaults={{
                    labor: lockedOf(project)?.labor ?? org?.labor_margin_pct ?? null,
                    // What install inherits = the full chain with its own pin
                    // removed (a pre-125 lock follows the labor number).
                    install: resolveBucketMargins(
                      { ...project, install_margin_pct: null, locked_margins: lockedOf(project) },
                      org,
                    ).installMarginPct,
                    material: lockedOf(project)?.material ?? org?.material_margin_pct ?? null,
                    consumable: lockedOf(project)?.consumable ?? org?.consumable_margin_pct ?? null,
                  }}
                  locked={!isPresold(project.stage)}
                  onChange={(field, next) =>
                    setProject((prev) =>
                      prev ? { ...prev, [field]: next } : prev,
                    )
                  }
                />
                )}
              </div>

              {/* Imported (6c-2): the price is Built's quote, so there is no
                  cost build-up or margin to show. Surface what IS meaningful —
                  the estimated hours that drive scheduling + est-vs-actual, and
                  the material budget to buy against. */}
              {isImported ? (
                <div className="pt-4">
                  <div className="text-[11px] font-semibold text-[#9CA3AF] uppercase tracking-wider mb-2">
                    Estimated hours
                  </div>
                  <FinRow label="Engineering" value={`${proj.hoursByDept.eng.toFixed(1)} h`} />
                  <FinRow label="CNC" value={`${proj.hoursByDept.cnc.toFixed(1)} h`} />
                  <FinRow label="Assembly" value={`${proj.hoursByDept.assembly.toFixed(1)} h`} />
                  <FinRow label="Finish" value={`${proj.hoursByDept.finish.toFixed(1)} h`} />
                  <FinRow label="Install" value={`${proj.hoursByDept.install.toFixed(1)} h`} />
                  <div className="flex items-center justify-between text-sm pt-2 mt-2 border-t border-[#F3F4F6]">
                    <span className="text-[#374151]">Total hours</span>
                    <span className="font-mono text-[#111] tabular-nums">
                      {proj.totalHours.toFixed(1)} h
                    </span>
                  </div>

                  <div className="text-[11px] font-semibold text-[#9CA3AF] uppercase tracking-wider mt-4 mb-2">
                    Material budget
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-[#374151]">Budgeted material</span>
                    <span className="font-mono text-[#111] tabular-nums">
                      {money(importedMaterialBudget)}
                    </span>
                  </div>
                  <div className="text-[10.5px] text-[#9CA3AF] mt-1 leading-snug">
                    From the Built estimate — what this job was quoted to spend on
                    material. Track actual spend against it.
                  </div>

                  <div className="flex items-center justify-between pt-3 mt-3 border-t border-[#E5E7EB]">
                    <span className="text-[11px] font-semibold text-[#111] uppercase tracking-wider">
                      Contract price
                    </span>
                    <span className="text-[18px] font-semibold font-mono text-[#111] tabular-nums">
                      {money(proj.priceTotal)}
                    </span>
                  </div>
                </div>
              ) : (
              <div className="pt-4">
                <div className="text-[11px] font-semibold text-[#9CA3AF] uppercase tracking-wider mb-2">
                  Cost breakdown
                </div>

                <FinRow
                  label="Labor"
                  hours={proj.totalHours}
                  value={money(proj.laborCost)}
                />
                <FinRow label="Material" value={money(proj.materialCost)} />
                <FinRow
                  label={
                    <>
                      Consumables
                      <span className="text-[10px] text-[#9CA3AF] ml-1">
                        ({(pricingCtx.consumableMarkupPct).toFixed(0)}% of material)
                      </span>
                    </>
                  }
                  value={money(proj.consumablesCost)}
                />
                <FinRow label="Specialty hardware" value={money(proj.hardwareCost)} />
                <FinRow label="Options" value={money(proj.optionsCost)} />
                {/* Freeform / vendor lines priced by "Cost each" — hidden when
                    zero, which is most projects. */}
                {proj.customCost > 0 && (
                  <FinRow label="Custom & vendor" value={money(proj.customCost)} />
                )}
                <FinRow
                  label="Install"
                  hours={proj.hoursByDept.install}
                  value={money(proj.installCost)}
                />

                {/* Cost-plus summary (migration 052): cost, then each
                    bucket group's margin contribution shown transparently,
                    then the blended total + price. */}
                <div className="mt-3 pt-3 border-t border-[#E5E7EB] space-y-1.5">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-[#374151]">Project cost</span>
                    <span className="font-mono text-[#111] tabular-nums">
                      {money(proj.costTotal)}
                    </span>
                  </div>
                  <MarginGroupRow
                    label="Labor"
                    pct={margins.laborMarginPct}
                    amount={proj.laborPrice - proj.laborGroupCost}
                  />
                  <MarginGroupRow
                    label="Install"
                    pct={margins.installMarginPct}
                    amount={proj.installPrice - proj.installGroupCost}
                  />
                  <MarginGroupRow
                    label="Material + hardware"
                    pct={margins.materialMarginPct}
                    amount={proj.materialPrice - proj.materialGroupCost}
                  />
                  <MarginGroupRow
                    label="Consumables"
                    pct={margins.consumableMarginPct}
                    amount={proj.consumablePrice - proj.consumableGroupCost}
                  />
                  <div className="flex items-center justify-between text-sm pt-1.5 border-t border-[#F3F4F6]">
                    <span className="text-[#374151]">
                      Total margin
                      <span className="text-[10px] text-[#9CA3AF] ml-1">
                        ({proj.blendedMarginPct.toFixed(0)}% blended)
                      </span>
                    </span>
                    <span className="font-mono text-[#059669] tabular-nums">
                      + {money(proj.marginAmount)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t border-[#E5E7EB]">
                    <span className="text-[11px] font-semibold text-[#111] uppercase tracking-wider">
                      Project price
                    </span>
                    <span className="text-[18px] font-semibold font-mono text-[#111] tabular-nums">
                      {money(proj.priceTotal)}
                    </span>
                  </div>
                  {/* Approved change orders roll on top of the frozen project
                      price (Option A) into a current contract total. */}
                  {sumApprovedNetChange(changeOrders) !== 0 && (
                    <>
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-[#6B7280] uppercase tracking-wider">
                          Approved change orders
                        </span>
                        <span className="font-mono tabular-nums text-[#15803D]">
                          {sumApprovedNetChange(changeOrders) < 0 ? '−' : '+'}
                          {money(Math.abs(sumApprovedNetChange(changeOrders)))}
                        </span>
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-[#E5E7EB]">
                        <span className="text-[11px] font-semibold text-[#111] uppercase tracking-wider">
                          Contract total
                        </span>
                        <span className="text-[18px] font-semibold font-mono text-[#111] tabular-nums">
                          {money(proj.priceTotal + sumApprovedNetChange(changeOrders))}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              </div>
              )}
              </>
              )}


              {/* ⛔ PRE-SALE: compose the schedule. POST-SALE: a READ-ONLY
                  ledger + a link, because the schedule is locked once the job
                  is sold and every change to it happens on /payments.
                  Andrew: "the payment milestone section of the project is
                  worthless after the sale… that can instead be a link to the
                  payments page, or show a timestamp of the payment we received
                  and the amount." */}
              {/* ⛔ PAYMENTS V4 (2026-11-05): A SOLD JOB ALWAYS GETS THE
                  PANEL, rows or no rows. A fully-paid job has no forecast rows
                  left (the ledger holds what came in), and falling back to the
                  pre-sale builder here would offer its "mark received" pill —
                  a second, binding way to record money. The panel's own
                  "Set up forecast" link covers a sold job with none. */}
              {!isPresold(project.stage) ? (
                <ProjectPaymentLedger
                  projectId={projectId}
                  // bid_total is the CONTRACT — the number the client signed.
                  // priceTotal is the live recompute and can drift from it.
                  contractTotal={Number(project.bid_total) || proj.priceTotal}
                />
              ) : (
              <>
              <MilestoneBuilder
                milestones={milestones}
                total={proj.priceTotal}
                milestoneInvoiceMap={milestoneInvoiceMap}
                onChange={(next) => {
                  setMilestones(next)
                  setMilestonesDirty(true)
                }}
                onSave={async () => {
                  if (!org?.id) return
                  setMilestonesSaving(true)
                  const ok = await saveMilestones({
                    org_id: org.id,
                    project_id: projectId,
                    project_total: proj.priceTotal,
                    // ⛔ `status` MUST travel. saveMilestones deletes only the
                    // 'projected' rows, so without it every already-received
                    // milestone was re-inserted as a fresh projected copy —
                    // the project ended up scheduling more than 100% of its
                    // value and /payments counted that money twice.
                    milestones: milestones.map((m) => ({
                      label: m.label,
                      pct: m.pct,
                      trigger: m.trigger,
                      expected_date: m.expected_date,
                      status: m.status,
                      // 123 — dollars-typed milestones are written exactly.
                      pinned: !!m.pinned,
                      amount: m.amount,
                    })),
                  })
                  setMilestonesSaving(false)
                  // ⛔ A REFUSAL HAS TO BE SAID OUT LOUD. `saveMilestones`
                  // returns false when the project already has recorded
                  // payments (regenerating would re-allocate real money) — and
                  // this used to do nothing at all on false, so the operator
                  // saw a dirty form, no toast, no error, and no idea why.
                  if (!ok) {
                    showToast(
                      'Not saved — this project has recorded payments. Change the draws on /payments instead.',
                    )
                    return
                  }
                  if (ok) {
                    setMilestonesDirty(false)
                    showToast('Milestones saved.')
                    // Reload to pick up server-assigned ids.
                    const fresh = await loadMilestones(projectId)
                    setMilestones(fresh)
                  }
                }}
                onReceived={async (id) => {
                  await markMilestoneReceived(id)
                  // Optimistic local update — keep the list in place, just
                  // flip status + stamp received_date so the pill turns green
                  // immediately.
                  // ⛔ received_date, NOT expected_date. This wrote the stamp
                  // into the wrong field: `received_date` stayed null in local
                  // state while a fabricated EXPECTED date went in beside it,
                  // which a subsequent Save then persisted — a made-up forecast
                  // date reaching the /payments board. And it used the UTC day,
                  // which rolls over at 8pm Eastern.
                  const today = todayStamp()
                  setMilestones((prev) =>
                    prev.map((m) =>
                      m.id === id
                        ? { ...m, status: 'received', received_date: m.received_date || today }
                        : m,
                    ),
                  )
                  showToast('Milestone marked received.')
                }}
                dirty={milestonesDirty}
                saving={milestonesSaving}
              />
              </>
              )}

              {/* Item 4 of post-sale-2: Client picker. Pre-sold = full
                  picker + add. Post-sold = read-only display so the
                  estimate's client locks alongside everything else. */}
              {org?.id && (
                <div className="mt-4">
                  <ClientPicker
                    projectId={projectId}
                    orgId={org.id}
                    clientId={project.client_id}
                    clientName={project.client_name}
                    readOnly={!isPresold(project.stage)}
                    onChange={(next) =>
                      setProject((prev) =>
                        prev
                          ? {
                              ...prev,
                              client_id: next?.id ?? null,
                              client_name: next?.name ?? null,
                            }
                          : prev,
                      )
                    }
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Historical */}
        <div className="max-w-[1240px] mx-auto mt-6">
          <div className="bg-white border border-[#E5E7EB] rounded-xl p-5">
            <button
              onClick={() => setHistoricalOpen((v) => !v)}
              className="w-full flex items-center justify-between"
            >
              <div className="text-[11px] font-semibold text-[#6B7280] uppercase tracking-wider flex items-center gap-1.5">
                <ChevronRight
                  className={`w-3.5 h-3.5 transition-transform ${
                    historicalOpen ? 'rotate-90' : ''
                  }`}
                />
                How this project compares to past work
              </div>
              {!historicalOpen && historical.length > 0 && (
                <div className="text-xs text-[#059669] font-medium">
                  ✓ {historical.length} similar past project
                  {historical.length === 1 ? '' : 's'} to compare
                </div>
              )}
            </button>

            {historicalOpen && (
              <div className="mt-4">
                {historical.length === 0 ? (
                  <div className="text-xs text-[#9CA3AF] italic py-4 text-center">
                    No sold projects yet to compare against. As you close
                    projects, they'll show up here.
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                      {historical.map((h) => (
                        <div
                          key={h.id}
                          className="bg-[#F9FAFB] border border-[#E5E7EB] rounded-lg px-3.5 py-3"
                        >
                          <div className="text-[12.5px] font-semibold text-[#111] mb-1 truncate">
                            {h.name}
                          </div>
                          <div className="text-[11px] text-[#9CA3AF] mb-2">
                            {h.client ? `${h.client} · ` : ''}
                            {h.meta}
                          </div>
                          <div className="text-xs font-mono text-[#374151]">
                            <span className="text-[#9CA3AF] mr-1">Total</span>
                            <span className="font-semibold">
                              {money(h.total)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="text-[11px] text-[#9CA3AF] mt-3 italic">
                      Showing most recent sold projects. Similarity scoring
                      arrives once we have per-line historical data.
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

      </div>

      {/* Send estimate (MillSuite-native PDF — both modes) */}
      {sendEstimateOpen && (
        <SendEstimateModal
          projectId={projectId}
          payload={buildEstimatePayload()}
          clientName={project.client_name}
          projectName={project.name}
          orgId={org?.id ?? null}
          defaultTemplate={(project as { estimate_template?: string | null }).estimate_template ?? null}
          onClose={() => setSendEstimateOpen(false)}
        />
      )}


      {/* Project invoice push (QuickBooks mode — one invoice = the contract) */}
      {projectInvoiceOpen && (
        <QbPushModal
          kind="invoice"
          projectName={project.name}
          clientName={project.client_name}
          lines={qbLines.map((l) => ({
            desc: l.desc,
            spec: l.spec,
            qty: Number(l.qty) || 1,
            rate: l.rate,
            amount: l.amount,
          }))}
          scheduleRows={milestones.map((m) => ({
            label: `${m.label} (${m.pct.toFixed(0)}%)`,
            sublabel: TRIGGER_LABEL[m.trigger],
            amount: Math.round((qbTotal * m.pct) / 100),
          }))}
          total={qbTotal}
          onPush={pushProjectInvoiceToQb}
          onClose={() => setProjectInvoiceOpen(false)}
        />
      )}

      {coPushOpen && coPushInvoice && (
        <QbPushModal
          kind="invoice"
          projectName={`${project.name} — change orders`}
          clientName={project.client_name}
          lines={coPushLines.map((l) => ({
            desc: l.description,
            qty: Number(l.quantity) || 1,
            rate: l.unit_price,
            amount: l.amount,
          }))}
          scheduleRows={[]}
          total={coPushLines.reduce((s, l) => s + (Number(l.amount) || 0), 0)}
          onPush={pushCoInvoiceToQb}
          onClose={() => setCoPushOpen(false)}
        />
      )}

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 bg-[#1E40AF] text-white text-sm rounded-lg shadow-lg max-w-md text-center">
          {toast}
        </div>
      )}

      {newSubOpen && org?.id && (
        <NewSubprojectModal
          projectId={projectId}
          orgId={org.id}
          orgConsumablePct={org.consumable_markup_pct ?? null}
          onClose={() => setNewSubOpen(false)}
        />
      )}

      {timeOpen && project && org?.id && (
        <TimeDashboardModal
          orgId={org.id}
          projectId={projectId}
          budgetHours={proj.hoursByDept}
          actualMinutes={projectActualByDept}
          totalActualMinutes={projectActualMinutes}
          deptKeyById={deptKeyById}
          onClose={() => setTimeOpen(false)}
        />
      )}
      {materialOpen && project && org?.id && (
        <MaterialModal
          orgId={org.id}
          userId={user?.id}
          projectId={projectId}
          allowance={pnl.material.budget}
          expenses={expenses}
          userNames={expenseUserNames}
          onChanged={() => void reloadExpenses()}
          onClose={() => setMaterialOpen(false)}
        />
      )}

      {dupOpen && (
        <DuplicateProjectModal
          project={{ id: projectId, name: project.name, stage: project.stage }}
          onClose={() => setDupOpen(false)}
          onDone={(newId) => {
            setDupOpen(false)
            // Land ON the copy — the next thing Andrew does is reprice it.
            router.push(`/projects/${newId}`)
          }}
        />
      )}

      {/* Compose new scope for the open change order. Prices through the real
          composer; writes a jsonb draft, never a subproject. */}
      {scopeDraftFor && coDoc && org?.id && (
        <NewScopeDraftModal
          projectId={projectId}
          orgId={org.id}
          orgConsumablePct={org.consumable_markup_pct ?? null}
          jobShopRate={Number(project?.locked_shop_rate) || null}
          coLabel={coLabel(coDoc)}
          initial={
            scopeDraftFor.item ? (scopeDraftFor.item.draft as AddSubDraft) : null
          }
          saving={coV2Busy}
          // ⚠️ The SAME function the item stores its price with, so the number
          // in the modal is the number on the change order — not a preview
          // computed a second way that can disagree.
          priceOf={(d) =>
            coPricing ? priceAddition(coPricing, d.lines, d.defaults) : 0
          }
          onCancel={() => setScopeDraftFor(null)}
          onSave={async (d) => {
            const item = scopeDraftFor.item
            await runCo(async () => {
              const ok = item
                ? await updateNewScopeDraft({ item, projectId, draft: d })
                : !!(await addNewScopeDraft({ orgId: org.id, doc: coDoc, draft: d }))
              return ok ? null : 'Could not save that scope.'
            })
            setScopeDraftFor(null)
          }}
        />
      )}

      {/* Line-level revision of an existing sub. Writes a diff payload; the
          contract lines don't move until the doc is accepted. */}
      {reviseFor && coDoc && org?.id && (
        <ReviseScopeModal
          subprojectId={reviseFor.sub.id}
          subprojectName={reviseFor.sub.name}
          contractLines={reviseFor.lines}
          orgId={org.id}
          orgConsumablePct={org.consumable_markup_pct ?? null}
          jobShopRate={Number(project?.locked_shop_rate) || null}
          coLabel={coLabel(coDoc)}
          // ⛔ A FROZEN SUB CANNOT TAKE NEW LINES — they'd price with no labor
          // and no margin (108's bug, one level down). The gate lives in the
          // lib and is re-checked on save; this is just the UI half.
          canAddLines={
            coPricing ? canAddLinesToSub(coPricing.project, reviseFor.sub).ok : false
          }
          addLinesBlockedReason={
            coPricing ? canAddLinesToSub(coPricing.project, reviseFor.sub).reason : null
          }
          initial={
            reviseFor.item ? (reviseFor.item.draft as unknown as EditSubDraft) : null
          }
          saving={coV2Busy}
          priceOf={(d) => {
            // ⚠️ A PREVIEW summed from per-line contract values; the number
            // that gets STORED comes from `priceEditDraft` on save. They agree
            // because bucket pricing is linear — see that function's note.
            const credit = [
              ...(d.removeLineIds || []),
              ...(d.reviseLines || []).map((r) => r.lineId),
            ].reduce((s, id) => s + (lineContractPrices[id] || 0), 0)
            const charge = coPricing
              ? priceAddition(
                  coPricing,
                  [...(d.addLines || []), ...(d.reviseLines || []).map((r) => r.line)],
                  d.defaults,
                )
              : 0
            return { delta: charge - credit, credit, charge }
          }}
          isBeingRemoved={coTouch.get(reviseFor.sub.id) === 'remove_sub'}
          onRemoveWholeScope={() => {
            void runCo(async () =>
              (await addRemoval({
                orgId: org.id,
                doc: coDoc,
                subprojectId: reviseFor.sub.id,
              }))
                ? null
                : 'Could not add that removal — is this scope already on the change order?',
            )
            setReviseFor(null)
          }}
          onUndoRemoval={() => {
            const already = coItems.find((i) => i.subproject_id === reviseFor.sub.id)
            if (!already) return
            void runCo(async () =>
              (await deleteCoDocItem(already.id))
                ? null
                : 'Could not take that off the change order.',
            )
            setReviseFor(null)
          }}
          onCancel={() => setReviseFor(null)}
          onSave={async (d) => {
            const item = reviseFor.item
            await runCo(async () =>
              (await saveEditDraft({ orgId: org.id, doc: coDoc, item, draft: d }))
                ? null
                : 'Could not save that revision.',
            )
            setReviseFor(null)
          }}
        />
      )}

      {adHocInvoiceOpen && org?.id && (
        <CreateInvoiceModal
          mode="ad_hoc"
          projectId={projectId}
          orgId={org.id}
          onClose={() => setAdHocInvoiceOpen(false)}
          onCreated={async (inv, action) => {
            setAdHocInvoiceOpen(false)
            showToast(
              action === 'sent'
                ? `Invoice ${inv.invoice_number} sent.`
                : `Invoice ${inv.invoice_number} saved as draft.`,
            )
            await reload()
          }}
        />
      )}

      {reparseOpen && org?.id && (
        <ReparseModal
          projectId={projectId}
          orgId={org.id}
          onClose={() => setReparseOpen(false)}
          onApplied={async (count) => {
            setReparseOpen(false)
            showToast(
              count === 0
                ? 'No changes applied.'
                : `Re-parse applied: ${count} change${count === 1 ? '' : 's'}.`,
            )
            await reload()
          }}
        />
      )}
      </div>
    </>
  )
}

// ── Small presentational subcomponents ──

function FinRow({
  label,
  value,
  hours,
}: {
  label: React.ReactNode
  value: string
  /** Optional hours readout. Renders next to the $ as
   *  "X.Xh · $Y". Used on the Install row so install
   *  hours don't have to ride on the Labor row. */
  hours?: number
}) {
  return (
    <div className="flex items-center justify-between gap-2.5 py-2 text-sm border-b border-[#F3F4F6]">
      <span className="text-[#374151]">{label}</span>
      <div className="flex items-center gap-2.5">
        {hours != null && hours > 0 && (
          <span className="text-[11px] font-mono text-[#9CA3AF]">
            {hours.toFixed(1)}h
          </span>
        )}
        <span className="font-mono text-[#111] tabular-nums">{value}</span>
      </div>
    </div>
  )
}

// ── Margin group summary row ──
// Read-only line in the cost-plus summary: one bucket group's margin %
// and the dollar markup it contributes to the price.
function MarginGroupRow({
  label,
  pct,
  amount,
}: {
  label: string
  pct: number
  amount: number
}) {
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-[#374151]">
        {label}
        <span className="text-[10px] text-[#9CA3AF] ml-1">
          ({pct.toFixed(0)}% margin)
        </span>
      </span>
      <span className="font-mono text-[#059669] tabular-nums">
        + {money(amount)}
      </span>
    </div>
  )
}

// ── Per-bucket margin editor ──
// Four pinnable TRUE gross-margin knobs (migration 052; install split out by
// 125): labor, install, material+hardware+options, consumables. Each writes its own
// projects.*_margin_pct column. Blank = inherit the org default; a value
// pins the project. Read-only once the project leaves bidding — margin
// changes then belong to a change order.
type MarginField =
  | 'labor_margin_pct'
  | 'install_margin_pct'
  | 'material_margin_pct'
  | 'consumable_margin_pct'

function BucketMarginEditor({
  projectId,
  pins,
  orgDefaults,
  locked,
  onChange,
}: {
  projectId: string
  pins: { labor: number | null; install: number | null; material: number | null; consumable: number | null }
  orgDefaults: {
    labor: number | null
    install: number | null
    material: number | null
    consumable: number | null
  }
  locked: boolean
  onChange: (field: MarginField, next: number | null) => void
}) {
  const rows: {
    key: MarginField
    label: string
    pin: number | null
    orgDefault: number | null
  }[] = [
    {
      key: 'labor_margin_pct',
      label: 'Labor',
      pin: pins.labor,
      orgDefault: orgDefaults.labor,
    },
    {
      key: 'install_margin_pct',
      label: 'Install',
      pin: pins.install,
      orgDefault: orgDefaults.install,
    },
    {
      key: 'material_margin_pct',
      label: 'Material + hardware',
      pin: pins.material,
      orgDefault: orgDefaults.material,
    },
    {
      key: 'consumable_margin_pct',
      label: 'Consumables',
      pin: pins.consumable,
      orgDefault: orgDefaults.consumable,
    },
  ]

  return (
    <div className="mt-3 space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="font-semibold uppercase tracking-wider text-[10px] text-[#9CA3AF]">
          Margins
        </span>
        {locked && (
          <span className="text-[10px] uppercase tracking-wider text-[#9CA3AF]">
            locked
          </span>
        )}
      </div>
      {rows.map((r) => (
        <MarginKnob
          key={r.key}
          projectId={projectId}
          field={r.key}
          label={r.label}
          pin={r.pin}
          orgDefault={r.orgDefault}
          locked={locked}
          onCommit={(next) => onChange(r.key, next)}
        />
      ))}
      {!locked && (
        <div className="text-[10.5px] text-[#9CA3AF] leading-tight">
          True gross margin per bucket — price = cost ÷ (1 − margin). Blank
          uses this project&apos;s default (your shop default when it was created).
          Subproject views show cost only.
        </div>
      )}
    </div>
  )
}

// One margin knob. Writes a single projects.*_margin_pct column.
function MarginKnob({
  projectId,
  field,
  label,
  pin,
  orgDefault,
  locked,
  onCommit,
}: {
  projectId: string
  field: MarginField
  label: string
  pin: number | null
  orgDefault: number | null
  locked: boolean
  onCommit: (next: number | null) => void
}) {
  const effective = pin ?? orgDefault ?? 35
  const [draft, setDraft] = useState<string>(pin == null ? '' : String(pin))
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setDraft(pin == null ? '' : String(pin))
  }, [pin])

  async function commit() {
    const trimmed = draft.trim()
    let next: number | null
    if (trimmed === '') {
      next = null
    } else {
      const n = Number(trimmed)
      if (!Number.isFinite(n) || n < 0 || n >= 100) return
      next = Math.round(n * 100) / 100
    }
    if (next === pin) return
    setSaving(true)
    const { error } = await supabase
      .from('projects')
      .update({ [field]: next })
      .eq('id', projectId)
    setSaving(false)
    if (error) {
      console.error(`${field} update`, error)
      return
    }
    onCommit(next)
  }

  if (locked) {
    return (
      <div className="flex items-center justify-between text-[12px]">
        <span className="text-[#6B7280]">{label}</span>
        <span className="font-mono tabular-nums text-sm font-semibold text-[#111]">
          {effective.toFixed(0)}%
        </span>
      </div>
    )
  }

  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[12px] text-[#6B7280]">{label}</span>
      <div className="flex items-center gap-1">
        <input
          type="number"
          min="0"
          max="99"
          step="0.5"
          inputMode="decimal"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          }}
          placeholder={String(orgDefault ?? 35)}
          disabled={saving}
          className="w-16 text-right font-mono tabular-nums text-sm px-2 py-1 bg-white border border-[#E5E7EB] rounded-md focus:border-[#2563EB] focus:outline-none"
          aria-label={`${label} margin percent`}
        />
        <span className="text-[12px] text-[#6B7280]">%</span>
      </div>
    </div>
  )
}

// ── Milestone invoice pill ──
// Read-only badge that mirrors the linked invoice's status. Replaces
// the manual mark-received toggle on milestone rows that have a non-
// void invoice attached, since the invoice is now the source of
// truth for cash status. Click → invoice detail page where payments
// get recorded.

function MilestoneInvoicePill({
  invoiceId,
  invoiceNumber,
  invoiceStatus,
  isOverdue,
}: {
  invoiceId: string
  invoiceNumber: string
  invoiceStatus: InvoiceStatus
  isOverdue: boolean
}) {
  // Map invoice status → milestone-pill label + tone. Overdue
  // overrides the 'sent' label so the operator sees the warning at
  // the milestone level, not just on the invoice.
  let label: string
  let bg: string
  let fg: string
  if (isOverdue) {
    label = 'Overdue'
    bg = '#FEE2E2'
    fg = '#991B1B'
  } else {
    switch (invoiceStatus) {
      case 'draft':
        label = 'Invoice draft'
        bg = '#F3F4F6'
        fg = '#374151'
        break
      case 'sent':
        label = 'Invoiced'
        bg = '#DBEAFE'
        fg = '#1E40AF'
        break
      case 'partial':
        label = 'Partial'
        bg = '#FEF3C7'
        fg = '#92400E'
        break
      case 'paid':
        label = 'Received'
        bg = '#D1FAE5'
        fg = '#065F46'
        break
      default:
        // 'overdue' / 'void' shouldn't reach here (overdue handled
        // above; void milestones are unmapped by the parent loader).
        label = 'Invoiced'
        bg = '#DBEAFE'
        fg = '#1E40AF'
    }
  }
  return (
    <Link
      href={`/invoices/${invoiceId}`}
      className="flex-shrink-0 inline-flex items-center px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded-full hover:opacity-90 transition-opacity"
      style={{ backgroundColor: bg, color: fg }}
      title={`Status follows invoice ${invoiceNumber}. Record payment on the invoice.`}
    >
      {label}
    </Link>
  )
}

// ── Milestone builder ──
// Per-project list of {label, pct, trigger}. Validates total pct = 100
// before allowing save. No default is shipped — users compose their own
// (50/25/25 or 30/10/10/10/10 etc.). Rows persist as cash_flow_receivables
// with status='projected'.

function MilestoneBuilder({
  milestones,
  total,
  milestoneInvoiceMap,
  onGenerateInvoice,
  onChange,
  onSave,
  onReceived,
  dirty,
  saving,
}: {
  milestones: ProjectMilestone[]
  total: number
  /** Per-milestone linked-invoice summary. When a milestone is in
   *  this map, its row shows a read-only invoice-status pill instead
   *  of the manual mark-received toggle, and clicking the pill
   *  routes to the invoice detail page where payment recording
   *  happens. Void invoices are excluded by the parent loader. */
  milestoneInvoiceMap?: Map<
    string,
    { id: string; status: InvoiceStatus; invoice_number: string; due_date: string }
  >
  /** Open the create-invoice modal seeded from this milestone. The
   *  parent owns the modal state. */
  onGenerateInvoice?: (milestoneId: string) => void
  onChange: (next: ProjectMilestone[]) => void
  onSave: () => void
  /** Manual mark-received fallback for shops without QB connected. The
   *  parent flips status='received' optimistically and persists via
   *  lib/milestones.markMilestoneReceived. Reverse-syncs to any
   *  linked invoice as a side effect. */
  onReceived?: (id: string) => Promise<void>
  dirty: boolean
  saving: boolean
}) {
  const { confirm, alert } = useConfirm()
  // Percent | Dollars (2026-10-28, migration 123): which column is the INPUT.
  // Remembered per device. A milestone typed in DOLLARS is pinned — exact, and
  // the settle-and-spread never re-derives it (retainage: "$17,256").
  const [mode, setModeState] = useState<'percent' | 'dollars'>(() => {
    try {
      return localStorage.getItem('millsuite:milestones-input-mode') === 'dollars' ? 'dollars' : 'percent'
    } catch {
      return 'percent'
    }
  })
  const amountOf = (m: ProjectMilestone) => (m.pinned ? Number(m.amount) || 0 : Math.round((total * (Number(m.pct) || 0)) / 100))
  const pctOf = (m: ProjectMilestone) => (m.pinned ? (total > 0 ? ((Number(m.amount) || 0) / total) * 100 : 0) : Number(m.pct) || 0)
  const sum = milestones.reduce((a, m) => a + pctOf(m), 0)
  const sumDollars = milestones.reduce((a, m) => a + amountOf(m), 0)
  const leftDollars = Math.round(total - sumDollars)
  const balanced = mode === 'dollars' ? Math.abs(total - sumDollars) < 0.5 : Math.abs(sum - 100) < 0.01
  const empty = milestones.length === 0
  function setMode(next: 'percent' | 'dollars') {
    try {
      localStorage.setItem('millsuite:milestones-input-mode', next)
    } catch {
      /* private window */
    }
    setModeState(next)
  }

  function updateOne(idx: number, patch: Partial<ProjectMilestone>) {
    const next = milestones.slice()
    next[idx] = { ...next[idx], ...patch }
    onChange(next)
  }
  function remove(idx: number) {
    const next = milestones.slice()
    next.splice(idx, 1)
    onChange(next)
  }
  function addRow() {
    const next = milestones.slice()
    // Seed new rows with whatever slack is left so the sum auto-balances.
    const slack = Math.max(0, 100 - sum)
    next.push({
      id: `new-${Math.random().toString(36).slice(2, 8)}`,
      project_id: milestones[0]?.project_id || '',
      label: next.length === 0 ? 'Deposit' : `Milestone ${next.length + 1}`,
      pct: slack > 0 ? slack : 0,
      trigger: next.length === 0 ? 'signing' : 'manual',
      amount: Math.round((total * (slack > 0 ? slack : 0)) / 100),
      status: 'projected',
      expected_date: null,
      received_date: null,
      sort_order: next.length,
    })
    onChange(next)
  }
  function seedPreset(preset: 'half_quarter_quarter' | 'standard' | 'half_half') {
    let template: Array<Pick<ProjectMilestone, 'label' | 'pct' | 'trigger'>>
    switch (preset) {
      case 'half_quarter_quarter':
        template = [
          { label: 'Deposit', pct: 50, trigger: 'signing' },
          { label: 'Production kickoff', pct: 25, trigger: 'production' },
          { label: 'Final', pct: 25, trigger: 'punchout' },
        ]
        break
      case 'standard':
        template = [
          { label: 'Deposit', pct: 30, trigger: 'signing' },
          { label: 'Rough-in', pct: 40, trigger: 'production' },
          { label: 'Install start', pct: 20, trigger: 'install_start' },
          { label: 'Final punchout', pct: 10, trigger: 'punchout' },
        ]
        break
      case 'half_half':
        template = [
          { label: 'Deposit', pct: 50, trigger: 'signing' },
          { label: 'On delivery', pct: 50, trigger: 'delivery' },
        ]
        break
    }
    onChange(
      template.map((t, i) => ({
        id: `new-${i}`,
        project_id: milestones[0]?.project_id || '',
        label: t.label,
        pct: t.pct,
        trigger: t.trigger,
        amount: Math.round((total * t.pct) / 100),
        status: 'projected',
        expected_date: null,
        received_date: null,
        sort_order: i,
      }))
    )
  }

  return (
    <div className="mt-4 pt-4 border-t border-[#F3F4F6]">
      <div className="flex items-center justify-between mb-2">
        <div className="text-[11px] font-semibold text-[#9CA3AF] uppercase tracking-wider">
          Payment milestones
        </div>
        <div className="text-[11px] text-[#9CA3AF]">
          {empty ? (
            <span>No milestones yet</span>
          ) : (
            <>
              <span className="inline-flex rounded border border-[#E5E7EB] overflow-hidden mr-2 align-middle">
                {(['percent', 'dollars'] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => setMode(m)}
                    className={`px-1.5 py-0.5 text-[10px] font-medium ${
                      mode === m ? 'bg-[#2563EB] text-white' : 'bg-white text-[#374151] hover:bg-[#F3F4F6]'
                    }`}
                  >
                    {m === 'percent' ? '%' : '$'}
                  </button>
                ))}
              </span>
              Sum:{' '}
              <span
                className={`font-mono font-semibold ${
                  balanced ? 'text-[#059669]' : 'text-[#D97706]'
                }`}
              >
                {mode === 'dollars'
                  ? `${money(sumDollars)} of ${money(total)}${Math.abs(leftDollars) >= 1 ? ` · ${money(Math.abs(leftDollars))} ${leftDollars > 0 ? 'left' : 'over'}` : ''}`
                  : `${sum.toFixed(0)}%`}
              </span>
            </>
          )}
        </div>
      </div>

      {empty && (
        <div className="px-3 py-3 bg-[#F9FAFB] border border-dashed border-[#E5E7EB] rounded-lg mb-2 text-xs text-[#6B7280]">
          Compose the payment schedule for this project. Examples:
          <div className="flex flex-wrap gap-1.5 mt-2">
            <button
              onClick={() => seedPreset('half_quarter_quarter')}
              className="px-2 py-1 text-[11px] bg-white border border-[#E5E7EB] rounded hover:border-[#2563EB]"
            >
              50 / 25 / 25
            </button>
            <button
              onClick={() => seedPreset('standard')}
              className="px-2 py-1 text-[11px] bg-white border border-[#E5E7EB] rounded hover:border-[#2563EB]"
            >
              30 / 40 / 20 / 10
            </button>
            <button
              onClick={() => seedPreset('half_half')}
              className="px-2 py-1 text-[11px] bg-white border border-[#E5E7EB] rounded hover:border-[#2563EB]"
            >
              50 / 50
            </button>
            <button
              onClick={addRow}
              className="px-2 py-1 text-[11px] bg-white border border-[#E5E7EB] rounded hover:border-[#2563EB]"
            >
              Start empty
            </button>
          </div>
        </div>
      )}

      {milestones.map((m, i) => {
        const amount = amountOf(m)
        const isReceived = m.status === 'received'
        const isPersisted = !m.id.startsWith('new-')
        return (
          <div
            key={m.id}
            className="flex items-center gap-1.5 py-1.5 border-b border-[#F3F4F6] last:border-b-0"
          >
            <input
              value={m.label}
              onChange={(e) => updateOne(i, { label: e.target.value })}
              placeholder="Milestone name"
              disabled={isReceived}
              className="flex-1 min-w-0 text-xs bg-transparent border border-transparent focus:border-[#2563EB] focus:bg-white hover:border-[#E5E7EB] rounded px-1.5 py-1 outline-none text-[#111] disabled:opacity-60"
            />
            {mode === 'dollars' ? (
              <>
                <input
                  type="number"
                  min={0}
                  value={amount}
                  onChange={(e) => {
                    // Typed in dollars => PINNED (123): exact, never re-spread.
                    const v = Number(e.target.value) || 0
                    updateOne(i, { amount: v, pinned: true, pct: total > 0 ? Math.round((v / total) * 10000) / 100 : 0 })
                  }}
                  disabled={isReceived}
                  title="Typed in dollars — this amount stays exactly as entered"
                  className={`w-[84px] flex-shrink-0 text-xs font-mono bg-transparent border ${m.pinned ? 'border-[#93C5FD]' : 'border-transparent'} focus:border-[#2563EB] focus:bg-white hover:border-[#E5E7EB] rounded px-1.5 py-1 outline-none text-right text-[#111] disabled:opacity-60`}
                />
                {!isReceived && Math.abs(leftDollars) >= 1 && (
                  <button
                    onClick={() => {
                      const v = Math.max(0, amount + leftDollars)
                      updateOne(i, { amount: v, pinned: true, pct: total > 0 ? Math.round((v / total) * 10000) / 100 : 0 })
                    }}
                    title="Put the remainder on this milestone"
                    className="flex-shrink-0 text-[10px] text-[#2563EB] hover:underline"
                  >
                    {leftDollars > 0 ? '+' : '−'}
                    {money(Math.abs(leftDollars))}
                  </button>
                )}
              </>
            ) : m.pinned ? (
              <button
                onClick={() => updateOne(i, { pinned: false, pct: Math.round(pctOf(m) * 100) / 100 })}
                disabled={isReceived}
                title="Typed in dollars — click to let it follow the percentage again"
                className="flex-shrink-0 text-[10px] px-1 rounded bg-[#EFF6FF] text-[#1E40AF] hover:bg-[#DBEAFE] whitespace-nowrap"
              >
                {pctOf(m).toFixed(1)}% · fixed $
              </button>
            ) : (
              <input
                type="number"
                min={0}
                max={100}
                value={m.pct}
                onChange={(e) =>
                  updateOne(i, {
                    pct: Number(e.target.value) || 0,
                    amount: Math.round((total * (Number(e.target.value) || 0)) / 100),
                  })
                }
                disabled={isReceived}
                className="w-[54px] flex-shrink-0 text-xs font-mono bg-transparent border border-transparent focus:border-[#2563EB] focus:bg-white hover:border-[#E5E7EB] rounded px-1.5 py-1 outline-none text-right text-[#111] disabled:opacity-60"
              />
            )}
            <select
              value={m.trigger}
              onChange={(e) => updateOne(i, { trigger: e.target.value as MilestoneTrigger })}
              disabled={isReceived}
              className="flex-shrink-0 max-w-[110px] text-[11px] bg-transparent border border-transparent focus:border-[#2563EB] focus:bg-white hover:border-[#E5E7EB] rounded px-1 py-1 outline-none text-[#6B7280] truncate disabled:opacity-60"
            >
              {TRIGGER_ORDER.map((t) => (
                <option key={t} value={t}>{TRIGGER_LABEL[t]}</option>
              ))}
            </select>
            {/* Pill stack — when a non-void invoice is linked, the
                pill is read-only and mirrors the invoice's status,
                clicking routes to the invoice detail page. Otherwise
                falls back to the manual mark-received toggle (or a
                "New" placeholder for unsaved rows). */}
            {(() => {
              const linkedInvoice = milestoneInvoiceMap?.get(m.id)
              if (linkedInvoice) {
                return (
                  <MilestoneInvoicePill
                    invoiceId={linkedInvoice.id}
                    invoiceNumber={linkedInvoice.invoice_number}
                    invoiceStatus={linkedInvoice.status}
                    isOverdue={isInvoiceOverdue({
                      status: linkedInvoice.status,
                      due_date: linkedInvoice.due_date,
                    })}
                  />
                )
              }
              return (
                <div className="flex flex-col items-end gap-0.5 flex-shrink-0">
                  {isPersisted && m.status === 'projected' && onGenerateInvoice && (
                    <button
                      onClick={() => onGenerateInvoice(m.id)}
                      className="inline-flex items-center px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded-full bg-[#DBEAFE] text-[#1E40AF] hover:bg-[#BFDBFE] transition-colors"
                      title="Generate an invoice from this milestone"
                    >
                      Invoice
                    </button>
                  )}
                  {isReceived ? (
                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded-full bg-[#D1FAE5] text-[#065F46]"
                      title="Marked received — flip via QB watcher or manual button"
                    >
                      <CheckCircle2 className="w-3 h-3" /> Received
                    </span>
                  ) : isPersisted && onReceived ? (
                    <button
                      onClick={async () => {
                        const ok = await confirm({
                          title: 'Mark milestone as received?',
                          message: `Records ${money(amount)} (${m.label || 'this milestone'}) received on ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}. Use this when you've taken the payment outside QB or want to override the watcher.`,
                          confirmLabel: 'Mark received',
                        })
                        if (!ok) return
                        try {
                          await onReceived(m.id)
                        } catch {
                          await alert({
                            title: 'Couldn’t mark received',
                            message:
                              'Something went wrong saving the change. Open the browser console for the full error and try again.',
                          })
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded-full bg-[#F3F4F6] text-[#6B7280] hover:bg-[#DBEAFE] hover:text-[#1E40AF] transition-colors"
                      title="Mark this milestone as received (manual fallback for non-QB shops)"
                    >
                      Projected
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded-full bg-[#F3F4F6] text-[#9CA3AF]">
                      New
                    </span>
                  )}
                </div>
              )
            })()}
            <button
              onClick={() => remove(i)}
              disabled={isReceived}
              className="flex-shrink-0 p-1 text-[#9CA3AF] hover:text-[#DC2626] rounded disabled:opacity-40 disabled:hover:text-[#9CA3AF]"
              title={isReceived ? 'Received milestones can\'t be removed — refund via QB instead' : 'Remove milestone'}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        )
      })}

      {!empty && (
        <div className="flex items-center gap-2 mt-2">
          <button
            onClick={addRow}
            className="text-[11px] text-[#2563EB] hover:underline"
          >
            + Add milestone
          </button>
          <div className="flex-1" />
          {dirty && (
            <button
              onClick={onSave}
              disabled={!balanced || saving}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#2563EB] text-white rounded hover:bg-[#1D4ED8] disabled:opacity-50"
            >
              {saving ? 'Saving…' : balanced ? 'Save' : mode === 'dollars' ? 'Must foot to the contract' : 'Must total 100%'}
            </button>
          )}
          {!dirty && !empty && (
            <span className="text-[10px] text-[#9CA3AF]">Saved</span>
          )}
        </div>
      )}

      {!empty && !balanced && (
        <div className="mt-2 px-2 py-1.5 bg-[#FEF3C7] border border-[#FDE68A] rounded text-[10.5px] text-[#92400E] flex items-start gap-1.5">
          <AlertCircle className="w-3 h-3 flex-shrink-0 mt-0.5" />
          <span>
            {mode === 'dollars'
              ? `Milestones total ${money(sumDollars)} — must equal the ${money(total)} contract before saving.`
              : `Milestones total ${sum.toFixed(0)}% — must equal 100% before saving.`}
          </span>
        </div>
      )}

      <div className="text-[10.5px] text-[#9CA3AF] mt-2.5 leading-relaxed">
        These become the payment plan. QB payments matched by the watcher flip
        each milestone to &ldquo;received&rdquo;.
      </div>
    </div>
  )
}

// ── QB preview modal ──

function QbPreviewModal({
  lines,
  terms,
  total,
  milestones,
  projectName,
  clientName,
  onClose,
  onUpdateLine,
  onUpdateTerms,
  onCopied,
}: {
  lines: QbLine[]
  terms: string
  total: number
  /** Saved payment milestones — drive the deposit/payment rows in the
   *  preview + clipboard text. Empty array → 30% default fallback. */
  milestones: ProjectMilestone[]
  projectName: string
  clientName: string | null
  onClose: () => void
  onUpdateLine: (subId: string, patch: Partial<QbLine>) => void
  onUpdateTerms: (v: string) => void
  onCopied: () => void
}) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle')

  // Build a plain-text block optimised for pasting into a fresh QuickBooks
  // estimate. One paragraph per line item (description → specs → qty/rate/
  // amount), then payment schedule, total, and terms. No markdown — QB is
  // plain text.
  function buildClipboardText(): string {
    const lead = [
      `Estimate — ${projectName}`,
      clientName ? `Client: ${clientName}` : null,
      `Date: ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`,
      '',
    ]
      .filter((l) => l !== null)
      .join('\n')

    const items = lines
      .map((l) => {
        const spec = (l.spec || '').trim()
        const body = [
          l.desc,
          spec ? spec.split('\n').map((s) => `  ${s}`).join('\n') : null,
          `  Qty ${l.qty} × ${money(l.rate)} = ${money(l.amount)}`,
        ]
          .filter(Boolean)
          .join('\n')
        return body
      })
      .join('\n\n')

    const depositBlock =
      milestones.length === 0
        ? [
            '',
            `Deposit (30%): ${money(Math.round(total * 0.3))}`,
            '  Default — no payment milestones composed yet.',
          ].join('\n')
        : [
            '',
            'Payment schedule',
            ...milestones.map((m) => {
              const amt = Math.round((total * m.pct) / 100)
              return `  ${m.label} (${m.pct.toFixed(0)}%): ${money(amt)} — ${TRIGGER_LABEL[m.trigger]}`
            }),
          ].join('\n')

    const totalBlock = ['', `ESTIMATE TOTAL: ${money(total)}`].join('\n')

    const termsBlock = [
      '',
      'Terms & Conditions',
      terms,
    ].join('\n')

    return [lead, items, depositBlock, totalBlock, termsBlock].join('\n')
  }

  async function handleCopy() {
    const text = buildClipboardText()
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        // Fallback — old browsers / non-secure contexts.
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.left = '-9999px'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        document.body.removeChild(ta)
      }
      setCopyState('copied')
      onCopied()
      setTimeout(() => setCopyState('idle'), 2400)
    } catch (err) {
      console.error('QB copy failed', err)
      setCopyState('error')
      setTimeout(() => setCopyState('idle'), 3000)
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 bg-black/50 flex items-center justify-center px-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#E5E7EB] flex items-center justify-between">
          <h3 className="text-[15px] font-semibold text-[#111] flex items-center gap-2">
            QuickBooks estimate preview
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#DCFCE7] text-[#15803D] font-bold uppercase tracking-wider">
              QBO
            </span>
          </h3>
          <button
            onClick={onClose}
            className="text-[#9CA3AF] hover:text-[#111] text-lg leading-none"
          >
            ✕
          </button>
        </div>

        <div className="px-5 py-4 overflow-y-auto flex-1">
          <div className="text-[12.5px] text-[#6B7280] mb-1 leading-relaxed">
            This is the client-facing version of your estimate. Edit any
            description or spec, then <b>copy</b> to paste into a fresh
            QuickBooks estimate. We don't push to QB — the watcher flips your
            milestones to &ldquo;received&rdquo; when payments land.
          </div>
          <div className="text-[10.5px] text-[#9CA3AF] italic mb-3">
            Click any description or spec to edit. Changes here don't alter
            your internal line items.
          </div>

          {/* Header */}
          <div className="grid grid-cols-[1fr_60px_90px_90px] gap-3.5 px-1 py-2 border-b border-[#E5E7EB] text-[10px] text-[#9CA3AF] uppercase tracking-wider font-semibold">
            <div>Item / Description / Exclusions</div>
            <div className="text-right">Qty</div>
            <div className="text-right">Rate</div>
            <div className="text-right">Amount</div>
          </div>

          {lines.length === 0 ? (
            <div className="py-6 text-center text-sm text-[#9CA3AF] italic">
              No subprojects yet. Add lines before previewing the QB export.
            </div>
          ) : (
            lines.map((l) => (
              <div
                key={l.subId}
                className="grid grid-cols-[1fr_60px_90px_90px] gap-3.5 px-1 py-3 border-b border-[#F3F4F6] items-start"
              >
                <div>
                  <input
                    className="w-full bg-transparent border border-transparent hover:border-[#E5E7EB] hover:bg-[#F9FAFB] focus:border-[#2563EB] focus:bg-white focus:outline-none rounded px-1.5 py-1 text-sm font-medium text-[#111]"
                    value={l.desc}
                    onChange={(e) =>
                      onUpdateLine(l.subId, { desc: e.target.value })
                    }
                  />
                  <textarea
                    className="w-full bg-transparent border border-transparent hover:border-[#E5E7EB] hover:bg-[#F9FAFB] focus:border-[#2563EB] focus:bg-white focus:outline-none rounded px-1.5 py-1 text-[11.5px] text-[#6B7280] mt-1 resize-none leading-relaxed"
                    rows={Math.max(3, l.spec.split('\n').length + 1)}
                    value={l.spec}
                    onChange={(e) =>
                      onUpdateLine(l.subId, { spec: e.target.value })
                    }
                  />
                </div>
                <div className="text-right text-sm font-mono tabular-nums text-[#374151] pt-1.5">
                  {l.qty}
                </div>
                <div className="text-right text-sm font-mono tabular-nums text-[#374151] pt-1.5">
                  {money(l.rate)}
                </div>
                <div className="text-right text-sm font-mono tabular-nums text-[#111] font-semibold pt-1.5">
                  {money(l.amount)}
                </div>
              </div>
            ))
          )}

          {/* Payment milestones — one row per saved milestone, or a 30%
              default deposit row when none have been composed yet. */}
          {lines.length > 0 && milestones.length === 0 && (
            <div className="grid grid-cols-[1fr_60px_90px_90px] gap-3.5 px-1 py-3 border-b border-[#F3F4F6] items-start">
              <div>
                <div className="text-sm font-medium text-[#111] px-1.5">
                  Deposit (30%)
                </div>
                <div className="text-[11.5px] text-[#9CA3AF] italic mt-1 px-1.5">
                  Default — no payment milestones composed yet.
                </div>
              </div>
              <div className="text-right text-sm font-mono tabular-nums text-[#374151] pt-1.5">
                1
              </div>
              <div className="text-right text-sm font-mono tabular-nums text-[#374151] pt-1.5">
                {money(Math.round(total * 0.3))}
              </div>
              <div className="text-right text-sm font-mono tabular-nums text-[#059669] font-semibold pt-1.5">
                {money(Math.round(total * 0.3))}
              </div>
            </div>
          )}
          {lines.length > 0 &&
            milestones.length > 0 &&
            milestones.map((m) => {
              const amt = Math.round((total * m.pct) / 100)
              return (
                <div
                  key={m.id}
                  className="grid grid-cols-[1fr_60px_90px_90px] gap-3.5 px-1 py-3 border-b border-[#F3F4F6] items-start"
                >
                  <div>
                    <div className="text-sm font-medium text-[#111] px-1.5">
                      {m.label} ({m.pct.toFixed(0)}%)
                    </div>
                    <div className="text-[11.5px] text-[#6B7280] mt-1 px-1.5">
                      {TRIGGER_LABEL[m.trigger]}
                    </div>
                  </div>
                  <div className="text-right text-sm font-mono tabular-nums text-[#374151] pt-1.5">
                    1
                  </div>
                  <div className="text-right text-sm font-mono tabular-nums text-[#374151] pt-1.5">
                    {money(amt)}
                  </div>
                  <div className="text-right text-sm font-mono tabular-nums text-[#059669] font-semibold pt-1.5">
                    {money(amt)}
                  </div>
                </div>
              )
            })}

          {/* Total */}
          <div className="grid grid-cols-[1fr_auto] px-1 py-3 mt-2 border-t border-[#111] text-base font-semibold text-[#111]">
            <span>Estimate total</span>
            <span className="font-mono tabular-nums">{money(total)}</span>
          </div>

          {/* Terms */}
          <div className="mt-5 p-4 bg-[#F9FAFB] border border-[#E5E7EB] rounded-lg">
            <div className="text-[10.5px] font-semibold text-[#6B7280] uppercase tracking-wider mb-2">
              Terms & conditions
            </div>
            <textarea
              className="w-full min-h-[72px] bg-white border border-[#E5E7EB] rounded-md px-3 py-2 text-[11.5px] leading-relaxed text-[#374151] focus:outline-none focus:border-[#2563EB] resize-vertical"
              value={terms}
              onChange={(e) => onUpdateTerms(e.target.value)}
            />
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-[#E5E7EB] flex items-center justify-between gap-2">
          <div className="text-[10.5px] text-[#9CA3AF] italic">
            Paste into a new QuickBooks estimate. We watch QB for payments —
            we don't push to it.
          </div>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg text-sm font-medium text-[#6B7280] hover:bg-[#F3F4F6] border border-[#E5E7EB] transition-colors"
            >
              Back
            </button>
            <button
              onClick={handleCopy}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium text-white transition-colors ${
                copyState === 'copied'
                  ? 'bg-[#15803D]'
                  : copyState === 'error'
                  ? 'bg-[#DC2626]'
                  : 'bg-[#059669] hover:bg-[#047857]'
              }`}
            >
              {copyState === 'copied' ? (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  Copied
                </>
              ) : copyState === 'error' ? (
                <>Copy failed — try again</>
              ) : (
                <>
                  <Copy className="w-4 h-4" />
                  Copy for QuickBooks
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ── Default client-facing spec seed ──
// Pulls whatever structural facts we already have on the subproject + a
// generic exclusions list. Users overwrite this in the modal before sending.
// ── Shop-rate-not-configured banner ──
// Surfaces the NULL state of orgs.shop_rate so the operator understands
// why the project's labor / install / breakdown numbers are zero. Links
// to /settings where they can finish the walkthrough or set a rate.
// Banner shown post-sold on the project + subproject pages. Direct
// edit affordances (add/edit/delete) hide once the estimate locks; the
// only legitimate post-sold change path is a CO, which lives on the
// pre-production page. Link points there.
// Note signature kept ({ projectId }) so the call site doesn't have to
// change; the prop is unused now that the CTA was removed.
function SoldLockBanner(_props: { projectId: string }) {
  return (
    <div className="px-8 pt-4">
      <div className="max-w-[1240px] mx-auto px-4 py-3 bg-[#EFF6FF] border border-[#BFDBFE] rounded-xl">
        <div className="text-[13px] font-semibold text-[#1E40AF]">
          Locked — sold
        </div>
        <div className="text-[12px] text-[#1E3A8A] mt-0.5">
          The estimate is locked. Use change orders to modify scope, lines,
          or pricing — open a subproject and click <b>CO</b> on any line row.
        </div>
      </div>
    </div>
  )
}

function ShopRateNotConfiguredBanner() {
  return (
    <div className="px-8 pt-4">
      <div className="max-w-[1240px] mx-auto px-4 py-3 bg-[#FFFBEB] border border-[#FDE68A] rounded-xl flex items-center justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-[#92400E]">
            Shop rate not configured
          </div>
          <div className="text-[12px] text-[#78350F] mt-0.5">
            Labor and install costs render as $0 until you finish the shop
            rate walkthrough or set a rate manually in Settings.
          </div>
        </div>
        <Link
          href="/settings"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold text-white bg-[#D97706] rounded-md hover:bg-[#B45309] transition-colors"
        >
          Open settings →
        </Link>
      </div>
    </div>
  )
}

// ── Stage-aware layer components ──

interface AttentionItem {
  text: string
  /** Optional CTA rendered on the right side of the banner. */
  cta?: { label: string; href: string }
}

function AttentionStrip({
  projectId,
  stage,
  cards,
  milestones,
  subStatusMap,
  readyForProduction,
  onStartProduction,
  starting,
}: {
  projectId: string
  stage: ProjectStage
  cards: SubCardData[]
  milestones: ProjectMilestone[]
  /** subproject_approval_status rows keyed by subproject_id — the
   *  authoritative readiness signal for the post-sold banner. Empty
   *  when not yet loaded; the banner falls back to a pending message
   *  until the first load completes. */
  subStatusMap: Record<string, SubprojectStatus>
  /** Derived readiness gate (every sub approved AND the deposit in). When
   *  true on a sold project, the green Ready banner + Start button shows. */
  readyForProduction: boolean
  onStartProduction: () => void
  starting: boolean
}) {
  // Per-stage issues that need attention. Short, actionable strings,
  // each optionally with a CTA on the right.
  const items: AttentionItem[] = []
  const cover = coverStageOf(stage)

  // Ready for production: green banner + Start button, overriding the amber
  // needs-attention treatment. readyForProduction already requires every sub
  // approved AND the deposit received, so this only fires on a sold project.
  if (cover === 'sold' && readyForProduction) {
    return (
      <div className="px-8 py-2.5 bg-[#ECFDF5] border-b border-[#A7F3D0]">
        <div className="max-w-[1240px] mx-auto flex items-center gap-3 flex-wrap text-sm">
          <CheckCircle2 className="w-4 h-4 text-[#059669]" />
          <span className="text-[12px] font-semibold uppercase tracking-wider text-[#065F46]">
            Ready for production
          </span>
          <div className="flex-1 min-w-0 text-[12px] text-[#065F46]">
            All approvals complete · deposit received
          </div>
          <button
            onClick={onStartProduction}
            disabled={starting}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold text-white bg-[#059669] rounded-md hover:bg-[#047857] disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex-shrink-0"
          >
            {starting ? 'Starting…' : 'Start production'}
          </button>
        </div>
      </div>
    )
  }

  if (cover === 'bidding') {
    const emptySubs = cards.filter((c) => c.lineCount === 0).length
    if (emptySubs > 0) {
      items.push({
        text: `${emptySubs} subproject${emptySubs === 1 ? '' : 's'} ${
          emptySubs === 1 ? 'has' : 'have'
        } no lines yet`,
      })
    }
    const pct = milestones.reduce((s, m) => s + (m.pct || 0), 0)
    if (milestones.length > 0 && Math.abs(pct - 100) > 0.01) {
      items.push({
        text: `Milestones total ${pct.toFixed(0)}% — should sum to 100% before sold`,
      })
    }
  } else if (cover === 'sold') {
    // Item 1: read live readiness from subproject_approval_status. Banner
    // shows "approvals pending" only when at least one sub isn't ready;
    // suppresses entirely when every sub reads ready_for_scheduling.
    const subIds = cards.map((c) => c.sub.id)
    const statuses = subIds.map((id) => subStatusMap[id]).filter(Boolean)
    const ready = statuses.filter((s) => s.ready_for_scheduling).length
    const total = subIds.length
    if (total > 0 && statuses.length === total && ready === total) {
      // Every sub is approved but the gate isn't green (readyForProduction
      // was false above) → the deposit is the only thing left.
      items.push({
        text: 'All approvals complete · awaiting deposit before production can start',
      })
    } else {
      const remaining = Math.max(0, total - ready)
      items.push({
        text: `Pre-production approvals pending · ${ready} of ${total} subproject${
          total === 1 ? '' : 's'
        } ready · ${remaining} blocked on specs or drawings`,
        cta: {
          label: 'Open pre-production',
          href: `/projects/${projectId}/pre-production`,
        },
      })
    }
  } else if (cover === 'production') {
    items.push({
      text: 'Log time against this project from /time — shop hours feed the actual vs. estimate rollup',
    })
  } else if (cover === 'installed') {
    items.push({
      text: 'Final invoice + punchout — complete when all milestones are received and no open clock-ins',
    })
  }

  if (items.length === 0) return null
  return (
    <div className="px-8 py-2.5 bg-[#FFFBEB] border-b border-[#FDE68A]">
      <div className="max-w-[1240px] mx-auto flex items-center gap-3 flex-wrap text-sm">
        <AlertCircle className="w-4 h-4 text-[#D97706]" />
        <span className="text-[12px] font-semibold uppercase tracking-wider text-[#92400E]">
          Needs attention
        </span>
        <div className="flex gap-5 flex-wrap text-[#78350F] flex-1 min-w-0">
          {items.map((it, i) => (
            <span key={i}>{it.text}</span>
          ))}
        </div>
        {/* CTA from the first item that carries one. Items with their
            own CTA are rare (today: only the post-sold approvals
            banner), so a single right-side button keeps the layout
            tight. */}
        {(() => {
          const cta = items.find((it) => it.cta)?.cta
          if (!cta) return null
          return (
            <Link
              href={cta.href}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold text-white bg-[#D97706] rounded-md hover:bg-[#B45309] transition-colors flex-shrink-0"
            >
              {cta.label} →
            </Link>
          )
        })()}
      </div>
    </div>
  )
}

/** The project's margin lock (121), if the row carries one. */
function lockedOf(p: unknown): LockedMargins | null {
  return ((p as { locked_margins?: LockedMargins | null } | null)?.locked_margins) || null
}
