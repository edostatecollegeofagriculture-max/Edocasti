import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const repository = fs.readFileSync(path.join(root, 'server/persistence/postgresFeeCorrectionRepository.ts'), 'utf8');
const route = fs.readFileSync(path.join(root, 'server/routes/api.ts'), 'utf8');
const client = fs.readFileSync(path.join(root, 'src/services/api.ts'), 'utf8');
const admin = fs.readFileSync(path.join(root, 'src/views/AdminPortal.tsx'), 'utf8');
const appendOnlyMigration = fs.readFileSync(path.join(root, 'database/migrations/020_fee_status_corrections_append_only.sql'), 'utf8');
const paystackRepository = fs.readFileSync(path.join(root, 'server/services/postgresPaystackRepository.ts'), 'utf8');

assert.match(repository, /withPostgresTransaction/);
assert.match(repository, /function decimalCents[\s\S]*BigInt/);
assert.ok(repository.indexOf('pg_advisory_xact_lock') < repository.indexOf("SET status = 'ABANDONED'"), 'reset must serialize with checkout creation before locking attempts');
assert.ok(repository.indexOf("SET status = 'ABANDONED'") < repository.indexOf('FROM student_fee_obligations'), 'pending attempts must be locked/abandoned before locking the obligation, matching settlement lock order');
assert.ok(paystackRepository.indexOf('pg_advisory_xact_lock') < paystackRepository.indexOf('findByIdempotencyKey(client, params.idempotencyKey, true)'), 'checkout creation must acquire the shared obligation lock before locking attempts');
assert.match(repository, /WHERE id = \$1 AND student_id = \$2\s+FOR UPDATE/);
assert.match(repository, /UPDATE payment_provider_attempts[\s\S]*status = 'ABANDONED'[\s\S]*status = 'PENDING'/);
assert.match(repository, /UPDATE student_fee_obligations[\s\S]*amount_paid = 0[\s\S]*balance = amount_due[\s\S]*status = 'UNPAID'/);
assert.match(repository, /INSERT INTO fee_status_corrections/);
assert.match(repository, /obligation-\$\{obligationId\}/, 'correction key must match the PostgreSQL clearance lookup convention');
assert.match(repository, /amountPaidCents \+ balanceCents !== amountDueCents/, 'amount validation must use exact integer cents');
assert.match(repository, /INSERT INTO fee_audit_logs/);
assert.doesNotMatch(repository, /DELETE FROM student_payments|DELETE FROM student_payment_allocations|UPDATE student_payments|UPDATE student_payment_allocations/);
console.log('[PASS] Fee reset locks one student-owned obligation and validates the selected fee item.');
console.log('[PASS] Reset and checkout serialize; pending attempts are closed before the obligation lock, matching settlement order.');
console.log('[PASS] Amount integrity uses exact integer cents.');
console.log('[PASS] Correction history uses the canonical obligation key and shares the transaction with the audit event.');
console.log('[PASS] Payment and allocation history is never edited or deleted.');

assert.match(appendOnlyMigration, /BEFORE UPDATE OR DELETE ON fee_status_corrections/);
assert.match(appendOnlyMigration, /BEFORE TRUNCATE ON fee_status_corrections/);
assert.match(appendOnlyMigration, /to_regclass\('public\.fee_status_corrections'\)/);
console.log('[PASS] Manual migration 020 protects fee correction history from update, delete and truncate.');

const routeStart = route.indexOf("'/finance/students/:studentId/fee-items/:feeItemId/status-correction'");
const routeEnd = route.indexOf("apiRouter.post('/finance/pay-item'", routeStart);
const routeBlock = route.slice(routeStart, routeEnd);
assert.match(routeBlock, /body\.obligationId/);
assert.match(routeBlock, /resetPostgresFeeObligation/);
assert.doesNotMatch(routeBlock, /POSTGRES_FEE_CORRECTION_REPOSITORY_REQUIRED/);
console.log('[PASS] Super Admin route requires the exact obligation ID and uses the transactional repository.');

assert.match(client, /obligationId\?: string/);
assert.match(client, /JSON\.stringify\(\{ status, reason, obligationId \}\)/);
assert.match(admin, /selectedFeeItem\?\.sourceType === 'OBLIGATION'/);
assert.match(admin, /selectedFeeItem\.sourceId \|\| selectedFeeItem\.id/);
console.log('[PASS] Admin UI forwards the selected ledger obligation identity.');
console.log('RESULT: PostgreSQL fee correction repository contract tests passed (static-only; no database connection or SQL execution).');
