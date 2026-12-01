-- ============================================================================
-- 141 — projects.due_date: the internal due date (2026-12-01)
-- ============================================================================
-- Andrew (Cowork planning, 12-01): one internal date per project to plan
-- toward. It means INSTALL DONE. Not the client's deadline (client_deadline,
-- 125, stays free text: "ASAP" is a real answer) and not the engineering
-- board's drawings date (eng_assignments.firm_date, 129).
--
-- Rules agreed with Andrew:
--   · It moves NOTHING. Capacity placements stay a free pencil sketch; the
--     date is only compared against (a warning, never an auto-move).
--   · One value, edited in two obvious places: next to the project name on
--     the project page, and on the Pipeline page (not built yet). Every
--     other page only shows it.
--   · Later, Pipeline works back from it (install → finish → assembly → CNC)
--     to an "engineering needed by" date.
--
-- Additive only; every existing project reads as "no due date yet". The
-- existing projects RLS (own org) covers it — no policy change.
-- ============================================================================

BEGIN;

ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS due_date date;

COMMENT ON COLUMN public.projects.due_date IS
  'Internal due date = install done. Planning target only; nothing moves when it changes.';

COMMIT;

NOTIFY pgrst, 'reload schema';
