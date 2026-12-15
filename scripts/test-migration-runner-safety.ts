import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { withMigrationAdvisoryLock } from '../server/services/migrations';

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

const source = fs.readFileSync(
  path.resolve(process.cwd(), 'server/services/migrations.ts'),
  'utf8'
);
assert.match(source, /pg_advisory_lock\(hashtextextended/);
assert.match(source, /pg_advisory_unlock\(hashtextextended/);
assert.match(source, /complete structural equivalence has not been proven/);
assert.match(source, /Do not delete or alter the ledger row/);
assert.doesNotMatch(
  source,
  /remove the schema_migrations row manually/i,
  'Checksum drift guidance must never recommend deleting a migration ledger row.'
);

console.log('RESULT: migration runner lock, fail-closed backfill and checksum guidance tests passed.');
console.log('No PostgreSQL client was created and no SQL was executed.');
