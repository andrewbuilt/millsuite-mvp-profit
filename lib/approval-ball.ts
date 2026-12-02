// ============================================================================
// lib/approval-ball.ts — whose court a pre-production callout starts in
// ============================================================================
// Pure (no Supabase) so scripts/verify-portal-b2b.mjs and the repair script
// (scripts/repair-seeded-ball.mjs) share the rule with lib/approvals.
//
// ⛔ A NEW CALLOUT STARTS WITH THE SHOP. ALWAYS. (bug fixed 2026-12-02)
// The seed used to put the ball with the CLIENT whenever the label looked like
// a client decision (guessSlotOwner). So a job sold five minutes ago told the
// client "Waiting on you / Ready for your approval" with nothing to look at —
// and the portal would even let them approve it, because the approve gate is
// "is the ball with the client?".
//
// The truth: until the shop submits a sample or a drawing, it's the shop's
// move. `submitSample` (lib/approvals) is the ONE place the ball goes to the
// client. `owner` still says whose DECISION a callout is — that's a label for
// the handoff page, not who has to act next.
// ============================================================================

/** Where every newly created callout's ball sits, seeded or custom. */
export const SEEDED_BALL = 'shop' as const

export type BallRepairVerdict =
  /** Stuck with the client by the old seed, never submitted → move to the shop. */
  | 'repair'
  /** Looks stuck, but it has history — a person or a submittal put it there. Leave it. */
  | 'has_history'
  /** Deleted callout (tombstone) — nobody sees it. Leave it. */
  | 'dismissed'
  /** Nothing wrong with it. */
  | 'ok'

/** Should the one-shot repair move this callout's ball to the shop?
 *  `revisionCount` = its item_revisions rows of ANY action. Any history at all
 *  means it isn't an untouched seed, so it is never touched. */
export function ballRepairVerdict(
  item: { state: string; ball_in_court: string | null; dismissed_at?: string | null },
  revisionCount: number,
): BallRepairVerdict {
  if (item.state !== 'pending' || item.ball_in_court !== 'client') return 'ok'
  if (item.dismissed_at) return 'dismissed'
  if (revisionCount > 0) return 'has_history'
  return 'repair'
}
