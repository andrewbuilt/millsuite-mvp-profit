import { NextRequest, NextResponse } from "next/server";
import {
  resolveApiCaller,
  unauthorized,
  paymentRequired,
  forbidden,
} from "@/lib/api-auth";
import { hasAccess, hasAppAccess } from "@/lib/feature-flags";

export async function POST(req: NextRequest) {
  try {
    // ── Auth + entitlement gate (H1) ──
    // This route forwards arbitrary prompts to Claude on our API key, so
    // it must never be reachable unauthenticated. Require a signed-in
    // caller, an active subscription, and the 'schedule' feature (Pro+),
    // which is the only place the schedule AI assistant is exposed.
    const caller = await resolveApiCaller(req);
    if (!caller) return unauthorized();
    if (!hasAppAccess({ plan: caller.plan, plan_status: caller.planStatus, trial_ends_at: caller.trialEndsAt }))
      return paymentRequired();
    if (!hasAccess(caller.plan, "schedule")) return forbidden("schedule");

    const { system, messages } = await req.json();

    if (!system || !messages || !Array.isArray(messages)) {
      return NextResponse.json(
        { error: "Missing system prompt or messages" },
        { status: 400 }
      );
    }

    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      console.error("ANTHROPIC_API_KEY not set");
      return NextResponse.json(
        { error: "Server configuration error" },
        { status: 500 }
      );
    }

    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        // 2026-12-07: claude-sonnet-4-5 was retired (the API answered 404).
        model: "claude-sonnet-5-5",
        // Room for the model's own reasoning on top of the reply.
        max_tokens: 16000,
        system,
        messages,
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error("Anthropic API error:", response.status, errText);
      // Say what the API said, not just the number.
      let detail = "";
      try {
        detail = JSON.parse(errText)?.error?.message || "";
      } catch {}
      return NextResponse.json(
        { error: `Anthropic API returned ${response.status}${detail ? `: ${detail}` : ""}` },
        { status: response.status }
      );
    }

    const result = await response.json();
    // The reply can open with a reasoning block; the schedule page only wants text.
    if (Array.isArray(result.content)) {
      result.content = result.content.filter((b: { type: string }) => b.type === "text");
    }
    return NextResponse.json(result);
  } catch (err: any) {
    console.error("schedule-ai route error:", err);
    return NextResponse.json(
      { error: err.message || "Internal server error" },
      { status: 500 }
    );
  }
}
