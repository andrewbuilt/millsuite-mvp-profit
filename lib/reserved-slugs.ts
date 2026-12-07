// ============================================================================
// lib/reserved-slugs.ts — top-level paths an org slug must never shadow
// ============================================================================
// Org slugs live at the ROOT of the URL space: millsuite.com/{slug} is a
// shop's login page. So every real top-level route is a name an org must not
// be able to take — a shop called "Dashboard" would otherwise claim /dashboard
// and shadow the app.
//
// This is the single source of truth for two consumers that used to disagree:
//   • lib/auth-context — decides whether a first path segment is a shop slug
//     or a real route (a real route must stay public-gated normally).
//   • /api/auth/setup — the SIGNUP path, which had NO check at all. The slug
//     is derived from the shop name, so "Bam Login" or a shop literally named
//     "Settings" would have taken a reserved word. Nothing collided in
//     practice because orgs.slug is unique against OTHER ORGS, not against
//     routes.
//
// Adding a new top-level route? Add it here in the same commit, or an org can
// take the name out from under it.
// ============================================================================

export const RESERVED_SLUGS = new Set([
  // Infrastructure / marketing
  'api',
  'join',
  'login',
  'signup',
  'pricing',
  'cancellation-policy',
  'reset-password',
  // App routes
  'archive', // 119 — Manage → Archive
  'capacity',
  'change-orders',
  'clients',
  'dashboard',
  'engineering', // batch-2 D — the engineering board
  'estimates',
  'guides',
  'invoices',
  'pipeline', // 2026-12-02 — /pipeline
  'me',
  // ⛔ ADDED 2026-09-12, AND THEY WERE ALL MISSING. `payments`, `pm` and
  // `tasks` are the three routes built in the last few days and none of them
  // was reserved. auth-context treats ANY unreserved first segment as a shop
  // login path, which makes it PUBLIC — so /pm, /payments and /tasks never
  // redirected a logged-out visitor to /login (RLS still refused the data, so
  // this was a broken door rather than an open one), and a shop could have
  // been handed the slug "pm". Making /pm the app's home turned that from
  // untidy into load-bearing. ⚠️ NEW APP ROUTE ⇒ ADD IT HERE.
  'payments',
  'pm',
  // 135 — /p/{token} is the B2B pre-approval portal (public by link). Reserved
  // so no shop can be handed the slug "p" and shadow every client's link.
  'p',
  'projects',
  'qb-reconciliation',
  'rate-book',
  'reports',
  'sales',
  'schedule',
  'settings',
  'suggestions',
  'supplies',
  'vendors',
  'tasks',
  'team',
  'time',
  // Held back so they stay available rather than being claimed by a shop.
  'admin',
  'app',
  'auth',
  'billing',
  'help',
  'support',
  'docs',
  'status',
  'onboarding',
  'password',
  'portal', // /{slug}/portal is the worker login — a shop named "Portal" would be confusing at best
])

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug.trim().toLowerCase())
}

/** A slug that's safe to give an org: reserved words get a suffix rather than
 *  being rejected, so signup never dead-ends on the shop's name. */
export function deconflictSlug(slug: string): string {
  return isReservedSlug(slug) ? `${slug}-shop` : slug
}
