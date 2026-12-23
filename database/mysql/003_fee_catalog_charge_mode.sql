-- Add persisted fee charging mode. NULL intentionally preserves
-- unknown legacy behaviour until a Super Admin classifies the item.
ALTER TABLE fee_catalog
  ADD COLUMN charge_mode VARCHAR(20) NULL;
ALTER TABLE fee_catalog
  ADD CONSTRAINT chk_fee_catalog_charge_mode
  CHECK (charge_mode IS NULL OR charge_mode IN ('ACADEMIC', 'ON_REQUEST'));
