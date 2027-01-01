import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const migrationPath = path.resolve(
  process.cwd(),
  'database/migrations/017_paystack_provider_attempts.sql'
);
const migration = fs.readFileSync(migrationPath, 'utf8');
const runner = fs.readFileSync(
  path.resolve(process.cwd(), 'server/services/migrations.ts'),
  'utf8'
);
const contract = fs.readFileSync(
  path.resolve(process.cwd(), 'docs/postgres-paystack-provider-ledger-stage1.md'),
  'utf8'
);

assert.match(migration, /CREATE TABLE payment_provider_attempts/i);
for (const column of [
  'provider_reference',
  'idempotency_key',
  'student_id',
  'obligation_id',
  'amount',
  'currency',
  'email',
  'payment_mode',
  'status',
  'authorization_url',
  'access_code',
  'provider_transaction_id',
  'payment_id',
  'created_at',
  'verified_at',
]) {
  assert.match(migration, new RegExp('\\b' + column + '\\b', 'i'), `Missing ${column}`);
}

for (const constraint of [
  'uq_provider_attempt_reference',
  'uq_provider_attempt_idempotency',
  'uq_provider_transaction_id',
  'uq_provider_attempt_payment',
  'chk_provider_attempt_provider',
  'chk_provider_attempt_amount',
  'chk_provider_attempt_currency',
  'chk_provider_attempt_mode',
  'chk_provider_attempt_status',
  'chk_provider_attempt_transaction_id',
  'chk_provider_attempt_verified_evidence',
]) {
  assert.match(migration, new RegExp(constraint, 'i'), `Missing constraint ${constraint}`);
}

assert.match(migration, /REFERENCES student_fee_obligations\s*\(id\)\s+ON DELETE RESTRICT/i);
assert.match(migration, /REFERENCES student_payments\s*\(id\)\s+ON DELETE RESTRICT/i);
assert.match(migration, /CREATE INDEX idx_provider_attempt_student/i);
assert.match(migration, /CREATE INDEX idx_provider_attempt_obligation/i);
assert.match(migration, /BEGIN\s*;[\s\S]*COMMIT\s*;/i);

// Stage 1 must remain inert at application startup. A future stage may add
// this migration to the allowlist only after repository and route acceptance.
const allowlist = runner.match(/const ALLOWED_MIGRATIONS[\s\S]*?= \[([\s\S]*?)\];/);
assert.ok(allowlist, 'Could not locate migration allowlist');
assert.doesNotMatch(allowlist[1], /017_paystack_provider_attempts/);
assert.match(runner, /ALLOWED_MIGRATIONS/);

for (const required of [
  'not in',
  'student_payment_allocations',
  'SELECT ... FOR UPDATE',
  'server-to-server Paystack verification',
  'does not',
]) {
  assert.ok(contract.toLowerCase().includes(required.toLowerCase()), `Contract is missing: ${required}`);
}

console.log('PostgreSQL Paystack Stage 1 schema and repository-contract checks passed.');
console.log('Static-only test: no PostgreSQL connection was opened and no SQL was executed.');
