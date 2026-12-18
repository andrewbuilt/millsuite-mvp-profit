// ============================================================================
// lib/bill-split.ts — one dropped bill, its lines spread over jobs (pure)
// ============================================================================
// Andrew, 2026-12-18: drop each vendor bill ONCE — pick a job per line, delete
// a line, or split a line between jobs — so each job shows only what it used.
//
// ⛔ HOW IT SAVES: one `invoices` row PER JOB, each with its own lines and its
// share of the tax/freight. Every reader of material spend (P&L, outcome,
// /reports, /pm Watch, shop report, weekly snapshot) sums whole bills by
// project_id, so they all stay right with no migration and no change.
//
//   · Tax, freight, fees = grand total − the lines. Spread by each line's
//     dollars ("+ tax split by line"), so a job pays tax on what it bought.
//   · A deleted line is not saved anywhere — its dollars AND its tax share
//     leave the bill (e.g. shop stock nobody should carry).
//   · A split piece is a share of the line's QUANTITY; its dollars are that
//     share of the line's printed total (not qty × price — a discounted line
//     still adds up to what the vendor charged).
//   · Cents: every job's amount is rounded, and the job with the most dollars
//     takes the rounding, so the saved bills add up to the bill exactly.
// ============================================================================

export interface ParsedLine {
  description: string
  quantity: number
  unit_price: number
  total: number
}

/** One row on screen: a whole line, or one piece of a split line. */
export interface Piece {
  key: string
  /** Index of the parsed line this came from. */
  line: number
  /** First piece of its line (the row the split / delete buttons sit on). */
  head: boolean
  qty: number
  projectId: string
}

const r2 = (n: number) => Math.round(n * 100) / 100
const rq = (n: number) => Math.round(n * 1000) / 1000
let seq = 0
const nextKey = () => `p${++seq}`

export function startPieces(lines: ParsedLine[], projectId: string): Piece[] {
  return lines.map((l, i) => ({ key: nextKey(), line: i, head: true, qty: Number(l.quantity) || 0, projectId }))
}

/** A piece's dollars before tax: its share of the line's printed total. */
export function pieceTotal(p: Piece, lines: ParsedLine[]): number {
  const l = lines[p.line]
  const q = Number(l.quantity) || 0
  if (q <= 0) return p.head ? Number(l.total) || 0 : 0
  return ((Number(l.total) || 0) * p.qty) / q
}

/** Split a line: a new piece takes half of what the head has (or 1 when it
 *  has more than 1 whole unit), going to the next job you pick. */
export function splitLine(pieces: Piece[], line: number, projectId = ''): Piece[] {
  const head = pieces.find((p) => p.line === line && p.head)
  if (!head || head.qty <= 0) return pieces
  const give = head.qty >= 2 ? Math.floor(head.qty / 2) : rq(head.qty / 2)
  const out = pieces.map((p) => (p === head ? { ...p, qty: rq(p.qty - give) } : p))
  const last = out.map((p) => p.line).lastIndexOf(line)
  out.splice(last + 1, 0, { key: nextKey(), line, head: false, qty: give, projectId })
  return out
}

/** Change one piece's quantity; the line's total quantity never changes —
 *  the difference comes from (or goes back to) the head, or for the head, the
 *  last piece. Clamped so nothing goes below zero. */
export function setPieceQty(pieces: Piece[], key: string, raw: number): Piece[] {
  const me = pieces.find((p) => p.key === key)
  if (!me) return pieces
  const sibs = pieces.filter((p) => p.line === me.line)
  if (sibs.length < 2) return pieces
  const other = me.head ? sibs[sibs.length - 1] : sibs.find((p) => p.head)!
  const pool = rq(me.qty + other.qty)
  const want = rq(Math.min(pool, Math.max(0, Number.isFinite(raw) ? raw : 0)))
  return pieces.map((p) => (p.key === me.key ? { ...p, qty: want } : p.key === other.key ? { ...p, qty: rq(pool - want) } : p))
}

/** Delete a row. The head row = the whole line (every piece). A split piece
 *  gives its quantity back to the head. */
export function removePiece(pieces: Piece[], key: string): Piece[] {
  const me = pieces.find((p) => p.key === key)
  if (!me) return pieces
  if (me.head) return pieces.filter((p) => p.line !== me.line)
  return pieces.filter((p) => p.key !== key).map((p) => (p.line === me.line && p.head ? { ...p, qty: rq(p.qty + me.qty) } : p))
}

export interface JobBill {
  projectId: string
  /** What this job's bill saves as — its lines plus its share of the extras. */
  amount: number
  lines: Array<{ description: string; quantity: number; unit_price: number; total: number }>
}

export interface Allocation {
  jobs: JobBill[]
  /** Grand total − the lines (tax, freight, fees). Can be negative (a discount). */
  extras: number
  /** Dollars left off — deleted lines and their share of the extras. */
  dropped: number
  /** Rows with no job picked yet. */
  unassigned: number
}

export function allocate(lines: ParsedLine[], pieces: Piece[], grandTotal: number): Allocation {
  const lineSum = lines.reduce((s, l) => s + (Number(l.total) || 0), 0)
  const grand = Number(grandTotal) || 0
  const extras = r2(grand - lineSum)
  const rate = lineSum > 0 ? extras / lineSum : 0
  const unassigned = pieces.filter((p) => !p.projectId && p.qty > 0).length

  const byJob = new Map<string, JobBill & { raw: number }>()
  for (const p of pieces) {
    if (!p.projectId || p.qty <= 0) continue
    const t = pieceTotal(p, lines)
    const l = lines[p.line]
    const j = byJob.get(p.projectId) || { projectId: p.projectId, amount: 0, raw: 0, lines: [] }
    j.raw += t * (1 + rate)
    j.lines.push({ description: l.description, quantity: p.qty, unit_price: Number(l.unit_price) || 0, total: r2(t) })
    byJob.set(p.projectId, j)
  }
  const jobs = [...byJob.values()]
  // No line prices to go on (a bill parsed with no lines) → nothing to spread.
  const keptRaw = jobs.reduce((s, j) => s + j.raw, 0)
  const keptTotal = r2(keptRaw)
  for (const j of jobs) j.amount = r2(j.raw)
  if (jobs.length) {
    const drift = r2(keptTotal - jobs.reduce((s, j) => s + j.amount, 0))
    const big = jobs.reduce((a, b) => (b.raw > a.raw ? b : a))
    big.amount = r2(big.amount + drift)
  }
  return {
    jobs: jobs.map(({ raw: _raw, ...j }) => j),
    extras,
    dropped: unassigned ? 0 : r2(grand - keptTotal),
    unassigned,
  }
}
