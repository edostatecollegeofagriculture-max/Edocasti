-- EDOCASTI Document Processing Fees via Bursary Fee Catalog
-- Migration: 012_document_fee_catalog_codes
--
-- Designates stable, unique fee_code identifiers on fee_catalog for:
--   - TRANSCRIPT_PROCESSING_FEE
--   - FINAL_GRADUATION_CERTIFICATE_FEE
--
-- Additive and idempotent: preserves all existing fee_catalog records and
-- legacy invoice/payment history. Does not seed hardcoded fee prices.

BEGIN;

ALTER TABLE fee_catalog
    ADD COLUMN IF NOT EXISTS fee_code TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint
         WHERE conname = 'chk_fee_catalog_fee_code_format'
           AND conrelid = 'fee_catalog'::regclass
    ) THEN
        ALTER TABLE fee_catalog
            ADD CONSTRAINT chk_fee_catalog_fee_code_format
            CHECK (fee_code IS NULL OR fee_code ~ '^[A-Z0-9_]+$');
    END IF;
END $$;

-- Enforce at most one catalog item per designated fee_code while permitting
-- standard catalog items with NULL fee_code.
CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_catalog_fee_code
    ON fee_catalog (fee_code)
    WHERE fee_code IS NOT NULL;

-- Additive snapshot metadata on legacy_invoices (if present) so document
-- invoices can preserve the authoritative catalog identity at issuance time.
DO $$
BEGIN
    IF to_regclass('public.legacy_invoices') IS NOT NULL THEN
        ALTER TABLE legacy_invoices
            ADD COLUMN IF NOT EXISTS fee_catalog_item_id TEXT;
        ALTER TABLE legacy_invoices
            ADD COLUMN IF NOT EXISTS fee_code_snapshot TEXT;
    END IF;
END $$;

COMMIT;
