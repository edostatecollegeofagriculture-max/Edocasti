-- Add persisted fee charging mode without guessing legacy configuration.
-- NULL means an existing item still needs Super Admin classification.
BEGIN;
ALTER TABLE fee_catalog
  ADD COLUMN IF NOT EXISTS charge_mode TEXT NULL;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_fee_catalog_charge_mode'
      AND conrelid = 'fee_catalog'::regclass
  ) THEN
    ALTER TABLE fee_catalog
      ADD CONSTRAINT chk_fee_catalog_charge_mode
      CHECK (charge_mode IS NULL OR charge_mode IN ('ACADEMIC', 'ON_REQUEST'));
  END IF;
END $$;
COMMIT;
