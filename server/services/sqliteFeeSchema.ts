import type { DatabaseSync } from 'node:sqlite';

export function initializeSqliteFeeSchema(database: DatabaseSync): void {
  database.exec('PRAGMA foreign_keys = ON');

  database.exec(`
    CREATE TABLE IF NOT EXISTS fee_catalog (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      amount NUMERIC NOT NULL CHECK (amount > 0),
      fee_type TEXT NOT NULL CHECK (fee_type IN ('ONE_TIME', 'PER_SESSION')),
      category TEXT NOT NULL CHECK (category IN ('COMPULSORY', 'OPTIONAL')),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      description TEXT NOT NULL DEFAULT '',
      fee_code TEXT,
      charge_mode TEXT CHECK (charge_mode IS NULL OR charge_mode IN ('ACADEMIC', 'ON_REQUEST')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_catalog_code
      ON fee_catalog(fee_code)
      WHERE fee_code IS NOT NULL;

    CREATE TABLE IF NOT EXISTS fee_workflow_assignments (
      id TEXT PRIMARY KEY,
      workflow_key TEXT NOT NULL CHECK (length(trim(workflow_key)) > 0),
      context_key TEXT NOT NULL DEFAULT '',
      fee_catalog_item_id TEXT
        REFERENCES fee_catalog(id) ON DELETE SET NULL,
      is_active INTEGER NOT NULL DEFAULT 1
        CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (workflow_key, context_key)
    );

    CREATE INDEX IF NOT EXISTS idx_fee_workflow_assignments_item
      ON fee_workflow_assignments(fee_catalog_item_id);

    CREATE TABLE IF NOT EXISTS fee_workflow_key_options (
      id TEXT PRIMARY KEY,
      workflow_key TEXT NOT NULL CHECK (length(trim(workflow_key)) > 0),
      context_key TEXT NOT NULL CHECK (length(trim(context_key)) > 0),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (workflow_key, context_key)
    );

    INSERT OR IGNORE INTO fee_workflow_key_options (
      id, workflow_key, context_key, is_active, created_at, updated_at
    )
    SELECT
      lower(hex(randomblob(16))),
      workflow_key,
      context_key,
      1,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    FROM fee_workflow_assignments
    WHERE length(trim(context_key)) > 0;

    CREATE TABLE IF NOT EXISTS fee_designation_registry (
      code TEXT PRIMARY KEY CHECK (length(trim(code)) > 0),
      display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
      description TEXT NOT NULL DEFAULT '',
      workflow_type TEXT UNIQUE CHECK (workflow_type IS NULL OR workflow_type IN (
        'TRANSCRIPT', 'FINAL_CERTIFICATE', 'ACCEPTANCE',
        'APPLICATION_BASIC', 'APPLICATION_ND', 'APPLICATION_HND'
      )),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
      amount NUMERIC CHECK (amount IS NULL OR amount >= 0),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS fee_designation_deletion_tombstones (
  code TEXT PRIMARY KEY,
  deleted_at TEXT NOT NULL,
  deleted_by TEXT NOT NULL
);

DROP TRIGGER IF EXISTS fee_designation_system_no_delete;
CREATE TRIGGER IF NOT EXISTS fee_designation_code_immutable
      BEFORE UPDATE OF code ON fee_designation_registry
      BEGIN
        SELECT RAISE(ABORT, 'Designation codes are immutable');
      END;

INSERT OR IGNORE INTO fee_designation_registry
      (code, display_name, description, workflow_type, is_active, is_system)
    VALUES
      ('TRANSCRIPT_PROCESSING_FEE', 'Transcript Processing Fee', 'Existing transcript document fee designation.', 'TRANSCRIPT', 1, 1),
      ('FINAL_GRADUATION_CERTIFICATE_FEE', 'Final Graduation Certificate Fee', 'Existing final graduation certificate designation.', 'FINAL_CERTIFICATE', 1, 1);

    UPDATE fee_catalog
SET fee_code = NULL, updated_at = CURRENT_TIMESTAMP
WHERE fee_code IN (SELECT code FROM fee_designation_deletion_tombstones);

DELETE FROM fee_designation_registry
WHERE code IN (SELECT code FROM fee_designation_deletion_tombstones);
DROP TRIGGER IF EXISTS fee_designation_catalog_sync_insert;

    DROP TRIGGER IF EXISTS fee_designation_catalog_sync_update;

    -- Legacy designation-to-catalogue backfill removed. Existing Fee Items are preserved.
    CREATE TABLE IF NOT EXISTS program_fee_schedule (
      id TEXT PRIMARY KEY,
      programme_id TEXT NOT NULL,
      session TEXT NOT NULL,
      level TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DRAFT'
        CHECK (status IN ('DRAFT', 'PUBLISHED')),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      published_at TEXT,
      created_by TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_active_program_fee_schedule
      ON program_fee_schedule(programme_id, session, level)
      WHERE is_active = 1;

    CREATE TABLE IF NOT EXISTS program_fee_schedule_items (
      id TEXT PRIMARY KEY,
      schedule_id TEXT NOT NULL
        REFERENCES program_fee_schedule(id) ON DELETE RESTRICT,
      fee_catalog_item_id TEXT NOT NULL
        REFERENCES fee_catalog(id) ON DELETE RESTRICT,
      base_amount_snapshot NUMERIC NOT NULL CHECK (base_amount_snapshot > 0),
      amount_override NUMERIC
        CHECK (amount_override IS NULL OR amount_override > 0),
      fee_name_snapshot TEXT NOT NULL,
      fee_category_snapshot TEXT NOT NULL
        CHECK (fee_category_snapshot IN ('COMPULSORY', 'OPTIONAL')),
      fee_type_snapshot TEXT NOT NULL
        CHECK (fee_type_snapshot IN ('ONE_TIME', 'PER_SESSION')),
      allocation_priority INTEGER NOT NULL DEFAULT 100
        CHECK (allocation_priority >= 0),
      UNIQUE (schedule_id, fee_catalog_item_id)
    );
    
    CREATE TABLE IF NOT EXISTS student_fee_obligations (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL,
      programme_id TEXT NOT NULL,
      session TEXT NOT NULL,
      level TEXT NOT NULL,
      fee_catalog_item_id TEXT NOT NULL
        REFERENCES fee_catalog(id) ON DELETE RESTRICT,
      fee_name_snapshot TEXT NOT NULL,
      fee_category_snapshot TEXT NOT NULL
        CHECK (fee_category_snapshot IN ('COMPULSORY', 'OPTIONAL')),
      fee_type_snapshot TEXT NOT NULL
        CHECK (fee_type_snapshot IN ('ONE_TIME', 'PER_SESSION')),
      allocation_priority_snapshot INTEGER NOT NULL DEFAULT 100
        CHECK (allocation_priority_snapshot >= 0),
      amount_due NUMERIC NOT NULL CHECK (amount_due > 0),
      amount_paid NUMERIC NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
      balance NUMERIC NOT NULL CHECK (balance >= 0),
      status TEXT NOT NULL
        CHECK (status IN ('UNPAID', 'PARTIALLY_PAID', 'PAID')),
      due_date TEXT,
      source TEXT NOT NULL CHECK (source IN ('ADMISSION', 'NEW_SESSION')),
      generated_at TEXT NOT NULL,
      UNIQUE (student_id, fee_catalog_item_id, session),
      UNIQUE (id, fee_catalog_item_id),
      CHECK (amount_paid <= amount_due AND balance = amount_due - amount_paid),
      CHECK (
        (status = 'UNPAID' AND amount_paid = 0 AND balance = amount_due)
        OR
        (status = 'PARTIALLY_PAID' AND amount_paid > 0 AND balance > 0)
        OR
        (status = 'PAID' AND balance = 0 AND amount_paid = amount_due)
      )
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_student_one_time_fee
      ON student_fee_obligations(student_id, fee_catalog_item_id)
      WHERE fee_type_snapshot = 'ONE_TIME';

    CREATE INDEX IF NOT EXISTS idx_obligations_student
      ON student_fee_obligations(student_id);

    CREATE INDEX IF NOT EXISTS idx_obligations_student_session
      ON student_fee_obligations(student_id, session);

    CREATE INDEX IF NOT EXISTS idx_obligations_balance
      ON student_fee_obligations(student_id, balance)
      WHERE balance > 0;

    CREATE TABLE IF NOT EXISTS student_payments (
      id TEXT PRIMARY KEY,
      receipt_number TEXT NOT NULL UNIQUE,
      idempotency_key TEXT NOT NULL UNIQUE,
      student_id TEXT NOT NULL,
      amount NUMERIC NOT NULL CHECK (amount > 0),
      method TEXT NOT NULL,
      recorded_by TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      notes TEXT,
      session TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_student_payments_student
      ON student_payments(student_id, recorded_at DESC);

    CREATE TABLE IF NOT EXISTS student_payment_allocations (
      id TEXT PRIMARY KEY,
      payment_id TEXT NOT NULL
        REFERENCES student_payments(id) ON DELETE RESTRICT,
      obligation_id TEXT NOT NULL
        REFERENCES student_fee_obligations(id) ON DELETE RESTRICT,
      fee_catalog_item_id TEXT NOT NULL
        REFERENCES fee_catalog(id) ON DELETE RESTRICT,
      fee_name_snapshot TEXT NOT NULL,
      fee_category_snapshot TEXT NOT NULL
        CHECK (fee_category_snapshot IN ('COMPULSORY', 'OPTIONAL')),
      amount_allocated NUMERIC NOT NULL CHECK (amount_allocated > 0),
      FOREIGN KEY (obligation_id, fee_catalog_item_id)
        REFERENCES student_fee_obligations(id, fee_catalog_item_id)
        ON DELETE RESTRICT,
      UNIQUE (payment_id, obligation_id)
    );

    CREATE INDEX IF NOT EXISTS idx_payment_allocations_payment
      ON student_payment_allocations(payment_id);

    CREATE INDEX IF NOT EXISTS idx_payment_allocations_obligation
      ON student_payment_allocations(obligation_id);

    CREATE TABLE IF NOT EXISTS admission_fee_activation_ledger (
      application_id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL,
      programme_id TEXT NOT NULL,
      academic_session TEXT NOT NULL,
      level TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'COMPLETED', 'FAILED')),
      activated_by TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      last_error TEXT,
      activated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (
        (status = 'COMPLETED' AND completed_at IS NOT NULL)
        OR
        (status <> 'COMPLETED' AND completed_at IS NULL)
      )
    );

    CREATE INDEX IF NOT EXISTS idx_admission_fee_ledger_status
      ON admission_fee_activation_ledger(status, created_at);

    CREATE INDEX IF NOT EXISTS idx_admission_fee_ledger_student
      ON admission_fee_activation_ledger(student_id, academic_session);

    CREATE TABLE IF NOT EXISTS fee_audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (length(trim(action)) > 0),
      resource_type TEXT NOT NULL
        CHECK (length(trim(resource_type)) > 0),
      resource_id TEXT,
      details TEXT NOT NULL DEFAULT '{}'
        CHECK (json_valid(details) AND json_type(details) = 'object'),
      ip_address TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_fee_audit_created_at
      ON fee_audit_logs(created_at);

    CREATE INDEX IF NOT EXISTS idx_fee_audit_resource
      ON fee_audit_logs(resource_type, resource_id);

    CREATE TRIGGER IF NOT EXISTS fee_audit_no_update
      BEFORE UPDATE ON fee_audit_logs
      BEGIN
        SELECT RAISE(ABORT, 'Fee audit logs cannot be updated');
      END;

    CREATE TRIGGER IF NOT EXISTS fee_audit_no_delete
      BEFORE DELETE ON fee_audit_logs
      BEGIN
        SELECT RAISE(ABORT, 'Fee audit logs cannot be deleted');
      END;
  `);

  // Allow historical schedule items to survive permanent Fee Item deletion.
  const scheduleItemColumns = database.prepare(
    'PRAGMA table_info(program_fee_schedule_items)'
  ).all() as Array<{ name: string; notnull: number }>;

  const scheduleItemForeignKeys = database.prepare(
    'PRAGMA foreign_key_list(program_fee_schedule_items)'
  ).all() as Array<{ table: string; from: string; on_delete: string }>;

  const feeItemReference = scheduleItemForeignKeys.find(
    (foreignKey) =>
      foreignKey.table === 'fee_catalog' &&
      foreignKey.from === 'fee_catalog_item_id'
  );

  const feeItemReferenceColumn = scheduleItemColumns.find(
    (column) => column.name === 'fee_catalog_item_id'
  );

  const scheduleReference = scheduleItemForeignKeys.find(
    (foreignKey) =>
      foreignKey.table === 'program_fee_schedule' &&
      foreignKey.from === 'schedule_id'
  );

  const scheduleReferenceColumn = scheduleItemColumns.find(
    (column) => column.name === 'schedule_id'
  );

  if (
    feeItemReferenceColumn &&
    feeItemReference &&
    scheduleReferenceColumn &&
    scheduleReference &&
    (
      feeItemReferenceColumn.notnull !== 0 ||
      feeItemReference.on_delete.toUpperCase() !== 'SET NULL' ||
      scheduleReferenceColumn.notnull !== 0 ||
      scheduleReference.on_delete.toUpperCase() !== 'SET NULL'
    )
  ) {
    database.exec('BEGIN IMMEDIATE');
    try {
      database.exec(`
        CREATE TABLE program_fee_schedule_items_nullable (
          id TEXT PRIMARY KEY,
          schedule_id TEXT
            REFERENCES program_fee_schedule(id) ON DELETE SET NULL,
          fee_catalog_item_id TEXT
            REFERENCES fee_catalog(id) ON DELETE SET NULL,
          base_amount_snapshot NUMERIC NOT NULL
            CHECK (base_amount_snapshot > 0),
          amount_override NUMERIC
            CHECK (amount_override IS NULL OR amount_override > 0),
          fee_name_snapshot TEXT NOT NULL,
          fee_category_snapshot TEXT NOT NULL
            CHECK (fee_category_snapshot IN ('COMPULSORY', 'OPTIONAL')),
          fee_type_snapshot TEXT NOT NULL
            CHECK (fee_type_snapshot IN ('ONE_TIME', 'PER_SESSION')),
          allocation_priority INTEGER NOT NULL DEFAULT 100
            CHECK (allocation_priority >= 0),
          UNIQUE (schedule_id, fee_catalog_item_id)
        );

        INSERT INTO program_fee_schedule_items_nullable (
          id,
          schedule_id,
          fee_catalog_item_id,
          base_amount_snapshot,
          amount_override,
          fee_name_snapshot,
          fee_category_snapshot,
          fee_type_snapshot,
          allocation_priority
        )
        SELECT
          id,
          schedule_id,
          fee_catalog_item_id,
          base_amount_snapshot,
          amount_override,
          fee_name_snapshot,
          fee_category_snapshot,
          fee_type_snapshot,
          allocation_priority
        FROM program_fee_schedule_items;

        DROP TABLE program_fee_schedule_items;

        ALTER TABLE program_fee_schedule_items_nullable
          RENAME TO program_fee_schedule_items;
      `);

      const foreignKeyViolations = database.prepare(
        'PRAGMA foreign_key_check'
      ).all();

      if (foreignKeyViolations.length > 0) {
        throw new Error(
          'Fee schedule reference migration failed foreign-key validation.'
        );
      }

      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }
  // Upgrade existing designation registries to support custom designations.
  // Existing built-in workflow mappings and configured amounts are preserved.
  const workflowColumnInfo = database.prepare(
    'PRAGMA table_info(fee_designation_registry)'
  ).all() as Array<{ name: string; notnull: number }>;

  const workflowColumn = workflowColumnInfo.find(
    (column) => column.name === 'workflow_type'
  );

  if (workflowColumn?.notnull === 1) {
    const hasAmountColumn = workflowColumnInfo.some(
      (column) => column.name === 'amount'
    );
    const amountSelect = hasAmountColumn ? 'amount' : 'NULL';

    database.exec('BEGIN IMMEDIATE');
    try {
      database.exec(`
        CREATE TABLE fee_designation_registry_custom_workflow (
          code TEXT PRIMARY KEY CHECK (length(trim(code)) > 0),
          display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
          description TEXT NOT NULL DEFAULT '',
          workflow_type TEXT UNIQUE CHECK (workflow_type IS NULL OR workflow_type IN (
            'TRANSCRIPT', 'FINAL_CERTIFICATE', 'ACCEPTANCE',
            'APPLICATION_BASIC', 'APPLICATION_ND', 'APPLICATION_HND'
          )),
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
          is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
          amount NUMERIC CHECK (amount IS NULL OR amount >= 0),
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        INSERT INTO fee_designation_registry_custom_workflow
          (code, display_name, description, workflow_type, is_active,
           is_system, amount, created_at, updated_at)
        SELECT
          code, display_name, description, workflow_type, is_active,
          is_system, ${amountSelect}, created_at, updated_at
        FROM fee_designation_registry;

        DROP TABLE fee_designation_registry;
        ALTER TABLE fee_designation_registry_custom_workflow
          RENAME TO fee_designation_registry;

        CREATE TRIGGER fee_designation_code_immutable
          BEFORE UPDATE OF code ON fee_designation_registry
          BEGIN
            SELECT RAISE(ABORT, 'Designation codes are immutable');
          END;

`);

      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }
  // Forward-compatible upgrade for fee designation amounts.
  const designationColumns = database.prepare(
    'PRAGMA table_info(fee_designation_registry)'
  ).all() as Array<{ name: string }>;

  if (!designationColumns.some((column) => column.name === 'amount')) {
    database.exec(`
      ALTER TABLE fee_designation_registry
      ADD COLUMN amount NUMERIC
      CHECK (amount IS NULL OR amount >= 0)
    `);
  }

  // Stable internal identities preserve system workflow resolution after visible keys are renamed.
  const workflowOptionColumns = database.prepare(
    'PRAGMA table_info(fee_workflow_key_options)'
  ).all() as Array<{ name: string }>;

  if (!workflowOptionColumns.some((column) => column.name === 'system_code')) {
    database.exec(`
      ALTER TABLE fee_workflow_key_options
      ADD COLUMN system_code TEXT
    `);
  }

  database.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_workflow_key_options_system_code
      ON fee_workflow_key_options(system_code)
      WHERE system_code IS NOT NULL;

    UPDATE fee_workflow_key_options
    SET system_code = CASE
      WHEN workflow_key = 'APPLICATION' AND context_key = 'BASIC' THEN 'APPLICATION_BASIC'
      WHEN workflow_key = 'APPLICATION' AND context_key = 'ND' THEN 'APPLICATION_ND'
      WHEN workflow_key = 'APPLICATION' AND context_key = 'HND' THEN 'APPLICATION_HND'
      WHEN workflow_key = 'ACCEPTANCE' AND context_key = 'GENERAL' THEN 'ACCEPTANCE_GENERAL'
      ELSE system_code
    END
    WHERE system_code IS NULL
      AND (
        (workflow_key = 'APPLICATION' AND context_key IN ('BASIC', 'ND', 'HND'))
        OR (workflow_key = 'ACCEPTANCE' AND context_key = 'GENERAL')
      );
  `);
  // Fee amounts are configured exclusively through Fee Items and workflow assignments.

  // Forward-compatible upgrade for databases created before charge_mode existed.
  // NULL deliberately means the legacy item's charging behaviour is unclassified.
  const feeCatalogColumns = database.prepare('PRAGMA table_info(fee_catalog)').all() as Array<{ name: string }>;
  if (!feeCatalogColumns.some((column) => column.name === 'charge_mode')) {
    database.exec(`
      ALTER TABLE fee_catalog
      ADD COLUMN charge_mode TEXT
      CHECK (charge_mode IS NULL OR charge_mode IN ('ACADEMIC', 'ON_REQUEST'))
    `);
  }
}

