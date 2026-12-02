-- ============================================================================
-- 142 — the Pipeline page (2026-12-02)
-- ============================================================================
-- Andrew signed off the Cowork canvas "Millsuite Pipeline Page" (12-02).
-- Engineering is the shop's bottleneck; Pipeline is the ONE place a job's
-- priority and route are decided. Everything here is additive.
--
--   projects.route          1 = Full engineering (Fusion or Mozaik)
--                           2 = Shop + CNC (from approval drawings; simple
--                               parts programmed at the router)
--                           3 = Shop (from approval drawings, all by hand)
--                           NULL reads as 1. Can change any time.
--   projects.pipeline_rank  the one priority order (lower = first). NULL =
--                           not ranked yet: sorts after ranked jobs, by due
--                           date. Drag on /pipeline writes it.
--   orgs.pipeline_crew      "people on one job at a time" — turns shop and
--                           install hours into days when Pipeline works back
--                           from the due date (projects.due_date, 141).
--   pipeline_snapshots      one row per org per day: shop-days ready to build
--                           and weeks of engineering in line, written when
--                           someone opens /pipeline, so the two 8-week charts
--                           have a history. Own-org RLS, like eng_pool_order.
--
-- Nothing here moves capacity, the engineering board or the schedule.
-- ============================================================================

BEGIN;

ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS route smallint;
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS pipeline_rank numeric;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_route_check') THEN
    ALTER TABLE public.projects ADD CONSTRAINT projects_route_check CHECK (route IS NULL OR route IN (1, 2, 3));
  END IF;
END $$;

ALTER TABLE public.orgs ADD COLUMN IF NOT EXISTS pipeline_crew smallint NOT NULL DEFAULT 2;

CREATE TABLE IF NOT EXISTS public.pipeline_snapshots (
  org_id         uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  snap_date      date NOT NULL,
  ready_days     numeric NOT NULL DEFAULT 0,
  backlog_weeks  numeric NOT NULL DEFAULT 0,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, snap_date)
);

ALTER TABLE public.pipeline_snapshots ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pipeline_snapshots_own_org ON public.pipeline_snapshots;
CREATE POLICY pipeline_snapshots_own_org ON public.pipeline_snapshots
  FOR ALL TO authenticated
  USING (org_id = public.current_org_id())
  WITH CHECK (org_id = public.current_org_id());

COMMIT;

NOTIFY pgrst, 'reload schema';
