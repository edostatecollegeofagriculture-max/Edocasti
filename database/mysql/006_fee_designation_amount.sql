-- Add configurable amounts to the fee designation registry.
-- Run once after 005_fee_designation_registry.sql.

ALTER TABLE fee_designation_registry
  ADD COLUMN amount DECIMAL(12,2) NULL;

UPDATE fee_designation_registry
SET amount = CASE code
  WHEN 'APPLICATION_FEE_BASIC' THEN 5000.00
  WHEN 'APPLICATION_FEE_ND' THEN 10000.00
  WHEN 'APPLICATION_FEE_HND' THEN 15000.00
  WHEN 'ACCEPTANCE_FEE' THEN 50000.00
  ELSE NULL
END
WHERE amount IS NULL
  AND code IN (
    'APPLICATION_FEE_BASIC',
    'APPLICATION_FEE_ND',
    'APPLICATION_FEE_HND',
    'ACCEPTANCE_FEE'
  );
