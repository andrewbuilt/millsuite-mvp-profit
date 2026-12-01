-- ============================================================================
-- 140 — shop work on the time clock + runaway-clock dual acknowledgment
--       (2026-12-01)
-- ============================================================================
-- Time tracking round (STATE.md 2026-12-01).
--
-- 1. SHOP WORK. A worker can clock into "Shop work" — time that belongs to no
--    project (cleaning, maintenance, a meeting). It is an ordinary
--    time_entries row with no project:
--      project_id   was NOT NULL → now nullable
--      kind         'project' (the default; every existing row) | 'shop'
--      CHECK        kind = 'shop' OR project_id IS NOT NULL
--                   — a PROJECT row still can't lose its project; only a row
--                   that says it is shop work may have none.
--    Shop hours count in a person's totals and the Team reports. They stay
--    out of every project's numbers because those all read by project_id.
--
-- 2. RUNAWAY CLOCK, BOTH SIDES SEE IT. A clock left running from an earlier
--    day shows a red card to the manager AND to the worker. Each clears it
--    with their own "Got it":
--      runaway_ack_manager_at   when a manager cleared it
--      runaway_ack_worker_at    when the worker cleared it
--    The card stays up on both sides until both are stamped.
--
-- No RLS change: time_entries is org-scoped FOR ALL (100), which already
-- covers the new columns and NULL-project rows (the policy reads org_id only).
--
-- Additive; every existing row reads as kind = 'project'. Idempotent.
-- ============================================================================

BEGIN;

ALTER TABLE public.time_entries ALTER COLUMN project_id DROP NOT NULL;

ALTER TABLE public.time_entries ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'project';
ALTER TABLE public.time_entries ADD COLUMN IF NOT EXISTS runaway_ack_manager_at timestamptz;
ALTER TABLE public.time_entries ADD COLUMN IF NOT EXISTS runaway_ack_worker_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'time_entries_kind_check') THEN
    ALTER TABLE public.time_entries ADD CONSTRAINT time_entries_kind_check CHECK (kind IN ('project', 'shop'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'time_entries_shop_or_project_check') THEN
    ALTER TABLE public.time_entries ADD CONSTRAINT time_entries_shop_or_project_check CHECK (kind = 'shop' OR project_id IS NOT NULL);
  END IF;
END $$;

COMMENT ON COLUMN public.time_entries.kind IS
  '''project'' (default) or ''shop''. Shop work has no project_id; it counts in person and Team report totals and stays out of project numbers.';
COMMENT ON COLUMN public.time_entries.runaway_ack_manager_at IS
  'When a manager pressed Got it on this entry''s clock-left-running card. The card stays until the worker has too.';
COMMENT ON COLUMN public.time_entries.runaway_ack_worker_at IS
  'When the worker pressed Got it on their own clock-left-running card. The card stays until a manager has too.';

COMMIT;

NOTIFY pgrst, 'reload schema';
