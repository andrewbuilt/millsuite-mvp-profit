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
//   · Every row's dollars = its qty × the unit price (Andrew 12-18: "set how
//     many go to each job and have the total update from the unit price").
//     A line with no unit price falls back to its share of the printed total.
//   · Quantity: a whole line's qty is editable (fewer = the rest is left off,
//     like a deleted line). Split pieces SHARE their line's qty — changing one
//     takes from / gives back to the others, so a line never goes over what
//     was billed.
//   · Extras = grand total − each line at its BILLED qty × price, so a
//     discount the vendor took off a line rides along like tax does, and an
//     untouched bill always saves to the grand total.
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

/** A line's dollars at its billed qty — what the extras are measured against. */
export function lineBasis(l: ParsedLine): number {
  const q = Number(l.quantity) || 0
  const u = Number(l.unit_price) || 0
  return u > 0 && q > 0 ? q * u : Number(l.total) || 0
}

/** A row's dollars before tax: qty × unit price (or, with no unit price, its
 *  share of the printed total). */
export function pieceTotal(p: Piece, lines: ParsedLine[]): number {
  const l = lines[p.line]
  const u = Number(l.unit_price) || 0
  if (u > 0) return p.qty * u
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

/** Change one row's quantity. A whole line: set freely (not below zero).
 *  A split piece: the line's quantity stays put — the difference comes from
 *  (or goes back to) the head, or for the head, the last piece. */
export function setPieceQty(pieces: Piece[], key: string, raw: number): Piece[] {
  const me = pieces.find((p) => p.key === key)
  if (!me) return pieces
  const sibs = pieces.filter((p) => p.line === me.line)
  if (sibs.length < 2) {
    const q = rq(Math.max(0, Number.isFinite(raw) ? raw : 0))
    return pieces.map((p) => (p.key === key ? { ...p, qty: q } : p))
  }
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
  /** Dollars left off — deleted lines, quantity taken off, and their share of
   *  the extras. Negative = saving MORE than the bill (a qty raised past it). */
  dropped: number
  /** Rows with no job picked yet. */
  unassigned: number
}

export function allocate(lines: ParsedLine[], pieces: Piece[], grandTotal: number): Allocation {
  const lineSum = lines.reduce((s, l) => s + lineBasis(l), 0)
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
