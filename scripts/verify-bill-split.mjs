// ============================================================================
// verify-bill-split.mjs — one bill, lines spread over jobs (2026-12-18)
// Run: npx tsx scripts/verify-bill-split.mjs     (pure + static)
// Numbers are Andrew's Dixie Plywood mockup: 20 × $108 liner + 1 × $62 veneer,
// grand total $2,388.65 (so $166.65 of tax/freight on $2,222 of lines).
// ============================================================================
import fs from 'fs'
import { startPieces, splitLine, setPieceQty, removePiece, allocate, pieceTotal } from '../lib/bill-split.ts'
let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m) } else { fail++; console.log('  ✗', m) } }
const LINES = [
  { description: '01114 18MM 4X8 IMPORT CABINET LINER BLACK 2S', quantity: 20, unit_price: 108, total: 2160 },
  { description: '21905 4X8 WHITE OAK VENEER WOW', quantity: 1, unit_price: 62, total: 62 },
]
const GRAND = 2388.65
const sum = (a) => Math.round(a.jobs.reduce((s, j) => s + j.amount, 0) * 100) / 100
const amt = (a, id) => a.jobs.find((j) => j.projectId === id)?.amount

console.log('Nothing changed = the whole bill on this job')
let P = startPieces(LINES, 'this')
let A = allocate(LINES, P, GRAND)
ok(A.jobs.length === 1 && amt(A, 'this') === 2388.65 && A.dropped === 0, `one bill, $2,388.65 (got ${amt(A, 'this')})`)
ok(A.extras === 166.65, 'tax/freight = $166.65')

console.log('The mockup: 12 here, 8 to JW Marriott, veneer to Bonzer')
P = splitLine(P, 0, 'jw')
ok(P.length === 3 && P[1].line === 0 && !P[1].head && P[0].qty === 10 && P[1].qty === 10, 'split puts the new piece under its line, half each')
P = setPieceQty(P, P[1].key, 8)
ok(P[0].qty === 12 && P[1].qty === 8, 'piece set to 8 → head keeps 12 (line still 20)')
ok(pieceTotal(P[0], LINES) === 1296 && pieceTotal(P[1], LINES) === 864, '$1,296 + $864, as in the mockup')
P = P.map((p) => (p.line === 1 ? { ...p, projectId: 'bonzer' } : p))
A = allocate(LINES, P, GRAND)
ok(sum(A) === GRAND, `three bills add up to the bill exactly (${sum(A)})`)
ok(amt(A, 'this') === 1393.2 && amt(A, 'jw') === 928.8 && amt(A, 'bonzer') === 66.65, `tax by line: ${amt(A, 'this')} / ${amt(A, 'jw')} / ${amt(A, 'bonzer')}`)
ok(A.jobs.find((j) => j.projectId === 'jw').lines[0].quantity === 8, "JW's bill carries its own line, qty 8")

console.log('Delete')
let D = removePiece(P, P[1].key)
ok(D.length === 2 && D[0].qty === 20, 'deleting a split piece gives its qty back to the line')
D = removePiece(P, P[2].key)
A = allocate(LINES, D, GRAND)
ok(!A.jobs.some((j) => j.projectId === 'bonzer') && A.dropped === 66.65 && Math.round((sum(A) + A.dropped) * 100) / 100 === GRAND, `deleting the veneer drops it and its tax ($${A.dropped})`)
D = removePiece(P, P[0].key)
ok(D.length === 1 && D[0].line === 1, 'deleting the top row of a split line deletes the whole line')

console.log('Qty on every row, total = qty × unit price')
let Q = setPieceQty(startPieces(LINES, 'this'), startPieces(LINES, 'this')[0].key, 18)
Q = startPieces(LINES, 'this'); Q = setPieceQty(Q, Q[0].key, 18)
ok(Q[0].qty === 18 && pieceTotal(Q[0], LINES) === 1944, 'a whole line edits freely: 18 × $108 = $1,944')
A = allocate(LINES, Q, GRAND)
ok(A.dropped === 232.2 && Math.round((sum(A) + A.dropped) * 100) / 100 === GRAND, `the 2 sheets taken off leave with their tax ($${A.dropped})`)
Q = splitLine(Q, 0, 'jw')
ok(Q[0].qty + Q[1].qty === 18, 'a split shares the edited qty (18), not the billed 20')
Q = setPieceQty(Q, Q[0].key, 5)
ok(Q[0].qty === 5 && Q[1].qty === 13 && pieceTotal(Q[1], LINES) === 1404, 'setting the top row sends the rest to the split row (13 × $108)')
const DISC = [{ description: 'hinges', quantity: 2, unit_price: 60, total: 100 }]
A = allocate(DISC, startPieces(DISC, 'a'), 107)
ok(amt(A, 'a') === 107 && A.extras === -13, 'a line discount rides with the extras; untouched still saves the bill exactly')

console.log('Edges')
ok(setPieceQty(P, P[1].key, 99)[0].qty === 0 && setPieceQty(P, P[1].key, -3)[1].qty === 0, 'quantities clamp to the line (no negatives, never more than 20)')
const one = splitLine(startPieces(LINES, 'this'), 1, 'b')
ok(one[1].qty === 0.5 && one[2].qty === 0.5, 'a 1-unit line splits 0.5 / 0.5')
A = allocate(LINES, startPieces(LINES, ''), GRAND)
ok(A.unassigned === 2 && A.jobs.length === 0, 'rows with no job are counted, not saved')
const three = splitLine(splitLine(startPieces([{ description: 'x', quantity: 3, unit_price: 0.37, total: 1 }], 'a'), 0, 'b'), 0, 'c')
A = allocate([{ description: 'x', quantity: 3, unit_price: 0.37, total: 1 }], three, 1.07)
ok(sum(A) === 1.07, `thirds of a cent still add up (${A.jobs.map((j) => j.amount).join(' + ')})`)
A = allocate([], [], 412.5)
ok(A.jobs.length === 0, 'a bill with no lines leaves it to the parser (whole-bill path)')

console.log('Wiring')
const parser = fs.readFileSync('components/invoice-parser.tsx', 'utf8')
ok(/setPieceQty\(pieces, p\.key/.test(parser) && !/\{split \? \(/.test(parser), 'every row has a qty box, not only split rows')
ok(/allocate\(/.test(parser) && /createExpense\(/.test(parser) && /deleteExpense\(/.test(parser), 'parser saves one bill per job, and undoes the ones it made if a later one fails')
ok(/Split with /.test(parser), 'each split bill names the other jobs in its note')

console.log(`\n${fail ? '❌ FAIL' : 'PASS'} — ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
