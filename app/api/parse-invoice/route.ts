import { NextRequest, NextResponse } from 'next/server'
import {
  resolveApiCaller,
  unauthorized,
  paymentRequired,
  forbidden,
} from '@/lib/api-auth'
import { hasAccess, hasAppAccess } from '@/lib/feature-flags'
import { extractInvoice, InvoiceExtractError } from '@/lib/invoice-extract'

export async function POST(req: NextRequest) {
  try {
    // ── Auth + entitlement gate (H1) ──
    // Forwards uploaded documents to Claude on our API key — must be
    // authenticated. Invoice handling is available on every paid tier
    // ('invoices' is a Profit-tier feature), so gate on an active
    // subscription plus the 'invoices' feature rather than a single tier.
    const caller = await resolveApiCaller(req)
    if (!caller) return unauthorized()
    if (!hasAppAccess({ plan: caller.plan, plan_status: caller.planStatus, trial_ends_at: caller.trialEndsAt }))
      return paymentRequired()
    if (!hasAccess(caller.plan, 'invoices')) return forbidden('invoices')

    const { base64_content, mime_type } = await req.json()

    const apiKey = process.env.ANTHROPIC_API_KEY
    if (!apiKey) {
      return NextResponse.json({ error: 'ANTHROPIC_API_KEY not configured' }, { status: 500 })
    }

    if (!base64_content) {
      return NextResponse.json({ error: 'No file content provided' }, { status: 400 })
    }

    // The AI call lives in lib/invoice-extract (model string, request, parsing).
    const parsed = await extractInvoice({ apiKey, base64: base64_content, mimeType: mime_type })
    return NextResponse.json(parsed)
  } catch (err: any) {
    if (err instanceof InvoiceExtractError) {
      return NextResponse.json({ error: err.message, raw: err.raw }, { status: err.status })
    }
    console.error('parse-invoice error:', err)
    return NextResponse.json({ error: err.message || 'Internal error' }, { status: 500 })
  }
}
