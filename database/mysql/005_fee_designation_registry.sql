CREATE TABLE fee_designation_registry (
  code VARCHAR(64) NOT NULL,
  display_name VARCHAR(150) NOT NULL,
  description TEXT NOT NULL,
  workflow_type VARCHAR(40) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  is_system TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (code),
  UNIQUE KEY uq_fee_designation_workflow_type (workflow_type),
  CONSTRAINT chk_fee_designation_workflow_type CHECK (
    workflow_type IS NULL OR workflow_type IN (
      'TRANSCRIPT', 'FINAL_CERTIFICATE', 'ACCEPTANCE',
      'APPLICATION_BASIC', 'APPLICATION_ND', 'APPLICATION_HND'
    )
  ),
  CONSTRAINT chk_fee_designation_active CHECK (is_active IN (0, 1)),
  CONSTRAINT chk_fee_designation_system CHECK (is_system IN (0, 1))
);

CREATE TRIGGER fee_designation_code_immutable
BEFORE UPDATE ON fee_designation_registry
FOR EACH ROW
BEGIN
  IF NEW.code <> OLD.code THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Designation codes are immutable';
  END IF;
END;

CREATE TRIGGER fee_designation_system_no_delete
BEFORE DELETE ON fee_designation_registry
FOR EACH ROW
BEGIN
  IF OLD.is_system = 1 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Built-in designations cannot be deleted';
  END IF;
END;

INSERT INTO fee_designation_registry
(code, display_name, description, workflow_type, is_active, is_system)
VALUES
('TRANSCRIPT_PROCESSING_FEE', 'Transcript Processing Fee', 'Existing transcript document fee designation.', 'TRANSCRIPT', 1, 1),
('FINAL_GRADUATION_CERTIFICATE_FEE', 'Final Graduation Certificate Fee', 'Existing final graduation certificate designation.', 'FINAL_CERTIFICATE', 1, 1),
('ACCEPTANCE_FEE', 'Acceptance Fee', 'Existing acceptance fee designation.', 'ACCEPTANCE', 1, 1),
('APPLICATION_FEE_BASIC', 'Basic Certificate Application Fee', 'Existing basic certificate application designation.', 'APPLICATION_BASIC', 1, 1),
('APPLICATION_FEE_ND', 'ND Application Fee', 'Existing ND application designation.', 'APPLICATION_ND', 1, 1),
('APPLICATION_FEE_HND', 'HND Application Fee', 'Existing HND application designation.', 'APPLICATION_HND', 1, 1);
