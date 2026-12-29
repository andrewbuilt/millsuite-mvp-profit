// ============================================================================
// lib/morning-greeting.ts — the worker app's morning message (2026-12-01)
// ============================================================================
// Pure (no Supabase) so scripts/verify-morning-greeting.mjs can foot it.
//
// On the first open of a new day the worker app looks at the person's LAST
// WORKDAY and says one of two things:
//   8h or more   "Good morning Austin. Thank you for tracking 9 hours yesterday!"
//   under 8h     "Good morning Austin. You only tracked 6 hours on Friday.
//                 Please take a second to review your time."  (+ a link)
//
// ⛔ SKIPPED DAYS ARE NEVER SCOLDED. The last workday walks back past Saturday,
// Sunday, company holidays and the person's own approved FULL-day time off —
// so Monday reviews Friday, and the Tuesday after a Monday off reviews Friday
// too. A skipped day is never the subject, whatever was (or wasn't) tracked.
//
// Shop work counts: the total is every entry the person clocked that day, with
// or without a project (lib/shop-work). A clock left running counts 0 — the
// same rule as everywhere else (lib/team-reports entryHours).
//
// The day is the DEVICE's local day, worked out in the browser on load. There
// is no cron and nothing is stored on the server; "once per day" is a
// localStorage stamp per login.
// ============================================================================

import { addDays, entryDay, entryHours, hoursOut, isWeekday, parseKey, type DayOverride, type RangeEntry } from './team-reports'

/** The line between "thank you" and "please review". Andrew's number. */
export const GREETING_TARGET_HOURS = 8
/** How far back to look for a workday before giving up (a long shutdown). */
export const GREETING_LOOKBACK_DAYS = 14

export interface TimeOffLite {
  team_member_id: string
  start_date: string
  end_date: string
  status?: string | null
  /** Hours out per day for a PART day; null/undefined = the whole day. */
  hours?: number | null
  /** 145: 'wfh' = worked from home — a normal workday, never skipped. */
  kind?: string | null
}

/** Is this day one the person wasn't expected in for the WHOLE day? */
export function isSkippedDay(day: string, memberId: string, overrides: DayOverride[], timeOff: TimeOffLite[], dailyHours: number): boolean {
  if (!isWeekday(day)) return true
  // Company holiday, or their own time-off rows adding up to the whole day
  // (capacity_overrides — the same rows /capacity and Team Reports subtract).
  if (hoursOut(memberId, day, overrides, dailyHours) >= dailyHours) return true
  // Belt and braces: an approved full-day request covering the day.
  return timeOff.some((r) => r.team_member_id === memberId && r.status === 'approved' && r.kind !== 'wfh' && r.hours == null && r.start_date <= day && r.end_date >= day)
}

/** The most recent day before `today` the person was expected to work, or null. */
export function lastWorkday(today: string, memberId: string, overrides: DayOverride[], timeOff: TimeOffLite[], dailyHours: number): string | null {
  for (let i = 1; i <= GREETING_LOOKBACK_DAYS; i++) {
    const day = addDays(today, -i)
    if (!isSkippedDay(day, memberId, overrides, timeOff, dailyHours)) return day
  }
  return null
}

/** "9 hours", "8.5 hours", "1 hour". One decimal at most. */
export function fmtGreetingHours(hours: number): string {
  const h = Math.round(hours * 10) / 10
  return `${h} ${h === 1 ? 'hour' : 'hours'}`
}

/** "yesterday", "on Friday", or "on Friday, Dec 18" once it's over a week back. */
export function dayPhrase(day: string, today: string): string {
  if (day === addDays(today, -1)) return 'yesterday'
  const d = parseKey(day)
  const weekday = d.toLocaleDateString('en-US', { weekday: 'long' })
  if (day > addDays(today, -7)) return `on ${weekday}`
  return `on ${weekday}, ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
}

export interface Greeting {
  kind: 'thanks' | 'review'
  /** The workday being talked about ('YYYY-MM-DD'). */
  day: string
  hours: number
  text: string
  /** "Friday" — for the review link ("Review Friday's time"). */
  weekday: string
}

/** The morning message, or null when there's nothing to say. */
export function morningGreeting(args: {
  today: string
  firstName: string
  memberId: string
  /** The person's own entries covering at least the lookback window. */
  entries: Array<Pick<RangeEntry, 'started_at' | 'ended_at' | 'duration_minutes' | 'created_at'>>
  overrides: DayOverride[]
  timeOff: TimeOffLite[]
  dailyHours: number
  /** Roster start date — no message about days before they worked here. */
  startDate?: string | null
  nowMs?: number
}): Greeting | null {
  const day = lastWorkday(args.today, args.memberId, args.overrides, args.timeOff, args.dailyHours)
  if (!day) return null
  if (args.startDate && day < args.startDate.slice(0, 10)) return null
  const raw = args.entries.filter((e) => entryDay(e) === day).reduce((s, e) => s + entryHours(e, args.nowMs), 0)
  // Compare what we SAY: 7.96h reads "8 hours", so it gets the thank-you.
  const hours = Math.round(raw * 10) / 10
  const when = dayPhrase(day, args.today)
  const weekday = parseKey(day).toLocaleDateString('en-US', { weekday: 'long' })
  if (hours >= GREETING_TARGET_HOURS) {
    return { kind: 'thanks', day, hours, weekday, text: `Good morning ${args.firstName}. Thank you for tracking ${fmtGreetingHours(hours)} ${when}!` }
  }
  return { kind: 'review', day, hours, weekday, text: `Good morning ${args.firstName}. You only tracked ${fmtGreetingHours(hours)} ${when}. Please take a second to review your time.` }
}

// ── Once per day ──

export function greetingStampKey(userId: string): string {
  return `millsuite.me.greeting.${userId}`
}
/** Has today's message already been dismissed on this device? */
export function greetingSeen(stamp: string | null | undefined, today: string): boolean {
  return stamp === today
}
