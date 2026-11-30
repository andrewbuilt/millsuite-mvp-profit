-- ============================================================================
-- 139 — call-outs, unpaid time off, and the accountant list (2026-11-30)
-- ============================================================================
-- Team redesign (STATE.md 2026-11-30). Andrew: a CALL-OUT is last-minute or
-- unpaid time off — anything that isn't a time-off request (sick, delayed
-- travel, …). It comes off available hours right away, and someone has to
-- decide: use PTO, or unpaid (then the accountant adjusts their hours).
--
-- Call-outs are pto_requests rows too, so capacity, balances and history keep
-- ONE source:
--   kind               'request' (asked for ahead, the default) | 'call_out'
--   pay                NULL (not decided / a normal paid request) | 'pto' | 'unpaid'
--   hours              hours out per day for a PART day; NULL = the whole day
--   why                the call-out's reason as picked (Sick, Family, Travel
--                      delay, Car trouble, Other); reason stays the 062 enum
--   logged_by          users.id of the manager who logged the call-out
--   accountant_sent_at when the unpaid time was emailed to the accountant
-- orgs:
--   accountant_email   where "Email accountant" addresses the email
--   pay_period_anchor  any first day of a pay period
--   pay_period_days    pay period length (default 14)
--
-- Additive; every existing row reads as an ordinary paid request. Idempotent.
-- ============================================================================

BEGIN;

ALTER TABLE public.pto_requests ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'request';
ALTER TABLE public.pto_requests ADD COLUMN IF NOT EXISTS pay text;
ALTER TABLE public.pto_requests ADD COLUMN IF NOT EXISTS hours numeric;
ALTER TABLE public.pto_requests ADD COLUMN IF NOT EXISTS why text;
ALTER TABLE public.pto_requests ADD COLUMN IF NOT EXISTS logged_by uuid;
ALTER TABLE public.pto_requests ADD COLUMN IF NOT EXISTS accountant_sent_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pto_requests_kind_check') THEN
    ALTER TABLE public.pto_requests ADD CONSTRAINT pto_requests_kind_check CHECK (kind IN ('request', 'call_out'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pto_requests_pay_check') THEN
    ALTER TABLE public.pto_requests ADD CONSTRAINT pto_requests_pay_check CHECK (pay IS NULL OR pay IN ('pto', 'unpaid'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_pto_requests_unpaid_unsent
  ON public.pto_requests(org_id)
  WHERE pay = 'unpaid' AND accountant_sent_at IS NULL;

ALTER TABLE public.orgs ADD COLUMN IF NOT EXISTS accountant_email text;
ALTER TABLE public.orgs ADD COLUMN IF NOT EXISTS pay_period_anchor date;
ALTER TABLE public.orgs ADD COLUMN IF NOT EXISTS pay_period_days integer NOT NULL DEFAULT 14;

COMMIT;

NOTIFY pgrst, 'reload schema';
