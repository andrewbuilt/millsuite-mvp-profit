'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/lib/auth-context'
import { createExpense, deleteExpense, listProjectExpenses, findLikelyDuplicates, type ProjectExpense } from '@/lib/project-expenses'
import { allocate, pieceTotal, removePiece, setPieceQty, splitLine, startPieces, type Piece } from '@/lib/bill-split'
import { Upload, Loader2, Check, AlertCircle, Trash2, CornerDownRight } from 'lucide-react'

// ============================================================================
// The vendor-invoice dropzone. Reads a bill (/api/parse-invoice), asks WHICH
// PROJECT, and saves it to the project's material-spend ledger (`invoices`,
// migration 124) through lib/project-expenses — the same ledger the project
// P&L panel's Material line sums. Two mounts:
//   · /pm Quick upload — no project yet, so it asks
//   · the project page's Material modal — `projectId` given, the picker hides
// A likely duplicate (same vendor + amount, dates within a week) WARNS before
// saving; it never blocks.
//
// Per-line jobs (2026-12-18): each line picks its job, can be deleted, or split
// between jobs; the bill saves as one bill PER JOB with its share of the tax —
// see lib/bill-split for the money rules.
// ============================================================================

// ── Types ──

interface LineItem {
  description: string
  quantity: number
  unit_price: number
  total: number
}

interface ParsedInvoice {
  vendor_name: string
  invoice_number: string
  invoice_date: string
  line_items: LineItem[]
  total_amount: number
}

interface Project {
  id: string
  name: string
}

interface Subproject {
  id: string
  name: string
  project_id: string
}

// ── Helpers ──

function fmtMoney(n: number) {
  return `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

// ── Component ──

export default function InvoiceParser({
  projectId: fixedProjectId,
  onSaved,
}: {
  /** Mounted inside one project's Material modal — no project picker. */
  projectId?: string
  onSaved?: () => void
} = {}) {
  const { user, org } = useAuth()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [dragging, setDragging] = useState(false)
  const [parsing, setParsing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [parsed, setParsed] = useState<ParsedInvoice | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)

  const [projects, setProjects] = useState<Project[]>([])
  const [subprojects, setSubprojects] = useState<Subproject[]>([])
  const [selectedProjectId, setSelectedProjectId] = useState('')
  const [selectedSubprojectId, setSelectedSubprojectId] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  /** Likely duplicates found on the first Save press; a second press saves. */
  const [dupes, setDupes] = useState<ProjectExpense[] | null>(null)
  /** The bill's rows: whole lines and split pieces, each with its job. */
  const [pieces, setPieces] = useState<Piece[]>([])
  const [savedJobs, setSavedJobs] = useState(0)

  useEffect(() => {
    if (fixedProjectId) setSelectedProjectId(fixedProjectId)
  }, [fixedProjectId])

  // Load projects on mount
  useEffect(() => {
    if (!org?.id) return
    supabase
      .from('projects')
      .select('id, name')
      .eq('org_id', org.id)
      .in('stage', ['new_lead', 'fifty_fifty', 'ninety_percent', 'sold', 'production', 'installed'])
      .order('name')
      .then(({ data }) => setProjects(data || []))
  }, [org?.id])

  // Load subprojects when project changes
  useEffect(() => {
    if (!selectedProjectId) {
      setSubprojects([])
      setSelectedSubprojectId('')
      return
    }
    supabase
      .from('subprojects')
      .select('id, name, project_id')
      .eq('project_id', selectedProjectId)
      .order('sort_order')
      .then(({ data }) => setSubprojects(data || []))
  }, [selectedProjectId])

  // ── File Handling ──

  const handleFile = useCallback(async (file: File) => {
    const allowed = ['application/pdf', 'image/jpeg', 'image/png']
    if (!allowed.includes(file.type)) {
      setError('Please upload a PDF, JPG, or PNG file.')
      return
    }

    setError(null)
    setParsed(null)
    setSaved(false)
    setFileName(file.name)

    // Convert to base64 and send to parse-invoice API
    setParsing(true)
    const reader = new FileReader()
    reader.onload = async () => {
      const base64 = (reader.result as string).split(',')[1]
      try {
        // The route now gates on the caller's session (H1) — ship the access token.
        const { data: sessionData } = await supabase.auth.getSession()
        const accessToken = sessionData.session?.access_token
        const res = await fetch('/api/parse-invoice', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          },
          body: JSON.stringify({
            base64_content: base64,
            mime_type: file.type,
          }),
        })

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}))
          throw new Error(errData.error || 'Failed to parse invoice')
        }

        const data: ParsedInvoice = await res.json()
        const toNum = (v: unknown) => parseFloat(String(v ?? '').replace(/[$,]/g, '')) || 0
        data.total_amount = toNum(data.total_amount)
        data.line_items = (data.line_items || []).map((li) => ({
          description: li.description || '',
          quantity: toNum(li.quantity),
          unit_price: toNum(li.unit_price),
          total: toNum(li.total),
        }))
        setParsed(data)
        setPieces(startPieces(data.line_items, fixedProjectId || ''))
      } catch (err: any) {
        setError(err.message || 'Failed to parse invoice')
      } finally {
        setParsing(false)
      }
    }
    reader.readAsDataURL(file)
  }, [org?.id, fixedProjectId])

  function onDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files[0]
    if (file) handleFile(file)
  }

  function onFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (file) handleFile(file)
    e.target.value = ''
  }

  // ── Save to DB ──

  const lines = parsed?.line_items || []
  const byLine = lines.length > 0
  const alloc = parsed && byLine ? allocate(lines, pieces, parsed.total_amount) : null
  /** Where the subproject applies: this project in the modal, or the job the
   *  "All lines" picker set on /pm. */
  const subTarget = fixedProjectId || selectedProjectId
  const projectName = (id: string) => (id === fixedProjectId ? 'This project' : projects.find((p) => p.id === id)?.name || 'Another job')
  const realName = (id: string) => projects.find((p) => p.id === id)?.name || (id === fixedProjectId ? 'this project' : 'another job')
  const canSave = !!parsed && !saving && (byLine ? !!alloc && alloc.unassigned === 0 && alloc.jobs.length > 0 : !!selectedProjectId)

  function setAll(id: string) {
    setSelectedProjectId(id)
    setSelectedSubprojectId('')
    setDupes(null)
    if (id) setPieces((ps) => ps.map((p) => ({ ...p, projectId: id })))
  }
  function edit(next: Piece[]) {
    setPieces(next)
    setDupes(null)
  }

  async function saveInvoice() {
    if (!parsed || !org?.id || !canSave) return
    setSaving(true)
    setError(null)

    // What goes where: per job from the lines, or (no lines parsed) the whole bill.
    const jobs = alloc
      ? alloc.jobs
      : [{ projectId: selectedProjectId, amount: parsed.total_amount, lines: [] as NonNullable<typeof alloc>['jobs'][number]['lines'] }]
    const made: string[] = []
    try {
      // Duplicate check on the FIRST press only, per job — the warning names
      // what it matched; pressing Save again means "yes, it's a different bill".
      if (dupes === null) {
        const hits: ProjectExpense[] = []
        for (const j of jobs) {
          const existing = await listProjectExpenses(j.projectId)
          hits.push(...findLikelyDuplicates(existing, { vendor_name: parsed.vendor_name || '', amount: j.amount, invoice_date: parsed.invoice_date || null }))
        }
        if (hits.length > 0) {
          setDupes(hits)
          return
        }
      }

      for (const j of jobs) {
        const others = jobs.filter((o) => o.projectId !== j.projectId).map((o) => realName(o.projectId))
        made.push(await createExpense({
          orgId: org.id,
          projectId: j.projectId,
          subprojectId: j.projectId === subTarget ? selectedSubprojectId || null : null,
          vendorName: parsed.vendor_name || 'Unknown vendor',
          invoiceNumber: parsed.invoice_number || null,
          invoiceDate: parsed.invoice_date || null,
          amount: j.amount,
          note: others.length ? `Split with ${others.join(', ')}` : null,
          source: 'parsed',
          userId: user?.id ?? null,
          lineItems: j.lines,
        }))
      }

      setSaved(true)
      setSavedJobs(jobs.length)
      setDupes(null)
      onSaved?.()
    } catch (err: any) {
      // ⛔ All or nothing: a bill half-saved across jobs is worse than none.
      for (const id of made) await deleteExpense(id).catch(() => {})
      setError(`Save failed — nothing was saved: ${err.message}`)
    } finally {
      setSaving(false)
    }
  }

  // ── Reset ──

  function reset() {
    setParsed(null)
    setFileName(null)
    setError(null)
    setSaved(false)
    setDupes(null)
    setSelectedProjectId(fixedProjectId || '')
    setSelectedSubprojectId('')
    setPieces([])
    setSavedJobs(0)
  }

  // ── Render ──

  const isProcessing = parsing

  return (
    <div className="space-y-4">
      {/* Drop Zone */}
      {!parsed && !isProcessing && (
        <div
          onDragOver={e => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors ${
            dragging
              ? 'border-[#2563EB] bg-[#EFF6FF]'
              : 'border-[#D1D5DB] hover:border-[#9CA3AF] hover:bg-[#F9FAFB]'
          }`}
        >
          <Upload className="w-8 h-8 text-[#9CA3AF] mx-auto mb-2" />
          <p className="text-sm font-medium text-[#6B7280]">
            Drop a vendor invoice or click to upload
          </p>
          <p className="text-xs text-[#9CA3AF] mt-1">PDF, JPG, or PNG</p>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.jpg,.jpeg,.png"
            onChange={onFileSelect}
            className="hidden"
          />
        </div>
      )}

      {/* Processing State */}
      {isProcessing && (
        <div className="border border-[#E5E7EB] rounded-xl p-8 text-center">
          <Loader2 className="w-8 h-8 text-[#2563EB] mx-auto mb-2 animate-spin" />
          <p className="text-sm font-medium text-[#6B7280]">
            Extracting invoice data with AI...
          </p>
          {fileName && <p className="text-xs text-[#9CA3AF] mt-1">{fileName}</p>}
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="flex items-start gap-2 p-3 bg-[#FEF2F2] border border-[#FECACA] rounded-xl">
          <AlertCircle className="w-4 h-4 text-[#DC2626] flex-shrink-0 mt-0.5" />
          <p className="text-sm text-[#DC2626]">{error}</p>
        </div>
      )}

      {/* Parsed Results */}
      {parsed && !saved && (
        <div className="space-y-4">
          {/* Header Info */}
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="text-[10px] font-semibold text-[#9CA3AF] uppercase tracking-wider">Vendor</label>
              <div className="text-sm font-medium mt-0.5">{parsed.vendor_name || '—'}</div>
            </div>
            <div>
              <label className="text-[10px] font-semibold text-[#9CA3AF] uppercase tracking-wider">Invoice #</label>
              <div className="text-sm font-mono mt-0.5">{parsed.invoice_number || '—'}</div>
            </div>
            <div>
              <label className="text-[10px] font-semibold text-[#9CA3AF] uppercase tracking-wider">Date</label>
              <div className="text-sm font-mono mt-0.5">{parsed.invoice_date || '—'}</div>
            </div>
          </div>

          {/* Line Items — a job per line; delete; split between jobs */}
          {byLine && (
            <div className="overflow-x-auto border border-[#E5E7EB] rounded-xl">
              <table className="w-full text-sm min-w-[720px]">
                <thead>
                  <tr className="bg-[#F9FAFB] border-b border-[#E5E7EB] text-[10px] font-semibold text-[#9CA3AF] uppercase tracking-wider">
                    <th className="text-left px-4 py-2">Description</th>
                    <th className="text-right px-2 py-2 w-[84px]">Qty</th>
                    <th className="text-right px-2 py-2">Unit price</th>
                    <th className="text-left px-3 py-2 w-[190px]">Job</th>
                    <th className="text-right px-3 py-2">Total</th>
                    <th className="w-[72px]" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3F4F6]">
                  {pieces.map((p) => {
                    const li = lines[p.line]
                    return (
                      <tr key={p.key} className={p.head ? '' : 'bg-[#F8FAFF]'}>
                        <td className="px-4 py-2 text-[#111]">
                          {p.head ? li.description : (
                            <span className="inline-flex items-start gap-1.5 pl-3 text-[#374151]">
                              <CornerDownRight className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-[#2563EB]" />
                              {li.description}
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-2 text-right">
                          <QtyInput value={p.qty} onChange={(q) => edit(setPieceQty(pieces, p.key, q))} />
                        </td>
                        <td className="px-2 py-2 text-right font-mono tabular-nums text-[#6B7280]">{fmtMoney(li.unit_price)}</td>
                        <td className="px-3 py-2">
                          <select
                            aria-label="Job"
                            value={p.projectId}
                            onChange={(e) => edit(pieces.map((x) => (x.key === p.key ? { ...x, projectId: e.target.value } : x)))}
                            className={`w-full text-[13px] bg-white border rounded-md px-2 py-1 outline-none focus:border-[#2563EB] ${p.projectId ? 'border-[#E5E7EB]' : 'border-[#F59E0B]'}`}
                          >
                            {!p.projectId && <option value="">Pick a job…</option>}
                            {fixedProjectId && <option value={fixedProjectId}>This project</option>}
                            {projects.filter((x) => x.id !== fixedProjectId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                          </select>
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-medium">{fmtMoney(pieceTotal(p, lines))}</td>
                        <td className="pr-3 py-2 text-right whitespace-nowrap">
                          {p.head && (
                            <button
                              onClick={() => edit(splitLine(pieces, p.line))}
                              disabled={p.qty <= 0}
                              title="Split this line between jobs"
                              aria-label="Split between jobs"
                              className="p-1 text-[#9CA3AF] hover:text-[#2563EB] disabled:opacity-40"
                            >
                              <CornerDownRight className="w-4 h-4" />
                            </button>
                          )}
                          <button
                            onClick={() => edit(removePiece(pieces, p.key))}
                            title={p.head ? 'Delete this line — it won’t be saved to any job' : 'Remove this piece — its quantity goes back to the line above'}
                            aria-label={p.head ? 'Delete line' : 'Remove piece'}
                            className="p-1 text-[#9CA3AF] hover:text-[#DC2626]"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                  {pieces.length === 0 && (
                    <tr><td colSpan={6} className="px-4 py-4 text-center text-[13px] text-[#9CA3AF]">Every line is deleted — nothing to save.</td></tr>
                  )}
                </tbody>
                <tfoot>
                  <tr className="border-t border-[#E5E7EB] bg-[#F9FAFB]">
                    <td colSpan={4} className="px-4 py-2 text-right text-xs font-semibold text-[#6B7280] uppercase">Grand total</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-[#111]">{fmtMoney(parsed.total_amount)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {/* Where it saves */}
          {alloc && alloc.jobs.length > 0 && (
            <div data-testid="saves-to" className="flex items-center gap-2 flex-wrap text-[12.5px]">
              <span className="text-[10px] font-semibold text-[#9CA3AF] uppercase tracking-wider mr-1">Saves to</span>
              {alloc.jobs.map((j) => (
                <span key={j.projectId} className="px-2.5 py-1 rounded-lg border border-[#E5E7EB] bg-white">
                  {projectName(j.projectId)} <span className="font-mono tabular-nums font-semibold">{fmtMoney(j.amount)}</span>
                </span>
              ))}
              {(() => {
                // Only the tax/fees that ride on the lines being saved.
                const kept = alloc.jobs.reduce((s, j) => s + j.amount - j.lines.reduce((t, l) => t + l.total, 0), 0)
                return Math.abs(kept) >= 0.01 ? (
                  <span className="text-[#9CA3AF]">incl. {fmtMoney(Math.abs(kept))} {kept < 0 ? 'discount' : 'tax and fees'}, split by line</span>
                ) : null
              })()}
              {alloc.dropped >= 0.01 && (
                <span className="text-[#92400E]">· {fmtMoney(alloc.dropped)} left off, not saved</span>
              )}
              {alloc.dropped <= -0.01 && (
                <span className="text-[#B91C1C]">· {fmtMoney(-alloc.dropped)} more than the bill — check the quantities</span>
              )}
            </div>
          )}
          {alloc && alloc.unassigned > 0 && (
            <div className="text-[12.5px] text-[#92400E]">Pick a job for {alloc.unassigned === 1 ? 'the last line' : `${alloc.unassigned} lines`} to save.</div>
          )}

          {/* /pm: one picker sets every line (lines can still differ after). */}
          <div className="grid grid-cols-2 gap-3">
            {!fixedProjectId && (
            <div>
              <label htmlFor="bill-all-lines" className="text-[10px] font-semibold text-[#9CA3AF] uppercase tracking-wider">{byLine ? 'All lines to' : 'Assign to Project *'}</label>
              <select
                id="bill-all-lines"
                value={selectedProjectId}
                onChange={e => setAll(e.target.value)}
                className="mt-1 w-full text-sm bg-white border border-[#E5E7EB] rounded-lg px-3 py-2 outline-none focus:border-[#2563EB] focus:ring-1 focus:ring-[#2563EB]"
              >
                <option value="">Select project...</option>
                {projects.map(p => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
            )}
            <div>
              <label className="text-[10px] font-semibold text-[#9CA3AF] uppercase tracking-wider">
                Subproject (optional){fixedProjectId && alloc && alloc.jobs.some((j) => j.projectId !== fixedProjectId) ? ' · this project’s lines' : ''}
              </label>
              <select
                value={selectedSubprojectId}
                onChange={e => setSelectedSubprojectId(e.target.value)}
                disabled={!selectedProjectId || subprojects.length === 0}
                className="mt-1 w-full text-sm bg-white border border-[#E5E7EB] rounded-lg px-3 py-2 outline-none focus:border-[#2563EB] focus:ring-1 focus:ring-[#2563EB] disabled:opacity-50 disabled:bg-[#F9FAFB]"
              >
                <option value="">None</option>
                {subprojects.map(s => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
          </div>

          {dupes && dupes.length > 0 && (
            <div className="flex items-start gap-2 p-3 bg-[#FFFBEB] border border-[#FDE68A] rounded-xl text-[12.5px] text-[#92400E]">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <div>
                This looks like a bill already on {alloc && alloc.jobs.length > 1 ? 'one of these jobs' : 'this project'}:{' '}
                {dupes
                  .slice(0, 2)
                  .map((d) => `${d.vendor_name} ${fmtMoney(d.amount)}${d.invoice_date ? ` (${d.invoice_date})` : ''}`)
                  .join(' · ')}
                . Save again if it’s a different bill.
              </div>
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center gap-2 pt-1">
            <button
              onClick={saveInvoice}
              disabled={!canSave}
              className="px-5 py-2.5 bg-[#2563EB] text-white text-sm font-medium rounded-xl hover:bg-[#1D4ED8] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? 'Saving...' : dupes && dupes.length > 0 ? 'Save anyway' : 'Save Invoice'}
            </button>
            <button
              onClick={reset}
              className="px-4 py-2.5 text-sm text-[#6B7280] hover:text-[#111] transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Success */}
      {saved && (
        <div className="border border-[#BBF7D0] bg-[#F0FDF4] rounded-xl p-6 text-center">
          <Check className="w-8 h-8 text-[#059669] mx-auto mb-2" />
          <p className="text-sm font-medium text-[#059669]">{savedJobs > 1 ? `Saved to ${savedJobs} jobs` : 'Invoice saved'}</p>
          <p className="text-xs text-[#6B7280] mt-1">
            {parsed?.vendor_name} — {fmtMoney(parsed?.total_amount || 0)}
          </p>
          <button
            onClick={reset}
            className="mt-3 text-sm text-[#2563EB] hover:underline"
          >
            Upload another
          </button>
        </div>
      )}
    </div>
  )
}

/** A quantity box you can type in freely ("0.", "" while retyping) — it only
 *  reports numbers, and follows the row when another row changes it. */
function QtyInput({ value, onChange }: { value: number; onChange: (q: number) => void }) {
  const [text, setText] = useState(String(value))
  const [focused, setFocused] = useState(false)
  /** A click's mouseup would undo the select-all that focus just did. */
  const justFocused = useRef(false)
  useEffect(() => {
    if (!focused || parseFloat(text) !== value) setText(String(value))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  return (
    <input
      inputMode="decimal"
      aria-label="Quantity"
      value={text}
      onFocus={(e) => { setFocused(true); justFocused.current = true; e.target.select() }}
      onMouseUp={(e) => { if (justFocused.current) e.preventDefault(); justFocused.current = false }}
      onBlur={() => { setFocused(false); setText(String(value)) }}
      onChange={(e) => {
        const t = e.target.value.replace(/[^0-9.]/g, '')
        setText(t)
        const n = parseFloat(t)
        if (Number.isFinite(n)) onChange(n)
      }}
      className="w-[68px] text-right font-mono tabular-nums bg-white border border-[#E5E7EB] rounded-md px-2 py-1 outline-none focus:border-[#2563EB]"
    />
  )
}
