import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const { Pool } = pg;
const DATABASE_NAME = 'edocasti_paystack_test';
const connectionString = (process.env.EDOCASTI_PAYSTACK_TEST_DATABASE_URL || '').trim();

function assertLocalDisposableUrl(value: string): URL {
  assert.ok(
    value,
    'EDOCASTI_PAYSTACK_TEST_DATABASE_URL is required. This test never falls back to DATABASE_URL.'
  );
  const parsed = new URL(value);
  assert.ok(
    ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname),
    'Refusing to connect to a remote PostgreSQL host. Use a local disposable database only.'
  );
  assert.equal(
    parsed.pathname,
    `/${DATABASE_NAME}`,
    `Refusing to run unless the database is exactly ${DATABASE_NAME}.`
  );
  assert.equal(parsed.search, '', 'Connection URL query parameters are not accepted by this isolated test.');
  return parsed;
}

assertLocalDisposableUrl(connectionString);
process.env.NODE_ENV = 'test';
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = DATABASE_NAME;

const pool = new Pool({
  connectionString,
  max: 8,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 10000,
  ssl: false,
});

let resetRepositoryPoolOverride: (() => void) | null = null;

const migration = (name: string) => fs.readFileSync(
  path.resolve(process.cwd(), 'database/migrations', name),
  'utf8'
);

async function expectConflict(operation: () => Promise<unknown>, label: string): Promise<void> {
  await assert.rejects(operation, (error: any) => {
    assert.equal(error?.statusCode, 409, `${label}: expected HTTP-style conflict status.`);
    assert.equal(error?.code, 'PAYSTACK_ATTEMPT_CONFLICT', `${label}: expected repository conflict code.`);
    return true;
  });
}

async function main(): Promise<void> {
  const identity = await pool.query('SELECT current_database() AS database_name');
  assert.equal(identity.rows[0]?.database_name, DATABASE_NAME);

  const existing = await pool.query(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
  );
  assert.equal(
    existing.rowCount,
    0,
    'The disposable integration database must be empty. Refusing to alter or overwrite existing tables.'
  );

  // Apply only the prerequisite fee schema and the explicitly scoped provider-attempt
  // migration to this exact local disposable database. Nothing is applied to Neon.
  await pool.query(migration('001_fee_management_schema.sql'));
  await pool.query(migration('002_fee_audit_logs.sql'));
  await pool.query(migration('017_paystack_provider_attempts.sql'));

  const { setPgPoolOverrideForTesting } = await import('../server/neon.ts');
  setPgPoolOverrideForTesting(pool);
  resetRepositoryPoolOverride = () => setPgPoolOverrideForTesting(null);

  const repository = await import('../server/services/postgresPaystackRepository.ts');
  const actorUserId = 'integration-test-bursary-actor';
  const studentId = 'integration-test-student-001';
  const obligationId = 'integration-test-obligation-001';
  const reference = 'EDOCASTI-PG-INT-0001';
  const idempotencyKey = 'pg-integration-key-0001';

  await pool.query(
    `INSERT INTO fee_catalog
      (id, name, amount, fee_type, category, is_active, description, created_at, updated_at)
     VALUES ('integration-fee', 'Integration fee', 5000, 'ONE_TIME', 'COMPULSORY', TRUE, '', NOW(), NOW())`
  );
  await pool.query(
    `INSERT INTO student_fee_obligations
      (id, student_id, programme_id, session, level, fee_catalog_item_id,
       fee_name_snapshot, fee_category_snapshot, fee_type_snapshot,
       allocation_priority_snapshot, amount_due, amount_paid, balance, status,
       due_date, source, generated_at)
     VALUES ($1, $2, 'integration-programme', '2026/2027', 'ND1', 'integration-fee',
       'Integration fee', 'COMPULSORY', 'ONE_TIME', 100,
       5000, 0, 5000, 'UNPAID', NULL, 'ADMISSION', NOW())`,
    [obligationId, studentId]
  );

  const input = {
    reference,
    idempotencyKey,
    studentId,
    actorUserId,
    obligationId,
    amount: 5000,
    email: 'student@example.invalid',
    mode: 'test' as const,
    ipAddress: '127.0.0.1',
  };

  const created = await repository.createOrReusePostgresPaystackAttempt(input);
  assert.equal(created.reused, false);
  assert.equal(created.attempt.status, 'PENDING');
  assert.equal(created.attempt.reference, reference);
  console.log('[PASS] Creates a PENDING provider attempt and writes its audit event.');

  const reused = await repository.createOrReusePostgresPaystackAttempt(input);
  assert.equal(reused.reused, true);
  assert.equal(reused.attempt.id, created.attempt.id);
  const byReference = await repository.getPostgresPaystackAttempt(reference);
  assert.equal(byReference?.id, created.attempt.id);
  console.log('[PASS] Exact idempotent retry reuses the same attempt; lookup returns it.');

  await expectConflict(
    () => repository.createOrReusePostgresPaystackAttempt({
      ...input,
      amount: 4999,
    }),
    'mismatched amount for existing idempotency key'
  );
  await expectConflict(
    () => repository.createOrReusePostgresPaystackAttempt({
      ...input,
      idempotencyKey: 'pg-integration-key-0002',
      reference: 'EDOCASTI-PG-INT-0002',
      studentId: 'different-student',
    }),
    'student does not own obligation'
  );
  await expectConflict(
    () => repository.createOrReusePostgresPaystackAttempt({
      ...input,
      idempotencyKey: 'pg-integration-key-0003',
      reference: 'EDOCASTI-PG-INT-0003',
      amount: 4999,
    }),
    'amount differs from obligation balance'
  );
  console.log('[PASS] Rejects idempotency payload mismatch, wrong student ownership, and stale/wrong amount.');

  await expectConflict(
    () => repository.createOrReusePostgresPaystackAttempt({
      ...input,
      idempotencyKey: 'pg-integration-key-0004',
    }),
    'duplicate provider reference'
  );
  console.log('[PASS] Duplicate provider reference cannot be assigned to another idempotency key.');

  const checkoutUrl = 'https://checkout.paystack.com/integration-test';
  const checkout = await repository.updatePostgresPaystackAttemptCheckout(
    reference,
    checkoutUrl,
    'integration-access-code'
  );
  assert.equal(checkout.authorizationUrl, checkoutUrl);
  assert.equal(checkout.accessCode, 'integration-access-code');
  await expectConflict(
    () => repository.updatePostgresPaystackAttemptCheckout(
      reference,
      'https://checkout.paystack.com/different-url',
      'different-access-code'
    ),
    'checkout URL replacement'
  );
  await assert.rejects(
    () => repository.updatePostgresPaystackAttemptCheckout(
      reference,
      'http://checkout.paystack.com/insecure',
      null
    ),
    /must use HTTPS/
  );
  console.log('[PASS] Checkout details require HTTPS and a different stored URL cannot overwrite the original.');

  // Prove a failure in the audit write rolls back the preceding attempt insert.
  await pool.query(`
    CREATE FUNCTION integration_reject_paystack_audit() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.action = 'PAYSTACK_ATTEMPT_CREATED' THEN
        RAISE EXCEPTION 'intentional integration rollback test';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER integration_reject_paystack_audit
      BEFORE INSERT ON fee_audit_logs
      FOR EACH ROW EXECUTE FUNCTION integration_reject_paystack_audit();
  `);
  await assert.rejects(
    () => repository.createOrReusePostgresPaystackAttempt({
      ...input,
      reference: 'EDOCASTI-PG-ROLLBACK-0001',
      idempotencyKey: 'pg-integration-rollback-0001',
    }),
    /intentional integration rollback test/
  );
  await pool.query('DROP TRIGGER integration_reject_paystack_audit ON fee_audit_logs');
  await pool.query('DROP FUNCTION integration_reject_paystack_audit()');
  const rolledBack = await pool.query(
    'SELECT COUNT(*)::int AS count FROM payment_provider_attempts WHERE provider_reference = $1',
    ['EDOCASTI-PG-ROLLBACK-0001']
  );
  assert.equal(rolledBack.rows[0]?.count, 0);
  console.log('[PASS] Audit failure rolls back the attempt insert atomically.');

  // Two independent pooled connections race on the same reference/idempotency key.
  const concurrentInput = {
    ...input,
    reference: 'EDOCASTI-PG-CONCURRENT-0001',
    idempotencyKey: 'pg-integration-concurrent-0001',
  };
  const concurrent = await Promise.all([
    repository.createOrReusePostgresPaystackAttempt(concurrentInput),
    repository.createOrReusePostgresPaystackAttempt(concurrentInput),
  ]);
  assert.equal(concurrent[0].attempt.id, concurrent[1].attempt.id);
  assert.equal(concurrent.filter((result: any) => result.reused === false).length, 1);
  assert.equal(concurrent.filter((result: any) => result.reused === true).length, 1);
  const concurrentCount = await pool.query(
    'SELECT COUNT(*)::int AS count FROM payment_provider_attempts WHERE provider_reference = $1',
    [concurrentInput.reference]
  );
  assert.equal(concurrentCount.rows[0]?.count, 1);
  console.log('[PASS] Concurrent identical requests create exactly one attempt; the other request reuses it.');

  // Verify node-postgres BIGINT values remain exact strings above Number.MAX_SAFE_INTEGER.
  const largeTransactionId = '9007199254740993';
  await pool.query(
    'UPDATE payment_provider_attempts SET provider_transaction_id = $2::bigint WHERE provider_reference = $1',
    [reference, largeTransactionId]
  );
  const mapped = await repository.getPostgresPaystackAttempt(reference);
  assert.equal(mapped?.providerTransactionId, largeTransactionId);
  console.log('[PASS] BIGINT provider transaction identifiers retain exact string precision.');

  // Exercise database-level uniqueness for provider transaction IDs and payment links.
  await pool.query(
    `INSERT INTO student_payments
      (id, receipt_number, idempotency_key, student_id, amount, method,
       recorded_by, recorded_at, notes, session)
     VALUES ('integration-payment-001', 'INT-RECEIPT-001', 'INT-PAYMENT-IDEM-001',
       $1, 5000, 'PAYSTACK', $2, NOW(), 'schema constraint fixture', '2026/2027')`,
    [studentId, actorUserId]
  );
  await pool.query(
    `UPDATE payment_provider_attempts
        SET status = 'VERIFIED', payment_id = 'integration-payment-001', verified_at = NOW()
      WHERE provider_reference = $1`,
    [reference]
  );
  await assert.rejects(
    () => pool.query(
      `INSERT INTO payment_provider_attempts
        (id, provider, provider_reference, idempotency_key, student_id, obligation_id,
         amount, currency, email, payment_mode, status, provider_transaction_id)
       VALUES ('integration-duplicate-tx', 'PAYSTACK', 'EDOCASTI-PG-DUP-TX',
         'pg-integration-duplicate-tx', $1, $2, 5000, 'NGN',
         'student@example.invalid', 'test', 'PENDING', $3::bigint)`,
      [studentId, obligationId, largeTransactionId]
    ),
    (error: any) => error?.code === '23505'
  );
  await assert.rejects(
    () => pool.query(
      `INSERT INTO payment_provider_attempts
        (id, provider, provider_reference, idempotency_key, student_id, obligation_id,
         amount, currency, email, payment_mode, status, provider_transaction_id,
         payment_id, verified_at)
       VALUES ('integration-duplicate-payment', 'PAYSTACK', 'EDOCASTI-PG-DUP-PAYMENT',
         'pg-integration-duplicate-payment', $1, $2, 5000, 'NGN',
         'student@example.invalid', 'test', 'VERIFIED', 9007199254740994,
         'integration-payment-001', NOW())`,
      [studentId, obligationId]
    ),
    (error: any) => error?.code === '23505'
  );
  console.log('[PASS] PostgreSQL uniqueness constraints reject duplicate provider transaction IDs and payment links.');

  const closed = await repository.closePostgresPaystackAttempt(
    concurrentInput.reference,
    'ABANDONED',
    actorUserId,
    '127.0.0.1'
  );
  assert.equal(closed.status, 'ABANDONED');
  const closedAgain = await repository.closePostgresPaystackAttempt(
    concurrentInput.reference,
    'ABANDONED',
    actorUserId,
    '127.0.0.1'
  );
  assert.equal(closedAgain.status, 'ABANDONED');
  await expectConflict(
    () => repository.createOrReusePostgresPaystackAttempt(concurrentInput),
    'closed attempt reuse'
  );
  await expectConflict(
    () => repository.closePostgresPaystackAttempt(
      concurrentInput.reference,
      'FAILED',
      actorUserId
    ),
    'closed attempt downgrade'
  );
  console.log('[PASS] Closing is idempotent; closed attempts cannot be reopened or downgraded.');

  const auditCount = await pool.query(
    `SELECT COUNT(*)::int AS count FROM fee_audit_logs
      WHERE resource_type = 'PAYSTACK_PROVIDER_ATTEMPT'`
  );
  assert.ok(auditCount.rows[0]?.count >= 3, 'Expected lifecycle audit records.');
  await assert.rejects(
    () => pool.query(
      `UPDATE fee_audit_logs SET action = 'tampered'
        WHERE resource_type = 'PAYSTACK_PROVIDER_ATTEMPT'`
    ),
    /immutable|cannot be changed/i
  );
  console.log('[PASS] Attempt lifecycle audit events exist and audit rows reject mutation.');

  resetRepositoryPoolOverride?.();
  resetRepositoryPoolOverride = null;
  console.log('RESULT: isolated PostgreSQL Paystack repository integration tests passed.');
}

main()
  .then(async () => {
    await pool.end();
    process.exit(0);
  })
  .catch(async (error) => {
    console.error('RESULT: isolated PostgreSQL Paystack repository integration tests failed.');
    console.error(error);
    resetRepositoryPoolOverride?.();
    resetRepositoryPoolOverride = null;
    await pool.end().catch(() => {});
    process.exit(1);
  });
