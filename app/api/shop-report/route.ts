// ============================================================================
// /api/shop-report — the AI shop summary behind the button on /reports.
// ============================================================================
// ⛔ THIS ROUTE HAD NO AUTHENTICATION AT ALL until 2026-09-12. It read
// `org_id` FROM THE REQUEST BODY and handed that org's projects, time
// entries, invoices, shop-rate settings and name to Claude with the SERVICE
// ROLE — which bypasses RLS, so migration 100 does nothing for it. Anyone who
// could obtain or guess an org UUID could POST it here and get back a written
// narrative of another shop's business: pipeline, bid values, margins, hours.
// Textbook IDOR, and worse than a raw table read because the answer arrives
// pre-summarised.
//
// ⛔ THE FIX IS THE RULE: THE ORG COMES FROM THE TOKEN, NEVER FROM THE BODY.
// `resolveApiCaller` verifies the Bearer token and resolves it to a user +
// org; we report on THAT org. The body's org_id is now ignored entirely
// rather than validated — there is no legitimate reason for a caller to name
// a different org, so accepting the field at all would just be a hole waiting
// to be re-opened by someone "fixing" a mismatch error.
// ============================================================================

import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { resolveApiCaller, unauthorized } from '@/lib/api-auth'

export async function POST(req: NextRequest) {
  try {
    const caller = await resolveApiCaller(req)
    if (!caller) return unauthorized()
    const org_id = caller.orgId

    const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY
    if (!ANTHROPIC_API_KEY) return NextResponse.json({ error: 'AI not configured' }, { status: 500 })

    // Gather shop data
    const [
      { data: org },
      { data: projects },
      { data: timeEntries },
      { data: invoices },
      { data: settings },
    ] = await Promise.all([
      supabaseAdmin.from('orgs').select('*').eq('id', org_id).single(),
      supabaseAdmin
        .from('projects')
        .select('id, name, stage, bid_total, actual_total, created_at, sold_at, completed_at, locked_shop_rate')
        .eq('org_id', org_id),
      supabaseAdmin.from('time_entries').select('project_id, duration_minutes, created_at').eq('org_id', org_id),
      supabaseAdmin.from('invoices').select('project_id, total_amount, created_at').eq('org_id', org_id),
      supabaseAdmin.from('shop_rate_settings').select('*').eq('org_id', org_id).single(),
    ])

    const activeProjects = (projects || []).filter(
      p => p.stage === 'sold' || p.stage === 'production' || p.stage === 'installed'
    )
    const completedProjects = (projects || []).filter(p => p.stage === 'complete')
    const biddingProjects = (projects || []).filter(
      p => p.stage === 'new_lead' || p.stage === 'fifty_fifty' || p.stage === 'ninety_percent'
    )

    // Build context for Claude
    const shopData = {
      shop_name: org?.name || 'Unknown',
      shop_rate: org?.shop_rate ?? 0,
      profit_margin: org?.profit_margin_pct || 35,
      consumable_markup: org?.consumable_markup_pct ?? 10,
      location: [org?.business_city, org?.business_state].filter(Boolean).join(', ') || 'Unknown',
      active_projects: activeProjects.map(p => {
        const laborMins = (timeEntries || []).filter(t => t.project_id === p.id).reduce((s, t) => s + t.duration_minutes, 0)
        const materialCost = (invoices || []).filter(i => i.project_id === p.id).reduce((s, i) => s + i.total_amount, 0)
        const actualCost = (laborMins / 60) * (Number(p.locked_shop_rate) || (org?.shop_rate ?? 0)) + materialCost
        const margin = p.bid_total > 0 ? ((p.bid_total - actualCost) / p.bid_total) * 100 : 0
        return { name: p.name, bid: p.bid_total, actual: Math.round(actualCost), margin: Math.round(margin) }
      }),
      completed_projects: completedProjects.length,
      bidding_projects: biddingProjects.length,
      total_hours_logged: Math.round((timeEntries || []).reduce((s, t) => s + t.duration_minutes, 0) / 60),
      monthly_overhead: settings ? (
        (settings.monthly_rent || 0) + (settings.monthly_utilities || 0) +
        (settings.monthly_insurance || 0) + (settings.monthly_equipment || 0) +
        (settings.monthly_misc_overhead || 0)
      ) : 0,
    }

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        // 2026-12-07: claude-sonnet-4-5 was retired (the API answered 404).
        model: 'claude-sonnet-5-5',
        // The report is ~300 words; the rest is room for the model's reasoning.
        max_tokens: 8000,
        messages: [{
          role: 'user',
          content: `You are a shop management consultant for custom millwork and cabinet shops. Give a brief, actionable shop health report based on this data. Be direct and specific — no fluff.

Shop Data:
${JSON.stringify(shopData, null, 2)}

Industry benchmarks:
- Typical shop rate for custom millwork: $65-$120/hr depending on region and quality tier
- Healthy project margin: 25-40%
- Red flag: any active project under 15% margin
- Overhead ratio: monthly overhead should be 30-45% of revenue

Format your response as:
1. **Shop Health** (1-2 sentences — overall assessment)
2. **In Production** (list active projects with status — on track, at risk, or over budget)
3. **Action Items** (2-3 specific things to do this week)
4. **Rate Check** (is their shop rate competitive for their market?)

Keep it under 300 words. Write like you're talking to the shop owner, not writing a report.`
        }],
      }),
    })

    if (!response.ok) {
      const errText = await response.text()
      console.error('Anthropic API error:', response.status, errText)
      let detail = ''
      try {
        detail = JSON.parse(errText)?.error?.message || ''
      } catch {}
      return NextResponse.json(
        { error: `AI report failed (${response.status})${detail ? `: ${detail}` : ''}` },
        { status: 502 },
      )
    }

    const aiResponse = await response.json()
    // The reply can open with a reasoning block — take the text blocks only.
    const report =
      (aiResponse.content || [])
        .filter((b: { type: string }) => b.type === 'text')
        .map((b: { text: string }) => b.text)
        .join('') || 'Unable to generate report'

    return NextResponse.json({ report })
  } catch (err: any) {
    console.error('Shop report error:', err)
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
