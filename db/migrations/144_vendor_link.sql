-- ============================================================================
-- 144 — vendor database: link the material ledger to `vendors` (2026-12-07)
-- ============================================================================
-- STATE scoped this as "migration 142: project_expenses.vendor_id". Two facts
-- the code corrects: 142/143 were taken by Pipeline, and there is no
-- `project_expenses` table — the material-spend ledger IS `invoices` (124).
--
-- `vendors` has existed since 001 with every column the /vendors page needs
-- and has never been written (0 rows on prod, 2026-12-07). This adds:
--
--   invoices.vendor_id   uuid NULL → vendors. `vendor_name` text STAYS — it is
--                        what the bill said, and what every reader displays.
--   vendors RLS          083 never touched `vendors` (it is not in that file),
--                        so this sets the standard own-org policy — the 124
--                        shape. Permissive policies OR together, so if one
--                        already exists this can only match the caller's org.
--   one vendor per name  unique on (org, lower/trimmed/space-collapsed name),
--                        the SAME rule lib/vendor-match.vendorKey applies, so
--                        "ABC Supply" and "abc  supply " cannot fork even if
--                        two people save at once.
--
-- No backfill here — run scripts/backfill-vendors.mjs after (dry run first; it
-- prints counts). Additive and idempotent; rewrites no row.
-- ============================================================================

BEGIN;

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS vendor_id uuid NULL REFERENCES public.vendors(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_vendor ON public.invoices(vendor_id);

CREATE UNIQUE INDEX IF NOT EXISTS vendors_org_name_key
  ON public.vendors (org_id, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')));

COMMENT ON COLUMN public.invoices.vendor_id IS
  'The vendors row this bill belongs to (144). Stamped on save by '
  'lib/vendors.ensureVendor; vendor_name stays as the bill''s own text.';

-- ── RLS ──
ALTER TABLE public.vendors ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vendors_own_org ON public.vendors;
CREATE POLICY vendors_own_org ON public.vendors
  FOR ALL TO authenticated
  USING (org_id = public.current_org_id())
  WITH CHECK (org_id = public.current_org_id());

COMMIT;

NOTIFY pgrst, 'reload schema';
