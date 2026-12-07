// ============================================================================
// lib/invoice-extract.ts — read a vendor bill with Claude (server only)
// ============================================================================
// The one place the invoice dropzone's AI call lives. /api/parse-invoice calls
// it; scripts/try-invoice-parse.mts calls it too, so a real PDF can be run
// through the exact request the app sends without signing in.
//
// 2026-12-07: the old model string (claude-sonnet-4-5) was retired and the API
// answered 404. Now on Haiku — field extraction is its job, and it is cheap.
// If it misreads real bills, change INVOICE_MODEL to 'claude-sonnet-5-5'.
//
// No imports on purpose (plain fetch) so the script can load it as-is.
// ============================================================================

export const INVOICE_MODEL = 'claude-haiku-5-5'

export interface ExtractedInvoice {
  vendor_name: string
  invoice_number: string
  invoice_date: string
  line_items: { description: string; quantity: number; unit_price: number; total: number }[]
  total_amount: number
}

/** A failure the user should read as-is (the route puts it in the red banner). */
export class InvoiceExtractError extends Error {
  status: number
  raw?: string
  constructor(message: string, status: number, raw?: string) {
    super(message)
    this.status = status
    this.raw = raw
  }
}

const PROMPT =
  'Extract invoice data from this image/document. Return JSON with: vendor_name, invoice_number, invoice_date (YYYY-MM-DD), line_items (array of {description, quantity, unit_price, total}), total_amount. ' +
  'vendor_name is the company that ISSUED the bill (the seller), not the customer it is billed to. ' +
  'Numbers are plain numbers, no currency signs or commas. Only return the JSON, no markdown.'

export async function extractInvoice(opts: {
  apiKey: string
  base64: string
  mimeType: string
}): Promise<ExtractedInvoice> {
  const isPdf = opts.mimeType === 'application/pdf'

  // PDFs are a plain `document` block now — the old pdfs-2024-09-25 beta
  // header is no longer needed.
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': opts.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: INVOICE_MODEL,
      // Room for the model's own reasoning plus a long bill's line items —
      // 2048 could cut a many-line invoice off mid-JSON.
      max_tokens: 8000,
      output_config: { effort: 'low' },
      messages: [
        {
          role: 'user',
          content: [
            {
              type: isPdf ? 'document' : 'image',
              source: { type: 'base64', media_type: opts.mimeType || 'image/png', data: opts.base64 },
            },
            { type: 'text', text: PROMPT },
          ],
        },
      ],
    }),
  })

  if (!response.ok) {
    const errText = await response.text()
    console.error('Anthropic API error:', response.status, errText)
    // Show what the API actually said, not just the number.
    let detail = ''
    try {
      detail = JSON.parse(errText)?.error?.message || ''
    } catch {
      detail = errText.slice(0, 200)
    }
    throw new InvoiceExtractError(
      `AI extraction failed (${response.status})${detail ? `: ${detail}` : ''}`,
      502,
    )
  }

  const result = await response.json()
  if (result.stop_reason === 'refusal') {
    throw new InvoiceExtractError('The AI declined to read this file.', 422)
  }
  // The reply can open with a reasoning block — take the text blocks only.
  const text: string = (result.content || [])
    .filter((b: { type: string }) => b.type === 'text')
    .map((b: { text: string }) => b.text)
    .join('')
  if (result.stop_reason === 'max_tokens') {
    throw new InvoiceExtractError('This invoice is too long to read in one pass.', 422, text)
  }

  try {
    const jsonStr = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim()
    return JSON.parse(jsonStr) as ExtractedInvoice
  } catch {
    console.error('Failed to parse AI response:', text)
    throw new InvoiceExtractError('Failed to parse invoice data', 422, text)
  }
}
