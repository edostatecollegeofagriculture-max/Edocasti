import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const repository = fs.readFileSync(
  path.resolve(process.cwd(), 'server/services/postgresPaystackRepository.ts'),
  'utf8'
);
const migration = fs.readFileSync(
  path.resolve(process.cwd(), 'database/migrations/017_paystack_provider_attempts.sql'),
  'utf8'
);
const integration = fs.readFileSync(
  path.resolve(process.cwd(), 'scripts/test-postgres-paystack-repository-integration.ts'),
  'utf8'
);
const runner = fs.readFileSync(
  path.resolve(process.cwd(), 'server/services/migrations.ts'),
  'utf8'
);
const paystackRoutes = fs.readFileSync(
  path.resolve(process.cwd(), 'server/routes/paystack.ts'),
  'utf8'
);
const paystackService = fs.readFileSync(
  path.resolve(process.cwd(), 'server/services/paystack.ts'),
  'utf8'
);

for (const method of [
  'createOrReusePostgresPaystackAttempt',
  'getPostgresPaystackAttempt',
  'updatePostgresPaystackAttemptCheckout',
  'closePostgresPaystackAttempt',
  'settleVerifiedPostgresPaystackAttempt',
]) {
  assert.match(repository, new RegExp('export async function ' + method));
}
assert.match(repository, /BEGIN/);
assert.match(repository, /COMMIT/);
assert.match(repository, /ROLLBACK/);
assert.match(repository, /FOR UPDATE/);
assert.match(repository, /student_id\s*\)\s*!==\s*params\.studentId/);
assert.match(repository, /PAYSTACK_ATTEMPT_CREATED/);
assert.match(repository, /PAYSTACK_ATTEMPT_FAILED/);
assert.match(repository, /PAYSTACK_ATTEMPT_ABANDONED/);
assert.match(repository, /parsed\.protocol !== 'https:'/);
assert.match(repository, /current\.authorizationUrl !== authorizationUrl/);
assert.match(repository, /current\.status !== 'PENDING'/);
assert.match(repository, /String\(row\.provider_transaction_id\)/);
assert.match(repository, /provider_transaction_id = \$2::bigint/);
assert.match(repository, /student_payment_allocations/);
assert.match(repository, /PAYSTACK_PAYMENT_SETTLED/);
assert.match(repository, /SELECT \* FROM payment_provider_attempts[\s\S]*?FOR UPDATE/);
assert.match(repository, /UPDATE student_fee_obligations[\s\S]*?balance = 0[\s\S]*?status = 'PAID'/);
assert.match(repository, /PAYSTACK:' \+ reference/);
assert.match(repository, /BigInt\(raw\)/);
assert.match(repository, /const match = \/\^\(\\d\+\)\(\?:\\\.\(\\d\{1,2\}\)\)\?\$\/.exec\(raw\);/);
assert.match(repository, /if \(!\/\^\[1-9\]\\d\{0,18\}\$\/\.test\(raw\)\)/);
assert.match(repository, /9223372036854775807n/);
assert.match(repository, /findByIdempotencyKey\(client, params\.idempotencyKey, false\)/);
assert.match(repository, /SELECT id FROM payment_provider_attempts[\s\S]*?obligation_id = \$1 AND status = 'PENDING'[\s\S]*?FOR UPDATE/);
assert.doesNotMatch(repository, /retryClient/);

assert.match(paystackService, /createIdempotentPaystackReference/);
assert.match(paystackRoutes, /createOrReusePostgresPaystackAttempt/);
assert.match(paystackRoutes, /db\.getDatabaseAdapter\(\) === 'postgres'/);
assert.match(paystackRoutes, /settleVerifiedPostgresPaystackAttempt/);
assert.match(paystackRoutes, /verifyPaystackTransaction\(reference, config\)/);
assert.match(paystackRoutes, /closePostgresPaystackAttempt/);
assert.match(paystackRoutes, /PostgreSQL fee ledger/);
const verifyRoute = paystackRoutes.slice(
  paystackRoutes.indexOf("paystackRouter.get('/verify"),
  paystackRoutes.indexOf("paystackRouter.post('/webhook'")
);
assert.doesNotMatch(verifyRoute, /No matching PostgreSQL Paystack attempt/);
const webhookRoute = paystackRoutes.slice(paystackRoutes.indexOf("paystackRouter.post('/webhook'"));
assert.match(webhookRoute, /getPostgresPaystackAttempt/);
assert.match(webhookRoute, /verifyPaystackTransaction\(reference, config\)/);
assert.match(webhookRoute, /settleVerifiedPostgresPayment\(reference, transaction, config\.mode\)/);
assert.match(integration, /Actual Express route tests against the disposable PostgreSQL schema/);
assert.match(integration, /HTTP initialization rejects unauthenticated/);
assert.match(integration, /HTTP verification enforces attempt ownership/);
assert.match(integration, /HTTP webhook rejects invalid signatures/);
assert.match(integration, /Unexpected mocked Paystack request/);
assert.doesNotMatch(repository, /mysqlFeeRepository|db\.getState\(\)|student_payments\s*\)/);

assert.match(migration, /CREATE TABLE payment_provider_attempts/i);
assert.match(migration, /REFERENCES student_fee_obligations\(id\) ON DELETE RESTRICT/i);
assert.match(migration, /REFERENCES student_payments\(id\) ON DELETE RESTRICT/i);
const allowlist = runner.match(/const ALLOWED_MIGRATIONS[\s\S]*?= \[([\s\S]*?)\];/);
assert.ok(allowlist, 'Could not locate migration allowlist');
assert.doesNotMatch(allowlist[1], /017_paystack_provider_attempts/);

const packageJson = JSON.parse(fs.readFileSync(
  path.resolve(process.cwd(), 'package.json'),
  'utf8'
));

assert.match(integration, /EDOCASTI_PAYSTACK_TEST_DATABASE_URL/);
assert.match(integration, /EDOCASTI_PAYSTACK_NEON_TEST_DATABASE_URL/);
assert.match(integration, /EDOCASTI_PAYSTACK_NEON_TEST_ALLOW_REMOTE/);
assert.match(integration, /EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_HOST/);
assert.match(integration, /EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_DATABASE_NAME/);
assert.match(integration, /EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_USER/);
assert.doesNotMatch(integration, /process\.env\.DATABASE_URL/);
assert.match(integration, /edocasti_paystack_test/);
assert.match(integration, /localhost/);
assert.match(integration, /endsWith\('\.neon\.tech'\)/);
assert.match(integration, /rejectUnauthorized: true/);
assert.match(integration, /Refusing to alter or overwrite existing tables/);
assert.match(integration, /017_paystack_provider_attempts\.sql/);
assert.ok(packageJson.scripts['test:postgres-paystack-repository-integration']);
assert.ok(!packageJson.scripts['test:all'].includes('test:postgres-paystack-repository-integration'));
console.log('PostgreSQL Paystack repository static contract checks passed.');
console.log('Static-only test: no PostgreSQL connection was opened and no SQL was executed.');
