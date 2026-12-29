-- ============================================================================
-- 145 — pto_requests.kind gains 'wfh' (2026-12-29)
-- ============================================================================
-- PTO/unpaid cleanup round (STATE.md 2026-12-29). Andrew: working from home is
-- its own logged kind — the person IS working, so it is paid, spends no PTO,
-- writes no capacity_overrides row and never goes on the accountant list. It
-- is logged so Reports can show the pattern (which weekdays, who).
--
--   kind   'request' | 'call_out' | 'wfh'
--
-- Nothing else changes: pay's CHECK is untouched and 139's columns carry the
-- rest. Idempotent — the old two-value CHECK is dropped and the three-value
-- one added only when the constraint doesn't already allow 'wfh'.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  def text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def
  FROM pg_constraint c
  WHERE c.conname = 'pto_requests_kind_check'
    AND c.conrelid = 'public.pto_requests'::regclass;

  IF def IS NULL OR position('wfh' in def) = 0 THEN
    ALTER TABLE public.pto_requests DROP CONSTRAINT IF EXISTS pto_requests_kind_check;
    ALTER TABLE public.pto_requests
      ADD CONSTRAINT pto_requests_kind_check CHECK (kind IN ('request', 'call_out', 'wfh'));
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
