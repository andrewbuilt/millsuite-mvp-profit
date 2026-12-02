-- ============================================================================
-- 143 — projects.pipeline_crew: people on THIS job (2026-12-02)
-- ============================================================================
-- Andrew's first live look at /pipeline: Batia (826 shop hours) read "Late 42
-- days" because the shop-wide "people on one job" (orgs.pipeline_crew, 142,
-- default 2) turned 826h into 52 shop days. Big jobs get more hands. This is
-- the per-job override, set in the Pipeline side panel. NULL = the shop's
-- number. Additive; nothing reads it but /pipeline.
-- ============================================================================

BEGIN;

ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS pipeline_crew smallint;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_pipeline_crew_check') THEN
    ALTER TABLE public.projects ADD CONSTRAINT projects_pipeline_crew_check CHECK (pipeline_crew IS NULL OR pipeline_crew BETWEEN 1 AND 20);
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
