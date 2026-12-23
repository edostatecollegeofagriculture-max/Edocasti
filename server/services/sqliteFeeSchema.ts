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
