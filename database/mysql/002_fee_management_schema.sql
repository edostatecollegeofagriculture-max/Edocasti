-- EDOCASTI MySQL fee-management schema proposal.
-- Target: MySQL 8.0.16+ (CHECK constraints enforced).
-- This file is NOT part of automatic startup migrations. It has been executed only in disposable MySQL CI databases.
-- Apply only after DBA review, verified backup, and explicit institutional approval.
-- Core student/programme/user entities remain in the application-state document;
-- their IDs are intentionally not external foreign keys in this schema.

CREATE TABLE fee_catalog (
  id VARCHAR(191) NOT NULL,
  name VARCHAR(255) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  fee_type VARCHAR(20) NOT NULL,
  category VARCHAR(20) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT NOT NULL,
  fee_code VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fee_catalog_fee_code (fee_code),
  CONSTRAINT chk_fee_catalog_amount CHECK (amount > 0),
  CONSTRAINT chk_fee_catalog_type CHECK (fee_type IN ('ONE_TIME', 'PER_SESSION')),
  CONSTRAINT chk_fee_catalog_category CHECK (category IN ('COMPULSORY', 'OPTIONAL')),
  CONSTRAINT chk_fee_catalog_fee_code CHECK (fee_code IS NULL OR fee_code REGEXP '^[A-Z0-9_]+$')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE program_fee_schedule (
  id VARCHAR(191) NOT NULL,
  programme_id VARCHAR(191) NOT NULL,
  session VARCHAR(64) NOT NULL,
  level VARCHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  active_guard TINYINT GENERATED ALWAYS AS (CASE WHEN is_active = TRUE THEN 1 ELSE NULL END) STORED,
  created_at DATETIME(3) NOT NULL,
  published_at DATETIME(3) NULL,
  created_by VARCHAR(191) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_active_program_fee_schedule (programme_id, session, level, active_guard),
  KEY idx_program_fee_schedule_lookup (programme_id, session, level),
  CONSTRAINT chk_program_fee_schedule_status CHECK (status IN ('DRAFT', 'PUBLISHED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE program_fee_schedule_items (
  id VARCHAR(191) NOT NULL,
  schedule_id VARCHAR(191) NOT NULL,
  fee_catalog_item_id VARCHAR(191) NOT NULL,
  amount_override DECIMAL(12,2) NULL,
  base_amount_snapshot DECIMAL(12,2) NOT NULL,
  fee_name_snapshot VARCHAR(255) NOT NULL,
  fee_category_snapshot VARCHAR(20) NOT NULL,
  fee_type_snapshot VARCHAR(20) NOT NULL,
  allocation_priority INT NOT NULL DEFAULT 100,
  PRIMARY KEY (id),
  UNIQUE KEY uq_schedule_fee_item (schedule_id, fee_catalog_item_id),
  CONSTRAINT fk_schedule_item_schedule FOREIGN KEY (schedule_id) REFERENCES program_fee_schedule(id) ON DELETE RESTRICT,
  CONSTRAINT fk_schedule_item_catalog FOREIGN KEY (fee_catalog_item_id) REFERENCES fee_catalog(id) ON DELETE RESTRICT,
  CONSTRAINT chk_schedule_item_override CHECK (amount_override IS NULL OR amount_override > 0),
  CONSTRAINT chk_schedule_item_snapshot CHECK (base_amount_snapshot > 0),
  CONSTRAINT chk_schedule_item_category CHECK (fee_category_snapshot IN ('COMPULSORY', 'OPTIONAL')),
  CONSTRAINT chk_schedule_item_type CHECK (fee_type_snapshot IN ('ONE_TIME', 'PER_SESSION')),
  CONSTRAINT chk_schedule_item_priority CHECK (allocation_priority >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE student_fee_obligations (
  id VARCHAR(191) NOT NULL,
  student_id VARCHAR(191) NOT NULL,
  programme_id VARCHAR(191) NOT NULL,
  session VARCHAR(64) NOT NULL,
  level VARCHAR(64) NOT NULL,
  fee_catalog_item_id VARCHAR(191) NOT NULL,
  fee_name_snapshot VARCHAR(255) NOT NULL,
  fee_category_snapshot VARCHAR(20) NOT NULL,
  fee_type_snapshot VARCHAR(20) NOT NULL,
  allocation_priority_snapshot INT NOT NULL DEFAULT 100,
  amount_due DECIMAL(12,2) NOT NULL,
  amount_paid DECIMAL(12,2) NOT NULL DEFAULT 0,
  balance DECIMAL(12,2) NOT NULL,
  status VARCHAR(20) NOT NULL,
  due_date DATE NULL,
  source VARCHAR(20) NOT NULL,
  generated_at DATETIME(3) NOT NULL,
  one_time_guard TINYINT GENERATED ALWAYS AS (CASE WHEN fee_type_snapshot = 'ONE_TIME' THEN 1 ELSE NULL END) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_student_fee_session (student_id, fee_catalog_item_id, session),
  UNIQUE KEY uq_student_one_time_fee (student_id, fee_catalog_item_id, one_time_guard),
  UNIQUE KEY uq_obligation_id_fee_catalog (id, fee_catalog_item_id),
  KEY idx_obligations_student (student_id),
  KEY idx_obligations_student_session (student_id, session),
  KEY idx_obligations_balance (student_id, balance),
  CONSTRAINT fk_obligation_catalog FOREIGN KEY (fee_catalog_item_id) REFERENCES fee_catalog(id) ON DELETE RESTRICT,
  CONSTRAINT chk_obligation_category CHECK (fee_category_snapshot IN ('COMPULSORY', 'OPTIONAL')),
  CONSTRAINT chk_obligation_type CHECK (fee_type_snapshot IN ('ONE_TIME', 'PER_SESSION')),
  CONSTRAINT chk_obligation_priority CHECK (allocation_priority_snapshot >= 0),
  CONSTRAINT chk_obligation_amounts CHECK (amount_due > 0 AND amount_paid >= 0 AND amount_paid <= amount_due AND balance = amount_due - amount_paid),
  CONSTRAINT chk_obligation_status CHECK (
    (status = 'UNPAID' AND amount_paid = 0 AND balance = amount_due) OR
    (status = 'PARTIALLY_PAID' AND amount_paid > 0 AND balance > 0) OR
    (status = 'PAID' AND balance = 0 AND amount_paid = amount_due)
  ),
  CONSTRAINT chk_obligation_source CHECK (source IN ('ADMISSION', 'NEW_SESSION'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE student_payments (
  id VARCHAR(191) NOT NULL,
  receipt_number VARCHAR(191) NOT NULL,
  idempotency_key VARCHAR(200) NOT NULL,
  student_id VARCHAR(191) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  method VARCHAR(80) NOT NULL,
  recorded_by VARCHAR(191) NOT NULL,
  recorded_at DATETIME(3) NOT NULL,
  notes VARCHAR(500) NULL,
  session VARCHAR(64) NULL,
  allocation_category VARCHAR(20) NULL,
  fee_catalog_item_id VARCHAR(191) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_student_payment_receipt (receipt_number),
  UNIQUE KEY uq_student_payment_idempotency (idempotency_key),
  KEY idx_student_payments_student (student_id, recorded_at),
  CONSTRAINT fk_payment_catalog FOREIGN KEY (fee_catalog_item_id) REFERENCES fee_catalog(id) ON DELETE RESTRICT,
  CONSTRAINT chk_student_payment_amount CHECK (amount > 0),
  CONSTRAINT chk_payment_allocation_category CHECK (allocation_category IS NULL OR allocation_category IN ('COMPULSORY', 'OPTIONAL')),
  CONSTRAINT chk_payment_allocation_scope CHECK (NOT (allocation_category IS NOT NULL AND fee_catalog_item_id IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE student_payment_allocations (
  id VARCHAR(191) NOT NULL,
  payment_id VARCHAR(191) NOT NULL,
  obligation_id VARCHAR(191) NOT NULL,
  fee_catalog_item_id VARCHAR(191) NOT NULL,
  fee_name_snapshot VARCHAR(255) NOT NULL,
  fee_category_snapshot VARCHAR(20) NOT NULL,
  amount_allocated DECIMAL(12,2) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_payment_obligation_allocation (payment_id, obligation_id),
  KEY idx_payment_allocations_payment (payment_id),
  KEY idx_payment_allocations_obligation (obligation_id),
  CONSTRAINT fk_payment_allocation_payment FOREIGN KEY (payment_id) REFERENCES student_payments(id) ON DELETE RESTRICT,
  CONSTRAINT fk_payment_allocation_catalog FOREIGN KEY (fee_catalog_item_id) REFERENCES fee_catalog(id) ON DELETE RESTRICT,
  CONSTRAINT fk_payment_allocation_obligation_fee FOREIGN KEY (obligation_id, fee_catalog_item_id) REFERENCES student_fee_obligations(id, fee_catalog_item_id) ON DELETE RESTRICT,
  CONSTRAINT chk_payment_allocations_fee_category CHECK (fee_category_snapshot IN ('COMPULSORY', 'OPTIONAL')),
  CONSTRAINT chk_payment_allocation_amount CHECK (amount_allocated > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE fee_audit_logs (
  id VARCHAR(191) NOT NULL,
  actor_user_id VARCHAR(191) NOT NULL,
  action VARCHAR(100) NOT NULL,
  resource_type VARCHAR(100) NOT NULL,
  resource_id VARCHAR(191) NULL,
  details JSON NOT NULL,
  ip_address VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_fee_audit_logs_created_at (created_at),
  KEY idx_fee_audit_logs_actor (actor_user_id, created_at),
  KEY idx_fee_audit_logs_resource (resource_type, resource_id, created_at),
  CONSTRAINT chk_fee_audit_action CHECK (CHAR_LENGTH(TRIM(action)) > 0),
  CONSTRAINT chk_fee_audit_resource_type CHECK (CHAR_LENGTH(TRIM(resource_type)) > 0),
  CONSTRAINT chk_fee_audit_details_object CHECK (JSON_TYPE(details) = 'OBJECT')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE admission_fee_activation_ledger (
  application_id VARCHAR(191) NOT NULL,
  student_id VARCHAR(191) NOT NULL,
  programme_id VARCHAR(191) NOT NULL,
  academic_session VARCHAR(64) NOT NULL,
  level VARCHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  activated_by VARCHAR(191) NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  last_error VARCHAR(500) NULL,
  activated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  completed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (application_id),
  KEY idx_admission_fee_ledger_status (status, created_at),
  KEY idx_admission_fee_ledger_student (student_id, academic_session),
  CONSTRAINT chk_admission_fee_status CHECK (status IN ('PENDING', 'COMPLETED', 'FAILED')),
  CONSTRAINT chk_admission_fee_attempts CHECK (attempts >= 0),
  CONSTRAINT chk_admission_fee_completion CHECK (
    (status = 'COMPLETED' AND completed_at IS NOT NULL) OR
    (status <> 'COMPLETED' AND completed_at IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Append-only protection for ordinary UPDATE/DELETE operations.
-- The runtime account must also be denied UPDATE, DELETE, DROP, ALTER, TRIGGER
-- and administrative privileges. MySQL TRUNCATE is privilege-controlled DDL.
CREATE TRIGGER trg_fee_audit_logs_no_update
BEFORE UPDATE ON fee_audit_logs
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Fee audit records are immutable.';

CREATE TRIGGER trg_fee_audit_logs_no_delete
BEFORE DELETE ON fee_audit_logs
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Fee audit records are immutable.';
