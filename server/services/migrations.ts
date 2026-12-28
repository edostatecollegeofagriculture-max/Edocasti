// ============================================================================
// EDOCASTI Migration Runner
// ============================================================================
// Applies SQL migrations from database/migrations/ in a deterministic order,
// tracking applied migrations in a schema_migrations ledger table.
//
// Safety guarantees:
//   1. Each migration runs inside its own transaction (BEGIN/COMMIT/ROLLBACK).
//   2. Checksums prevent silent drift: if a migration file was edited after
//      being applied, the runner refuses to start.
//   3. Auto-backfill on first run: if schema_migrations is empty but known
//      tables already exist (e.g. an operator ran SQL by hand), the runner
//      records those migrations as applied WITHOUT re-running them.
//   4. Fail-hard on any error: throws, which causes server.ts to abort.
//   5. Dry-run mode via EDOCASTI_MIGRATIONS_DRY_RUN=true.
//
// Migration allowlist:
//   Only migrations listed in ALLOWED_MIGRATIONS are considered. Others
//   (006-010, academic progression) are intentionally deferred until their
//   data paths are migrated from the JSON store.
// ============================================================================

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getPgClient, isPostgresConfigured } from '../neon';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'database', 'migrations');

/**
 * Ordered allowlist of migrations to apply.
 * Files not listed here are ignored entirely by the runner.
 * To enable a new migration, add its filename (without .sql) to this list.
 *
 * Migrations 006-010 remain deferred pending their required data-path work.
 * Migration 011 is included because the durable application-state table is
 * part of the staging persistence boundary. Existing installations are
 * backfilled only after strict structural schema validation.
 */
const ALLOWED_MIGRATIONS: readonly string[] = [
  '001_fee_management_schema',
  '002_fee_audit_logs',
  '003_fee_schedule_amount_snapshot',
  '004_admission_activation_ledger',
  '005_payment_allocation_scope',
  '011_staging_durable_application_state',
  '012_document_fee_catalog_codes',
  '013_fee_catalog_charge_mode',
  '014_fee_designation_registry',
  '015_fee_designation_amount',
  '016_fee_designation_custom_workflow',
];

/**
 * Backfill map: for each migration, a list of tables/columns whose existence
 * proves the migration already ran. Used only on first run when the ledger
 * is empty â€” never used to skip a migration on subsequent runs.
 *
 * Format: migrationName -> list of { table, columns? }
 * If ALL of the listed checks pass, the migration is backfilled as applied.
 */
// Migrations 001-005 and 012 do not yet have complete, migration-specific
// structural fingerprints. A table/column presence check is not sufficient
// evidence to mark them applied. If any footprint exists while the ledger is
// empty, stop for DBA-led schema reconciliation rather than guessing.
const BACKFILL_FOOTPRINTS: Record<string, string[]> = {
  '001_fee_management_schema': [
    'fee_catalog', 'program_fee_schedule', 'program_fee_schedule_items',
    'student_fee_obligations', 'student_payments', 'student_payment_allocations',
  ],
  '002_fee_audit_logs': ['fee_audit_logs'],
  '003_fee_schedule_amount_snapshot': ['program_fee_schedule_items'],
  '004_admission_activation_ledger': ['admission_fee_activation_ledger'],
  '005_payment_allocation_scope': ['student_payments'],
  '012_document_fee_catalog_codes': ['fee_catalog'],
};

const DRY_RUN = process.env.EDOCASTI_MIGRATIONS_DRY_RUN === 'true';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface MigrationFile {
  name: string;
  filePath: string;
  sql: string;
  checksum: string;
}

interface AppliedRow {
  name: string;
  checksum: string;
  applied_at: string;
  backfilled: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function loadMigrationFile(name: string): MigrationFile {
  const filePath = path.join(MIGRATIONS_DIR, `${name}.sql`);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Migration file missing: ${filePath}`);
  }
  const sql = fs.readFileSync(filePath, 'utf8');
  return { name, filePath, sql, checksum: sha256(sql) };
}

async function tableExists(table: string): Promise<boolean> {
  const client = await getPgClient();
  if (!client) throw new Error('getPgClient returned null during migration backfill');
  try {
    const res = await client.query(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = $1`,
      [table]
    );
    return (res.rows?.length || 0) > 0;
  } finally {
    client.release();
  }
}

async function columnExists(table: string, column: string): Promise<boolean> {
  const client = await getPgClient();
  if (!client) throw new Error('getPgClient returned null during migration backfill');
  try {
    const res = await client.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
      [table, column]
    );
    return (res.rows?.length || 0) > 0;
  } finally {
    client.release();
  }
}

async function ensureLedgerTable(): Promise<void> {
  const client = await getPgClient();
  if (!client) throw new Error('getPgClient returned null while creating schema_migrations');
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name          TEXT PRIMARY KEY,
        checksum      TEXT NOT NULL,
        applied_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        backfilled    BOOLEAN NOT NULL DEFAULT FALSE
      )
    `);
  } finally {
    client.release();
  }
}

async function readApplied(): Promise<Map<string, AppliedRow>> {
  const client = await getPgClient();
  if (!client) throw new Error('getPgClient returned null while reading schema_migrations');
  try {
    const res = await client.query(
      `SELECT name, checksum, applied_at, backfilled FROM schema_migrations`
    );
    const map = new Map<string, AppliedRow>();
    for (const row of res.rows || []) {
      map.set(String(row.name), {
        name: String(row.name),
        checksum: String(row.checksum),
        applied_at: String(row.applied_at),
        backfilled: Boolean(row.backfilled),
      });
    }
    return map;
  } finally {
    client.release();
  }
}

async function recordMigration(
  name: string,
  checksum: string,
  backfilled: boolean
): Promise<void> {
  const client = await getPgClient();
  if (!client) throw new Error('getPgClient returned null while recording migration');
  try {
    await client.query(
      `INSERT INTO schema_migrations (name, checksum, backfilled)
       VALUES ($1, $2, $3)
       ON CONFLICT (name) DO NOTHING`,
      [name, checksum, backfilled]
    );
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Backfill: detect pre-existing schema and record it as already applied
// ---------------------------------------------------------------------------

async function applicationStateSchemaIsValid(): Promise<boolean | null> {
  // This is evidence-only inspection. It must never create or alter the table.
  if (!(await tableExists('ecasti_application_state'))) return null;

  const client = await getPgClient();
  if (!client) {
    throw new Error(
      '[EDOCASTI] Migrations: unable to inspect application-state schema.'
    );
  }

  try {
    const columnResult = await client.query(`
      SELECT
        a.attname AS column_name,
        format_type(a.atttypid, a.atttypmod) AS data_type,
        a.attnotnull AS not_null,
        pg_get_expr(ad.adbin, ad.adrelid) AS default_expression
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attrdef ad
        ON ad.adrelid = a.attrelid
       AND ad.adnum = a.attnum
      WHERE n.nspname = 'public'
        AND c.relname = 'ecasti_application_state'
        AND c.relkind IN ('r', 'p')
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY a.attnum
    `);

    const expectedColumns: Record<string, {
      type: string;
      defaultValues: string[];
    }> = {
      singleton_id: {
        type: 'smallint',
        defaultValues: [''],
      },
      state: {
        type: 'jsonb',
        defaultValues: [''],
      },
      revision: {
        type: 'bigint',
        defaultValues: ['1', "'1'::bigint", '1::bigint', "'1'::int8"],
      },
      updated_at: {
        type: 'timestamp with time zone',
        defaultValues: ['now()'],
      },
    };

    const columns = columnResult.rows || [];

    // Require exactly the four columns defined by migration 011.
    if (columns.length !== 4) { throw new Error('[EDOCASTI] Migrations: existing ecasti_application_state table has an invalid schema; refusing to mark migration 011 as applied.'); }

    for (const column of columns) {
      const name = String(column.column_name || '');
      const expected = expectedColumns[name];

      if (!expected) { throw new Error('[EDOCASTI] Migrations: existing ecasti_application_state table has an invalid schema; refusing to mark migration 011 as applied.'); }

      const actualType = String(column.data_type || '').toLowerCase().trim();
      if (actualType !== expected.type) { throw new Error('[EDOCASTI] Migrations: existing ecasti_application_state table has an invalid schema; refusing to mark migration 011 as applied.'); }

      if (column.not_null !== true) { throw new Error('[EDOCASTI] Migrations: existing ecasti_application_state table has an invalid schema; refusing to mark migration 011 as applied.'); }

      const actualDefault = String(
        column.default_expression ?? ''
      ).toLowerCase().replace(/\s+/g, '');

      if (!expected.defaultValues.includes(actualDefault)) { throw new Error('[EDOCASTI] Migrations: existing ecasti_application_state table has an invalid schema; refusing to mark migration 011 as applied.'); }
    }

    const constraintResult = await client.query(`
      SELECT
        con.contype AS constraint_type,
        pg_get_constraintdef(con.oid) AS definition
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = 'ecasti_application_state'
        AND c.relkind IN ('r', 'p')
        AND con.contype IN ('p', 'c')
    `);

    const constraints = (constraintResult.rows || []).map((row: any) => ({
      type: String(row.constraint_type || ''),
      definition: String(row.definition || '')
        .toLowerCase()
        .replace(/\s+/g, ''),
    }));

    const primaryKeys = constraints.filter(
      (constraint) => constraint.type === 'p'
    );

    const normalizedChecks = constraints
      .filter((constraint) => constraint.type === 'c')
      .map((constraint) => constraint.definition);

    // Require exactly one primary key and exactly the two expected checks.
    const schemaValid = (
      constraints.length === 3 &&
      primaryKeys.length === 1 &&
      primaryKeys[0].definition === 'primarykey(singleton_id)' &&
      normalizedChecks.length === 2 &&
      normalizedChecks.includes('check((singleton_id=1))') &&
      normalizedChecks.includes('check((revision>0))')
    );

    if (!schemaValid) {
      throw new Error(
        '[EDOCASTI] Migrations: existing ecasti_application_state table has an invalid schema; refusing to mark migration 011 as applied.'
      );
    }

    return true;
  } finally {
    client.release();
  }
}

export async function assertNoUnverifiedBackfillFootprint(
  name: string,
  exists: (table: string) => Promise<boolean> = tableExists
): Promise<void> {
  const footprint = BACKFILL_FOOTPRINTS[name];
  if (!footprint) return;

  for (const table of footprint) {
    if (await exists(table)) {
      throw new Error(
        `[EDOCASTI] Migrations: existing schema footprint detected for ${name} while the migration ledger is empty. Automatic backfill is disabled because complete structural equivalence has not been proven. Stop and obtain DBA-led schema reconciliation; do not delete or fabricate migration ledger rows.`
      );
    }
  }
}

async function shouldBackfill(name: string): Promise<boolean> {
  // Migration 011 has a dedicated structural validator. Other migrations are
  // deliberately not auto-backfilled until complete schema fingerprints and
  // partial-schema regression fixtures exist.
  if (name === '011_staging_durable_application_state') {
    return (await applicationStateSchemaIsValid()) === true;
  }

  await assertNoUnverifiedBackfillFootprint(name);
  return false;
}

async function backfillExistingSchema(
  pending: MigrationFile[],
  applied: Map<string, AppliedRow>
): Promise<MigrationFile[]> {
  /* MIGRATIONS_BACKFILL_FIX_V3 */
  const stillPending: MigrationFile[] = [];

  for (const mig of pending) {
    if (applied.has(mig.name)) continue;

    const canBackfill = await shouldBackfill(mig.name);
    if (canBackfill) {
      if (DRY_RUN) {
        console.log(
          `[EDOCASTI] Migrations DRY RUN: would backfill ${mig.name} (schema already present)`
        );
      } else {
        await recordMigration(mig.name, mig.checksum, true);
        applied.set(mig.name, {
          name: mig.name,
          checksum: mig.checksum,
          applied_at: new Date().toISOString(),
          backfilled: true,
        });
        console.log(`[EDOCASTI] Migrations: backfilled ${mig.name} (pre-existing schema)`);
      }
    } else {
      stillPending.push(mig);
    }
  }

  return stillPending;
}

/**
 * Migration files historically include their own outer BEGIN/COMMIT statements.
 * pg executes a multi-statement query containing COMMIT as a transaction boundary,
 * which would close the runner's transaction before the schema_migrations insert.
 *
 * Remove only a standalone wrapper at the beginning/end of the file. The original
 * SQL remains unchanged for checksum calculation and drift detection.
 */
function stripOuterTransactionWrapper(sql: string): string {
  const leading = sql.match(
    /^((?:(?:\s+)|(?:--[^\r\n]*(?:\r?\n|$))|(?:\/\*[\s\S]*?\*\/))*)BEGIN\s*;/i
  );
  const trailing = /COMMIT\s*;\s*(?:(?:\s+)|(?:--[^\r\n]*(?:\r?\n|$))|(?:\/\*[\s\S]*?\*\/))*$/i.exec(sql);

  if (!leading && !trailing) return sql;
  if (!leading || !trailing || trailing.index < leading[0].length) {
    throw new Error('[EDOCASTI] Migration has an incomplete or invalid outer transaction wrapper.');
  }

  return sql.slice(0, leading[1].length) +
    sql.slice(leading[0].length, trailing.index);
}

// ---------------------------------------------------------------------------
// Apply a single migration in its own transaction
// ---------------------------------------------------------------------------

async function applyMigration(mig: MigrationFile): Promise<void> {
  const client = await getPgClient();
  if (!client) throw new Error(`getPgClient returned null while applying ${mig.name}`);
  try {
    await client.query('BEGIN');
    try {
      // Keep schema changes and the ledger row inside this same transaction.
      // The migration checksum still covers the untouched source file.
      await client.query(stripOuterTransactionWrapper(mig.sql));
      await client.query(
        `INSERT INTO schema_migrations (name, checksum, backfilled)
         VALUES ($1, $2, FALSE)`,
        [mig.name, mig.checksum]
      );
      await client.query('COMMIT');
      console.log(`[EDOCASTI] Migrations: applied ${mig.name}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

async function runPendingMigrationsWithLock(): Promise<void> {
  console.log(
    `[EDOCASTI] Migrations: starting${DRY_RUN ? ' (DRY RUN - nothing will be written)' : ''}`
  );

  // Inspect schema and migration files before creating a ledger. If an
  // untracked legacy schema is present, fail closed without even bootstrapping
  // schema_migrations as a side effect.
  const ledgerExists = await tableExists('schema_migrations');
  const migrationFiles: MigrationFile[] =
    ALLOWED_MIGRATIONS.map(loadMigrationFile);

  // A ledger entry is not proof that the live table still has the right schema.
  const applicationStateSchemaValid =
    await applicationStateSchemaIsValid();

  const applied = ledgerExists
    ? await readApplied()
    : new Map<string, AppliedRow>();

  if (
    applied.has('011_staging_durable_application_state') &&
    applicationStateSchemaValid !== true
  ) {
    throw new Error(
      '[EDOCASTI] Migrations: migration 011 is recorded as applied, but its application-state table is missing or invalid.'
    );
  }

  // Check for checksum drift on already-applied migrations.
  for (const mig of migrationFiles) {
    const existing = applied.get(mig.name);

    if (existing && existing.checksum !== mig.checksum) {
      throw new Error(
        `[EDOCASTI] Migrations: checksum mismatch for ${mig.name}.\n` +
          `  Recorded:  ${existing.checksum}\n` +
          `  On disk:   ${mig.checksum}\n` +
          `This means the migration file differs from the version recorded at apply time. ` +
          `Startup is blocked. Do not delete or alter the ledger row and do not rerun this migration. ` +
          `Preserve the database and obtain DBA-led checksum and schema reconciliation.`
      );
    }
  }

  const pendingBeforeBackfill = migrationFiles.filter(
    (migration) => !applied.has(migration.name)
  );

  if (!ledgerExists) {
    for (const migration of pendingBeforeBackfill) {
      if (migration.name !== '011_staging_durable_application_state') {
        await assertNoUnverifiedBackfillFootprint(migration.name);
      }
    }

    // Only bootstrap after the empty-ledger schema preflight has passed.
    if (!DRY_RUN) await ensureLedgerTable();
  }

  const pending = await backfillExistingSchema(
    pendingBeforeBackfill,
    applied
  );

  if (pending.length === 0) {
    console.log(
      `[EDOCASTI] Migrations: 0 pending, ${applied.size} already tracked. Schema up to date.`
    );
    return;
  }

  console.log(`[EDOCASTI] Migrations: ${pending.length} pending`);

  for (const mig of pending) {
    if (DRY_RUN) {
      console.log(
        `[EDOCASTI] Migrations DRY RUN: would apply ${mig.name}`
      );
    } else {
      await applyMigration(mig);
    }
  }

  console.log('[EDOCASTI] Migrations: complete.');
}

/**
 * A session-level advisory lock serializes the complete migration decision and
 * apply sequence across application instances. The lock connection is held
 * separately while existing helpers use their normal pooled connections.
 */
export async function withMigrationAdvisoryLock<T>(
  client: {
    query: (sql: string, values?: unknown[]) => Promise<unknown>;
    release: () => void;
  },
  operation: () => Promise<T>
): Promise<T> {
  let acquired = false;
  try {
    await client.query(
      "SELECT pg_advisory_lock(hashtextextended($1, 0))",
      ['edocasti:migration-runner']
    );
    acquired = true;
    return await operation();
  } finally {
    if (acquired) {
      try {
        await client.query(
          "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
          ['edocasti:migration-runner']
        );
      } finally {
        client.release();
      }
    } else {
      client.release();
    }
  }
}

export async function runPendingMigrations(): Promise<void> {
  if (!isPostgresConfigured()) {
    console.log(
      '[EDOCASTI] Migrations: DATABASE_URL not configured; skipping migration runner.'
    );
    return;
  }

  const lockClient = await getPgClient();
  if (!lockClient) {
    throw new Error('[EDOCASTI] Migrations: unable to acquire migration lock connection.');
  }

  await withMigrationAdvisoryLock(lockClient, runPendingMigrationsWithLock);
}
