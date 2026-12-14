/**
 * One-time migration: JSON state file -> Postgres JSONB envelope.
 *
 * SAFETY:
 *   - Reads the JSON source without modifying it.
 *   - Refuses production execution.
 *   - Requires an exact EDOCASTI_EXPECTED_DATABASE_NAME match.
 *   - Default dry-run performs read-only database queries only.
 *   - Requires --apply before DDL or persistent writes.
 *   - Requires --replace to overwrite an existing state row.
 *   - Uses a transaction, rollback, and canonical JSON verification.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Client } from 'pg';

const ALLOWED_DB_NAMES = new Set([
  'edocasti_pg',
  'ecasti_staging_db',
]);

const DB_FILE = path.resolve(process.cwd(), 'data', 'edocasti_db.json');

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function countCollections(state: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  let total = 0;

  for (const [key, value] of Object.entries(state)) {
    if (Array.isArray(value)) {
      out[key] = value.length;
      total += value.length;
    } else if (value && typeof value === 'object') {
      out[key] = 1;
      total += 1;
    }
  }

  out.__total = total;
  return out;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);

  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};

    for (const key of Object.keys(source).sort()) {
      result[key] = canonicalize(source[key]);
    }

    return result;
  }

  return value;
}

function canonString(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function assertSourceUnchanged(sourceHash: string): void {
  const after = fs.readFileSync(DB_FILE);

  if (sha256(after) !== sourceHash) {
    throw new Error('Source JSON changed during migration; refusing to continue.');
  }
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run with NODE_ENV=production.');
  }

  const apply = process.argv.includes('--apply');
  const replace = process.argv.includes('--replace');

  if (replace && !apply) {
    throw new Error('--replace requires --apply. No changes made.');
  }

  const expectedDatabase = (
    process.env.EDOCASTI_EXPECTED_DATABASE_NAME || ''
  ).trim();

  if (!expectedDatabase) {
    throw new Error(
      'EDOCASTI_EXPECTED_DATABASE_NAME must be explicitly configured.'
    );
  }

  if (!ALLOWED_DB_NAMES.has(expectedDatabase)) {
    throw new Error(
      'EDOCASTI_EXPECTED_DATABASE_NAME is not in the approved database allowlist.'
    );
  }

  const url = (
    process.env.EDOCASTI_LOCAL_DATABASE_URL ||
    process.env.DATABASE_URL ||
    ''
  ).trim();

  if (!url) {
    throw new Error(
      'Neither EDOCASTI_LOCAL_DATABASE_URL nor DATABASE_URL is configured.'
    );
  }

  const client = new Client({ connectionString: url });
  let connected = false;
  let transactionStarted = false;

  try {
    await client.connect();
    connected = true;

    // Verify the actual database before inspecting or modifying application state.
    const identity = await client.query(
      'SELECT current_database() AS database_name'
    );

    const actualDatabase = String(identity.rows[0]?.database_name || '');

    if (actualDatabase !== expectedDatabase) {
      throw new Error(
        `Database identity mismatch. Expected "${expectedDatabase}", received "${actualDatabase}".`
      );
    }

    console.log(`Database identity verified: ${actualDatabase}`);

    if (!fs.existsSync(DB_FILE)) {
      throw new Error(`Source file not found: ${DB_FILE}`);
    }

    const sourceBuffer = fs.readFileSync(DB_FILE);
    const sourceHash = sha256(sourceBuffer);

    const parsed: unknown = JSON.parse(sourceBuffer.toString('utf-8'));

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      throw new Error('Source JSON must contain a top-level object.');
    }

    const sourceState = parsed as Record<string, unknown>;
    const sourceCounts = countCollections(sourceState);

    console.log('\n=== SOURCE ===');
    console.log(`File: ${DB_FILE}`);
    console.log(`SHA256: ${sourceHash}`);
    console.log(`Records: ${sourceCounts.__total}`);

    for (const [key, count] of Object.entries(sourceCounts)) {
      if (key !== '__total') {
        console.log(`  ${key.padEnd(28)} ${count}`);
      }
    }

    // Read-only table existence check. This is safe in dry-run mode.
    const tableCheck = await client.query(
      `SELECT EXISTS (
         SELECT 1
         FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_name = 'ecasti_application_state'
       ) AS exists`
    );

    const tableExists = tableCheck.rows[0]?.exists === true;

    if (!apply) {
      console.log('\n=== DRY-RUN: READ ONLY ===');

      if (!tableExists) {
        console.log('Would create ecasti_application_state.');
        console.log('Would insert the initial application-state row.');
      } else {
        const existing = await client.query(
          `SELECT revision, updated_at
           FROM public.ecasti_application_state
           WHERE singleton_id = 1`
        );

        if (existing.rowCount && !replace) {
          throw new Error(
            `State row already exists (revision ${existing.rows[0].revision}). Use --apply --replace to overwrite.`
          );
        }

        console.log(
          existing.rowCount
            ? `Would replace existing row (revision ${existing.rows[0].revision}).`
            : 'Would insert the initial application-state row.'
        );
      }

      assertSourceUnchanged(sourceHash);

      console.log('No DDL or persistent writes were issued.');
      console.log('Source JSON SHA256 unchanged: YES');
      console.log('Re-run with --apply to authorize changes.');
      return;
    }

    // All DDL and persistent writes are confined to the explicit apply path.
    await client.query('BEGIN');
    transactionStarted = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS public.ecasti_application_state (
        singleton_id SMALLINT PRIMARY KEY CHECK (singleton_id = 1),
        state JSONB NOT NULL,
        revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const existing = await client.query(
      `SELECT revision, updated_at
       FROM public.ecasti_application_state
       WHERE singleton_id = 1`
    );

    if (existing.rowCount && !replace) {
      throw new Error(
        `State row already exists (revision ${existing.rows[0].revision}). Pass --replace to overwrite.`
      );
    }

    let writeResult;

    if (existing.rowCount) {
      writeResult = await client.query(
        `UPDATE public.ecasti_application_state
         SET state = $1::jsonb,
             revision = revision + 1,
             updated_at = NOW()
         WHERE singleton_id = 1
         RETURNING revision`,
        [JSON.stringify(sourceState)]
      );
    } else {
      writeResult = await client.query(
        `INSERT INTO public.ecasti_application_state (singleton_id, state)
         VALUES (1, $1::jsonb)
         RETURNING revision`,
        [JSON.stringify(sourceState)]
      );
    }

    if (writeResult.rowCount !== 1 || writeResult.rows.length !== 1) {
      throw new Error(
        `Expected exactly one inserted or updated row; received ${writeResult.rowCount}.`
      );
    }

    const readBack = await client.query(
      `SELECT state, revision
       FROM public.ecasti_application_state
       WHERE singleton_id = 1`
    );

    if (readBack.rowCount !== 1 || readBack.rows.length !== 1) {
      throw new Error('Could not verify exactly one persisted application-state row.');
    }

    const stored = readBack.rows[0].state as Record<string, unknown>;
    const storedCounts = countCollections(stored);

    const mismatches = Object.keys(sourceCounts).filter(
      key => sourceCounts[key] !== storedCounts[key]
    );

    if (mismatches.length) {
      throw new Error(
        `Record count mismatch after write: ${mismatches.join(', ')}`
      );
    }

    if (canonString(sourceState) !== canonString(stored)) {
      throw new Error(
        'Stored JSON does not match source JSON after canonicalization.'
      );
    }

    assertSourceUnchanged(sourceHash);

    await client.query('COMMIT');
    transactionStarted = false;

    console.log('\n=== COMMITTED ===');
    console.log(`New revision: ${readBack.rows[0].revision}`);
    console.log('Stored records match source: YES');
    console.log('Source JSON SHA256 unchanged: YES');
    console.log('Status: MIGRATION_COMPLETE');
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('[ROLLBACK ERROR]', rollbackError);
      }
      transactionStarted = false;
    }

    throw error;
  } finally {
    if (connected) {
      await client.end();
    }
  }
}

main().catch(error => {
  console.error(
    '\n[FATAL]',
    error instanceof Error ? error.message : String(error)
  );
  process.exitCode = 1;
});