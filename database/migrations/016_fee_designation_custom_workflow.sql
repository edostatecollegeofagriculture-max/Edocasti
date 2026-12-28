BEGIN;

ALTER TABLE fee_designation_registry
  ALTER COLUMN workflow_type DROP NOT NULL;

ALTER TABLE fee_designation_registry
  DROP CONSTRAINT IF EXISTS fee_designation_registry_workflow_type_check;

ALTER TABLE fee_designation_registry
  ADD CONSTRAINT fee_designation_registry_workflow_type_check
  CHECK (
    workflow_type IS NULL OR workflow_type IN (
      'TRANSCRIPT', 'FINAL_CERTIFICATE', 'ACCEPTANCE',
      'APPLICATION_BASIC', 'APPLICATION_ND', 'APPLICATION_HND'
    )
  );

COMMIT;