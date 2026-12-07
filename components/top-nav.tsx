'use client'

// ============================================================================
// TopNav — horizontal top bar, hoisted into app/(app)/layout.tsx (renders once)
// ============================================================================
// Text-only (no icons). Three groups:
//   Sales ▾    → /sales/kanban (click), dropdown: Estimates · Change orders ·
//                Invoices · Payments · Clients
//   Projects ▾ → /projects (click), dropdown: Schedule · Capacity
//   Manage ▾   → (not a link) dropdown: My day · Tasks · Reports · Suggestions ·
//                Rate book · Supplies · Team · Time · Guides · Archive
// Click-the-parent / hover-the-chevron: Sales & Projects labels are real links;
// Manage's label is the dropdown trigger (no parent route). Hover opens the menu
// for pointer users; the chevron is the touch/keyboard escape. Gating mirrors
// the old nav (hasAccess per item; group shows iff parent is reachable or ≥1
// child is accessible; member → Time only). Style-neutral.
// ============================================================================

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ChevronDown } from 'lucide-react'
import { useAuth } from '@/lib/auth-context'
import { hasAccess } from '@/lib/feature-flags'
import { MLogo } from '@/components/logo'
import TasksNavButton from '@/components/tasks/TasksNavButton'
import { MentionsBadge } from '@/components/project/MentionsStrip'

interface Leaf {
  href: string
  label: string
  feature?: string
}
interface GroupSpec {
  label: string
  href?: string // present → parent label is a link (when the plan allows)
  feature?: string // gates the parent link
  /** data-tour hook for the guided walkthroughs. Stable identifier — the tour
   *  scripts in lib/walkthroughs.ts point at these, so renaming one silently
   *  breaks a step. */
  tour?: string
  children: Leaf[]
}

const NAV: GroupSpec[] = [
  {
    label: 'Sales',
    // The kanban IS the sales page now (Andrew 2026-10-29) — the old /sales
    // dashboard was retired; /sales redirects here for old links.
    href: '/sales/kanban',
    feature: 'sales',
    tour: 'nav-sales',
    children: [
      { href: '/estimates', label: 'Estimates', feature: 'sales' },
      { href: '/change-orders', label: 'Change orders', feature: 'sales' },
      { href: '/invoices', label: 'Invoices', feature: 'invoices' },
      // Beside Invoices and behind the same gate: both are "money owed", and a
      // shop without invoicing has no draw schedule worth looking at either.
      { href: '/payments', label: 'Payments', feature: 'invoices' },
      { href: '/clients', label: 'Clients', feature: 'sales' },
    ],
  },
  {
    label: 'Projects',
    href: '/projects',
    feature: 'projects',
    tour: 'nav-projects',
    children: [
      // 2026-12-02: one order + a route per job; the place priority is decided.
      { href: '/pipeline', label: 'Pipeline', feature: 'schedule' },
      // /schedule is hidden from the nav (Andrew, 12-02: nobody uses it). The
      // page still exists and old links to it still work.
      // The engineering bottleneck's own queue (batch-2 D) — same plan gate
      // as /schedule, which it reads alongside.
      { href: '/engineering', label: 'Engineering', feature: 'schedule' },
      { href: '/capacity', label: 'Capacity', feature: 'capacity' },
      // 119: completed + lost projects filed off the board. Display only.
      // Under Projects since 2026-11-30 — it's where people look for an old job.
      { href: '/archive', label: 'Archive' },
    ],
  },
  {
    label: 'Manage', // no href → not clickable; the label opens the dropdown
    tour: 'nav-manage',
    children: [
      // 2026-11-30 (Andrew): Manage is just these four. My day is the logo,
      // Tasks has its own nav button, Suggestions + Reports moved into
      // Settings, Archive moved under Projects, and /time folded into Team.
      { href: '/team', label: 'Team', feature: 'team' },
      { href: '/rate-book', label: 'Rate book', feature: 'rate-book' },
      // Ungated: it's an address book, not a priced feature. See migration 102.
      { href: '/supplies', label: 'Supplies' },
      // Ungated like Supplies: who we buy from. Fills itself from saved bills.
      { href: '/vendors', label: 'Vendors' },
      // Ungated on purpose: the walkthroughs are how someone learns the app,
      // so they can't sit behind a plan feature flag.
      { href: '/guides', label: 'Guides' },
    ],
  },
]

const MEMBER_NAV: Leaf[] = [{ href: '/me', label: 'My work' }]

function leafActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(href + '/')
}

export default function TopNav() {
  const pathname = usePathname()
  const { user, org, signOut } = useAuth()
  const isMember = user?.role === 'member'
  const isOwner = user?.role === 'owner'
  const plan = org?.plan || 'starter'

  const groups: GroupSpec[] = isMember
    ? []
    : NAV.map((g) => ({
        ...g,
        children: g.children.filter((c) => !c.feature || hasAccess(plan, c.feature)),
      })).filter(
        (g) =>
          g.children.length > 0 ||
          (!!g.href && (!g.feature || hasAccess(plan, g.feature))),
      )

  const showExternalShortcuts = plan === 'starter'

  return (
    <nav className="bg-white border-b border-[#E5E7EB] sticky top-0 z-50">
      <div className="px-4 sm:px-6 flex items-center gap-4 h-14">
        {/* Brand → home. Andrew, 2026-09-12: "delete the dash that is linked
            to the logo and make that the my day page." Workers have no /pm —
            RoleGate confines them to /me. */}
        <div className="flex items-center gap-2 flex-shrink-0">
          <Link
            href={isMember ? '/me' : '/pm'}
            className="flex items-center gap-2 text-base font-semibold tracking-tight text-[#111] rounded-lg px-1.5 py-1 hover:bg-[#F9FAFB] transition-colors"
            aria-label="Home"
          >
            {org?.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={org.logo_url}
                alt={org.name}
                className="h-6 w-auto max-w-[160px] object-contain"
              />
            ) : (
              <>
                <MLogo size={20} color="#111" />
                <span className="hidden sm:inline">MillSuite</span>
              </>
            )}
          </Link>
          {org && !org.logo_url && (
            <span className="text-xs text-[#9CA3AF] hidden xl:inline truncate max-w-[140px]">
              · {org.name}
            </span>
          )}
        </div>

        {/* Primary nav */}
        <div className="flex-1 min-w-0 overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-1 whitespace-nowrap">
            {isMember
              ? MEMBER_NAV.map((item) => (
                  <NavItem key={item.href} item={item} pathname={pathname} />
                ))
              : groups.map((g) => (
                  <NavGroup key={g.label} group={g} pathname={pathname} plan={plan} />
                ))}
          </div>
        </div>

        {/* Right utility cluster (text-only) */}
        <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
          {/* Shared action list. Renders nothing for workers. */}
          <TasksNavButton />
          {/* @mentions in project notes (125). Renders nothing at zero. */}
          <MentionsBadge />
          {showExternalShortcuts && (
            <div className="hidden xl:flex items-center gap-3 mr-2 text-xs text-[#9CA3AF] whitespace-nowrap">
              <a href="https://takeoff.millsuite.com" className="hover:text-[#111] transition-colors">
                Takeoff
              </a>
            </div>
          )}
          {isOwner && (
            <Link
              href="/settings"
              data-tour="nav-settings"
              className={`px-2.5 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                pathname.startsWith('/settings')
                  ? 'bg-[#F3F4F6] text-[#111]'
                  : 'text-[#6B7280] hover:text-[#111] hover:bg-[#F9FAFB]'
              }`}
            >
              Settings
            </Link>
          )}
          <button
            onClick={signOut}
            className="px-2.5 py-1.5 rounded-lg text-sm font-medium text-[#9CA3AF] hover:text-[#DC2626] hover:bg-[#FEF2F2] transition-colors"
            title="Sign out"
          >
            Sign out
          </button>
        </div>
      </div>
    </nav>
  )
}

function NavItem({ item, pathname, tour }: { item: Leaf; pathname: string; tour?: string }) {
  const isActive = leafActive(pathname, item.href)
  return (
    <Link
      href={item.href}
      data-tour={tour}
      className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-sm font-medium transition-colors flex-shrink-0 ${
        isActive
          ? 'bg-[#F3F4F6] text-[#111]'
          : 'text-[#6B7280] hover:text-[#111] hover:bg-[#F9FAFB]'
      }`}
    >
      {item.label}
    </Link>
  )
}

function NavGroup({
  group,
  pathname,
  plan,
}: {
  group: GroupSpec
  pathname: string
  plan: string
}) {
  const [open, setOpen] = useState(false)
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [mounted, setMounted] = useState(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  function scheduleClose() {
    if (closeTimer.current) clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(() => {
      setOpen(false)
      closeTimer.current = null
    }, 200)
  }
  function cancelClose() {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }
  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current) }, [])
  useEffect(() => { setMounted(true) }, [])

  const parentClickable = !!group.href && (!group.feature || hasAccess(plan, group.feature))
  const isActive =
    (!!group.href && leafActive(pathname, group.href)) ||
    group.children.some((c) => leafActive(pathname, c.href))

  useLayoutEffect(() => {
    if (!open) return
    function recalc() {
      if (!wrapRef.current) return
      const r = wrapRef.current.getBoundingClientRect()
      setMenuPos({ top: r.bottom + 4, left: r.left })
    }
    recalc()
    window.addEventListener('resize', recalc)
    window.addEventListener('scroll', recalc, true)
    return () => {
      window.removeEventListener('resize', recalc)
      window.removeEventListener('scroll', recalc, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    function onDoc(e: MouseEvent) {
      const t = e.target as Node
      if (wrapRef.current?.contains(t)) return
      if ((t as HTMLElement)?.closest?.('[data-nav-menu="true"]')) return
      setOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // Parent reachable but no accessible children → plain link (no dropdown).
  if (group.children.length === 0 && parentClickable) {
    return (
      <NavItem item={{ href: group.href!, label: group.label }} pathname={pathname} tour={group.tour} />
    )
  }

  const triggerClasses = `flex items-center gap-1 py-1.5 text-sm font-medium transition-colors ${
    isActive ? 'bg-[#F3F4F6] text-[#111]' : 'text-[#6B7280] hover:text-[#111] hover:bg-[#F9FAFB]'
  }`

  const menu =
    open && menuPos && mounted
      ? createPortal(
          <div
            data-nav-menu="true"
            role="menu"
            onMouseEnter={cancelClose}
            onMouseLeave={scheduleClose}
            style={{ position: 'fixed', top: menuPos.top, left: menuPos.left }}
            className="min-w-[180px] bg-white border border-[#E5E7EB] rounded-lg shadow-lg py-1 z-[60]"
          >
            {group.children.map((child) => (
              <Link
                key={child.href}
                href={child.href}
                role="menuitem"
                onClick={() => setOpen(false)}
                className={`block px-3 py-1.5 text-sm transition-colors ${
                  leafActive(pathname, child.href)
                    ? 'bg-[#F3F4F6] text-[#111] font-medium'
                    : 'text-[#374151] hover:bg-[#F9FAFB] hover:text-[#111]'
                }`}
              >
                {child.label}
              </Link>
            ))}
          </div>,
          document.body,
        )
      : null

  return (
    <>
      <div
        ref={wrapRef}
        // The whole item (label + chevron) is the tour target, so the spotlight
        // frames the nav entry rather than half of it.
        data-tour={group.tour}
        className="relative flex items-stretch flex-shrink-0"
        onMouseEnter={() => {
          cancelClose()
          setOpen(true)
        }}
        onMouseLeave={scheduleClose}
      >
        {parentClickable ? (
          <>
            <Link href={group.href!} className={`${triggerClasses} pl-2.5 sm:pl-3 pr-1 rounded-l-lg`}>
              {group.label}
            </Link>
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label={`Open ${group.label} menu`}
              onClick={() => setOpen((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setOpen(true)
                }
              }}
              className={`flex items-center px-1 py-1.5 rounded-r-lg transition-colors ${
                isActive ? 'bg-[#F3F4F6] text-[#6B7280]' : 'text-[#9CA3AF] hover:text-[#111] hover:bg-[#F9FAFB]'
              }`}
            >
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
          </>
        ) : (
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setOpen(true)
              }
            }}
            className={`${triggerClasses} px-2.5 sm:px-3 rounded-lg`}
          >
            {group.label}
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>
      {menu}
    </>
  )
}
