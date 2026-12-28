ALTER TABLE fee_designation_registry
  MODIFY workflow_type VARCHAR(40) NULL,
  DROP CHECK chk_fee_designation_workflow_type,
  ADD CONSTRAINT chk_fee_designation_workflow_type CHECK (
    workflow_type IS NULL OR workflow_type IN (
      'TRANSCRIPT', 'FINAL_CERTIFICATE', 'ACCEPTANCE',
      'APPLICATION_BASIC', 'APPLICATION_ND', 'APPLICATION_HND'
    )
  );