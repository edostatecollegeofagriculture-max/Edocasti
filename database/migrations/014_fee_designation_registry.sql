BEGIN;

CREATE TABLE IF NOT EXISTS fee_designation_registry (
  code VARCHAR(64) PRIMARY KEY CHECK (length(trim(code)) > 0),
  display_name VARCHAR(150) NOT NULL CHECK (length(trim(display_name)) > 0),
  description TEXT NOT NULL DEFAULT '',
  workflow_type TEXT UNIQUE CHECK (
    workflow_type IN (
      'TRANSCRIPT', 'FINAL_CERTIFICATE', 'ACCEPTANCE',
      'APPLICATION_BASIC', 'APPLICATION_ND', 'APPLICATION_HND'
    )
  ),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE OR REPLACE FUNCTION prevent_fee_designation_code_change()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'Designation codes are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS fee_designation_code_immutable
ON fee_designation_registry;

CREATE TRIGGER fee_designation_code_immutable
BEFORE UPDATE OF code ON fee_designation_registry
FOR EACH ROW EXECUTE FUNCTION prevent_fee_designation_code_change();

CREATE OR REPLACE FUNCTION prevent_fee_designation_system_delete()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.is_system THEN
    RAISE EXCEPTION 'Built-in designations cannot be deleted';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS fee_designation_system_no_delete
ON fee_designation_registry;

CREATE TRIGGER fee_designation_system_no_delete
BEFORE DELETE ON fee_designation_registry
FOR EACH ROW EXECUTE FUNCTION prevent_fee_designation_system_delete();

INSERT INTO fee_designation_registry
(code, display_name, description, workflow_type, is_active, is_system)
VALUES
('TRANSCRIPT_PROCESSING_FEE', 'Transcript Processing Fee', 'Existing transcript document fee designation.', 'TRANSCRIPT', TRUE, TRUE),
('FINAL_GRADUATION_CERTIFICATE_FEE', 'Final Graduation Certificate Fee', 'Existing final graduation certificate designation.', 'FINAL_CERTIFICATE', TRUE, TRUE),
('ACCEPTANCE_FEE', 'Acceptance Fee', 'Existing acceptance fee designation.', 'ACCEPTANCE', TRUE, TRUE),
('APPLICATION_FEE_BASIC', 'Basic Certificate Application Fee', 'Existing basic certificate application designation.', 'APPLICATION_BASIC', TRUE, TRUE),
('APPLICATION_FEE_ND', 'ND Application Fee', 'Existing ND application designation.', 'APPLICATION_ND', TRUE, TRUE),
('APPLICATION_FEE_HND', 'HND Application Fee', 'Existing HND application designation.', 'APPLICATION_HND', TRUE, TRUE)
ON CONFLICT (code) DO NOTHING;

COMMIT;
