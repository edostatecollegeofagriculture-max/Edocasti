import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { assertNoUnverifiedBackfillFootprint, withMigrationAdvisoryLock } from '../server/services/migrations';

const events: string[] = [];
const fakeClient = {
  async query(sql: string, values?: unknown[]) {
    events.push(sql.includes('pg_advisory_lock') && !sql.includes('pg_advisory_unlock')
      ? 'lock'
      : sql.includes('pg_advisory_unlock') ? 'unlock' : 'unexpected');
    assert.deepEqual(values, ['edocasti:migration-runner']);
    return { rows: [] };
  },
  release() {
    events.push('release');
  },
};

const value = await withMigrationAdvisoryLock(fakeClient, async () => {
  events.push('operation-start');
  assert.deepEqual(events, ['lock', 'operation-start']);
  events.push('operation-end');
  return 'serialized';
});

assert.equal(value, 'serialized');
assert.deepEqual(events, [
  'lock',
  'operation-start',
  'operation-end',
  'unlock',
  'release',
]);

const failureEvents: string[] = [];
const failingClient = {
  async query(sql: string) {
    failureEvents.push(sql.includes('pg_advisory_unlock') ? 'unlock' : 'lock');
    return { rows: [] };
  },
  release() {
    failureEvents.push('release');
  },
};

await assert.rejects(
  withMigrationAdvisoryLock(failingClient, async () => {
    failureEvents.push('operation');
    throw new Error('synthetic operation failure');
  }),
  /synthetic operation failure/
);
assert.deepEqual(failureEvents, ['lock', 'operation', 'unlock', 'release']);

// A partially present legacy schema must stop backfill instead of being
// treated as proof that the entire migration completed.
await assert.rejects(
  assertNoUnverifiedBackfillFootprint('001_fee_management_schema', async (table) =>
    table === 'fee_catalog'
  ),
  /existing schema footprint detected for 001_fee_management_schema/
);

// A genuinely fresh schema has no footprint and may proceed to normal apply.
await assert.doesNotReject(
  assertNoUnverifiedBackfillFootprint('001_fee_management_schema', async () => false)
);

// Unknown migrations are never inferred as applied from table-name guesses.
await assert.doesNotReject(
  assertNoUnverifiedBackfillFootprint('unknown_migration', async () => true)
);

const source = fs.readFileSync(
  path.resolve(process.cwd(), 'server/services/migrations.ts'),
  'utf8'
);
assert.match(source, /pg_advisory_lock\(hashtextextended/);
assert.match(source, /pg_advisory_unlock\(hashtextextended/);
const allowlistStart = source.indexOf('const ALLOWED_MIGRATIONS');
const allowlistEnd = source.indexOf('];', allowlistStart);
const migrationAllowlist = source.slice(allowlistStart, allowlistEnd);
assert.doesNotMatch(migrationAllowlist, /019_postgres_clearance_records_and_corrections|020_fee_status_corrections_append_only/);
console.log('[PASS] PostgreSQL clearance and fee-correction migrations remain manual-only and outside the automatic allowlist.');
assert.match(source, /complete structural equivalence has not been proven/);
assert.match(source, /Do not delete or alter the ledger row/);
const footprintPreflight = source.indexOf('await assertNoUnverifiedBackfillFootprint(migration.name)');
const ledgerBootstrap = source.indexOf('if (!DRY_RUN) await ensureLedgerTable()');
assert.ok(footprintPreflight >= 0 && ledgerBootstrap > footprintPreflight,
  'Legacy schema footprint checks must run before schema_migrations is created.');
assert.doesNotMatch(
  source,
  /remove the schema_migrations row manually/i,
  'Checksum drift guidance must never recommend deleting a migration ledger row.'
);

console.log('RESULT: migration runner lock, fail-closed backfill and checksum guidance tests passed.');
console.log('No PostgreSQL client was created and no SQL was executed.');
