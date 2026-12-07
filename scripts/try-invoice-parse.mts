// Run a real bill through the exact request /api/parse-invoice sends.
//   npx tsx --env-file=.env.local scripts/try-invoice-parse.mts path/to/invoice.pdf [more files]
// Prints what the AI read. Writes nothing.
import fs from 'fs'
import path from 'path'
import { extractInvoice, INVOICE_MODEL } from '../lib/invoice-extract'

const MIME: Record<string, string> = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }
const files = process.argv.slice(2)
if (files.length === 0) {
  console.log('usage: npx tsx --env-file=.env.local scripts/try-invoice-parse.mts <invoice.pdf|png|jpg> ...')
  process.exit(1)
}
const apiKey = process.env.ANTHROPIC_API_KEY
if (!apiKey) throw new Error('ANTHROPIC_API_KEY not set')

for (const f of files) {
  const mimeType = MIME[path.extname(f).toLowerCase()]
  if (!mimeType) { console.log(`skip ${f} (not pdf/png/jpg)`); continue }
  const t0 = Date.now()
  try {
    const out = await extractInvoice({ apiKey, base64: fs.readFileSync(f).toString('base64'), mimeType })
    console.log(`\n✅ ${path.basename(f)} — ${INVOICE_MODEL}, ${((Date.now() - t0) / 1000).toFixed(1)}s`)
    console.log(`   vendor: ${out.vendor_name} · #${out.invoice_number} · ${out.invoice_date} · total ${out.total_amount} · ${out.line_items?.length ?? 0} lines`)
    const sum = (out.line_items || []).reduce((s, l) => s + (Number(l.total) || 0), 0)
    console.log(`   lines add to ${sum.toFixed(2)}`)
  } catch (e) {
    console.log(`\n❌ ${path.basename(f)} — ${(e as Error).message}`)
    process.exitCode = 1
  }
}
