'use client'

// ============================================================================
// components/me/morning-greeting.tsx — the morning message card (worker app)
// ============================================================================
// A pure view over lib/morning-greeting's result (so /dev/morning-greeting can
// mount it on fixtures). Thank-you = green; under 8h = amber with a link to
// that day's entries. Always dismissible; the page stamps the dismissal so it
// shows once per day.
// ============================================================================

import { X } from 'lucide-react'
import type { Greeting } from '@/lib/morning-greeting'

export function MorningGreeting({
  greeting,
  onReview,
  onDismiss,
}: {
  greeting: Greeting
  /** Open that day's entries (History, narrowed to the day). */
  onReview: () => void
  onDismiss: () => void
}) {
  const review = greeting.kind === 'review'
  return (
    <div
      role="status"
      className={`mb-4 rounded-2xl border p-4 pr-2 flex items-start gap-2 ${
        review ? 'border-[#FCD34D] bg-[#FFFBEB]' : 'border-[#A7F3D0] bg-[#ECFDF5]'
      }`}
    >
      <div className="min-w-0 flex-1">
        <p className={`text-[15px] leading-snug ${review ? 'text-[#78350F]' : 'text-[#065F46]'}`}>{greeting.text}</p>
        {review && (
          <button
            onClick={onReview}
            className="mt-2 inline-flex items-center min-h-[44px] px-4 rounded-xl bg-[#111] text-white text-sm font-semibold"
          >
            Review {greeting.weekday}&apos;s time
          </button>
        )}
      </div>
      <button
        onClick={onDismiss}
        aria-label="Dismiss"
        className={`flex-shrink-0 min-h-[44px] min-w-[44px] -mt-2 inline-flex items-center justify-center rounded-xl ${
          review ? 'text-[#92400E]' : 'text-[#047857]'
        }`}
      >
        <X className="w-5 h-5" />
      </button>
    </div>
  )
}
