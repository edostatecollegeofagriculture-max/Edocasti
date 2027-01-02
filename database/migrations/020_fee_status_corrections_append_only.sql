-- EDOCASTI PostgreSQL fee-correction history protection.
-- Manual migration only. Requires migration 019.
-- Do not add to the automatic startup/request migration allowlist.

BEGIN;

DO $migration$
BEGIN
  IF to_regclass('public.fee_status_corrections') IS NULL THEN
    RAISE EXCEPTION 'fee_status_corrections is missing; apply migration 019 first.';
  END IF;
END
$migration$;

CREATE OR REPLACE FUNCTION prevent_fee_status_correction_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'Fee status correction history is append-only and cannot be changed or deleted.';
END;
$function$;

DROP TRIGGER IF EXISTS trg_fee_status_corrections_immutable ON fee_status_corrections;
CREATE TRIGGER trg_fee_status_corrections_immutable
BEFORE UPDATE OR DELETE ON fee_status_corrections
FOR EACH ROW
EXECUTE FUNCTION prevent_fee_status_correction_mutation();

DROP TRIGGER IF EXISTS trg_fee_status_corrections_no_truncate ON fee_status_corrections;
CREATE TRIGGER trg_fee_status_corrections_no_truncate
BEFORE TRUNCATE ON fee_status_corrections
FOR EACH STATEMENT
EXECUTE FUNCTION prevent_fee_status_correction_mutation();

COMMENT ON FUNCTION prevent_fee_status_correction_mutation() IS
  'Protects fee correction history as append-only administrative audit evidence.';

COMMIT;
