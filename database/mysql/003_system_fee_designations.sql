-- Proposal only: apply after DBA review, backup and explicit approval.
-- Does not modify fee_catalog, payments, obligations or workflow configuration.
CREATE TABLE system_fee_designations (
  code VARCHAR(64) NOT NULL PRIMARY KEY,
  label VARCHAR(150) NOT NULL,
  scope VARCHAR(20) NOT NULL,
  is_protected BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT chk_system_fee_code CHECK (code REGEXP '^[A-Z0-9_]+$'),
  CONSTRAINT chk_system_fee_label CHECK (CHAR_LENGTH(TRIM(label)) BETWEEN 1 AND 150),
  CONSTRAINT chk_system_fee_scope CHECK (scope IN ('DOCUMENT','ADMISSIONS'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT INTO system_fee_designations (code,label,scope,is_protected,is_active) VALUES
  ('TRANSCRIPT_PROCESSING_FEE','Official Transcript Processing Fee','DOCUMENT',TRUE,TRUE),
  ('FINAL_GRADUATION_CERTIFICATE_FEE','Final Graduation Certificate Issuance Fee','DOCUMENT',TRUE,TRUE),
  ('ACCEPTANCE_FEE','Acceptance Fee','ADMISSIONS',TRUE,TRUE);
