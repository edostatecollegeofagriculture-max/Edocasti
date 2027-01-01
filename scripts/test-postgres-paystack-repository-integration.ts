import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const { Pool } = pg;
const DATABASE_NAME = 'edocasti_paystack_test';
const target = (process.env.EDOCASTI_PAYSTACK_TEST_TARGET || 'local').trim();
const localConnectionString = (process.env.EDOCASTI_PAYSTACK_TEST_DATABASE_URL || '').trim();
const neonConnectionString = (process.env.EDOCASTI_PAYSTACK_NEON_TEST_DATABASE_URL || '').trim();
const NEON_TEST_ACK = 'I_ACKNOWLEDGE_THIS_IS_A_DISPOSABLE_NEON_TEST_BRANCH';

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
  assert.equal(parsed.search, '', 'Connection URL query parameters are not accepted by the local test.');
  return parsed;
}

function assertNeonDisposableUrl(value: string): { parsed: URL; safeConnectionString: string } {
  assert.equal(
    process.env.EDOCASTI_PAYSTACK_NEON_TEST_ALLOW_REMOTE,
    NEON_TEST_ACK,
    'Neon test mode requires explicit disposable-branch acknowledgement.'
  );
  assert.ok(value, 'EDOCASTI_PAYSTACK_NEON_TEST_DATABASE_URL is required; DATABASE_URL is never used.');
  const parsed = new URL(value);
  assert.ok(
    parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:',
    'Neon test connection URL must use the PostgreSQL protocol.'
  );
  const expectedHost = (process.env.EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_HOST || '').trim().toLowerCase();
  const expectedDatabase = (process.env.EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_DATABASE_NAME || '').trim();
  const expectedUser = (process.env.EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_USER || '').trim();

  assert.ok(expectedHost, 'Set EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_HOST to the exact Neon test endpoint hostname.');
  assert.ok(expectedDatabase, 'Set EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_DATABASE_NAME explicitly.');
  assert.ok(expectedUser, 'Set EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_USER explicitly.');
  assert.ok(parsed.hostname.endsWith('.neon.tech'), 'Neon test mode accepts only Neon PostgreSQL endpoints.');
  assert.equal(parsed.hostname.toLowerCase(), expectedHost, 'Neon endpoint hostname does not match the separately confirmed expected host.');
  assert.equal(expectedDatabase, DATABASE_NAME, `Expected Neon test database must be exactly ${DATABASE_NAME}.`);
  assert.equal(parsed.pathname, `/${DATABASE_NAME}`, `Refusing to run unless the Neon database is exactly ${DATABASE_NAME}.`);
  assert.equal(decodeURIComponent(parsed.username), expectedUser, 'Neon database role does not match the separately confirmed expected user.');
  assert.ok(parsed.password, 'Neon test connection URL must include its database password.');
  assert.ok(
    parsed.searchParams.get('sslmode') === 'require' || parsed.searchParams.get('sslmode') === 'verify-full',
    'Neon test connection URL must explicitly require TLS.'
  );
  for (const key of parsed.searchParams.keys()) {
    assert.ok(
      key === 'sslmode' || key === 'channel_binding',
      `Unexpected Neon connection parameter: ${key}`
    );
    if (key === 'channel_binding') {
      assert.equal(parsed.searchParams.get(key), 'require', 'Neon channel_binding, when present, must be require.');
    }
  }

  // Remove TLS-related URL parameters so node-postgres cannot replace the
  // explicit certificate-verifying TLS options supplied to Pool below.
  parsed.search = '';
  return { parsed, safeConnectionString: parsed.toString() };
}

assert.ok(
  target === 'local' || target === 'neon',
  'EDOCASTI_PAYSTACK_TEST_TARGET must be either local or neon.'
);
let connectionString: string;
let parsedConnectionUrl: URL;
if (target === 'local') {
  parsedConnectionUrl = assertLocalDisposableUrl(localConnectionString);
  connectionString = localConnectionString;
} else {
  const neon = assertNeonDisposableUrl(neonConnectionString);
  parsedConnectionUrl = neon.parsed;
  connectionString = neon.safeConnectionString;
}

process.env.NODE_ENV = 'test';
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = DATABASE_NAME;

const pool = new Pool({
  connectionString,
  max: 8,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 10000,
  ssl: target === 'neon' ? { rejectUnauthorized: true } : false,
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
  const identity = await pool.query(
    'SELECT current_database() AS database_name, current_user AS database_user, current_setting(\'transaction_read_only\') AS transaction_read_only'
  );
  assert.equal(identity.rows[0]?.database_name, DATABASE_NAME);
  assert.equal(identity.rows[0]?.transaction_read_only, 'off');
  if (target === 'neon') {
    assert.equal(
      identity.rows[0]?.database_user,
      decodeURIComponent(parsedConnectionUrl.username),
      'Connected Neon role does not match the expected test role.'
    );
    console.log('[PASS] Neon endpoint, database, role, TLS configuration and writable-session identity checks passed.');
  }

  const existing = await pool.query(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
  );
  assert.equal(
    existing.rowCount,
    0,
    'The disposable integration database must be empty. Refusing to alter or overwrite existing tables.'
  );

  // Apply only the prerequisite fee schema and explicitly scoped provider-attempt
  // migration to this exact empty disposable database (local PostgreSQL or a dedicated Neon test branch).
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

  // Use a separate student/obligation so this rollback test does not conflict
  // with the first fixture's still-open checkout attempt.
  const rollbackStudentId = 'integration-test-student-rollback';
  const rollbackObligationId = 'integration-test-obligation-rollback';
  await pool.query(
    `INSERT INTO student_fee_obligations
      (id, student_id, programme_id, session, level, fee_catalog_item_id,
       fee_name_snapshot, fee_category_snapshot, fee_type_snapshot,
       allocation_priority_snapshot, amount_due, amount_paid, balance, status,
       due_date, source, generated_at)
     VALUES ($1, $2, 'integration-programme', '2026/2027', 'ND1', 'integration-fee',
       'Integration fee', 'COMPULSORY', 'ONE_TIME', 100,
       5000, 0, 5000, 'UNPAID', NULL, 'ADMISSION', NOW())`,
    [rollbackObligationId, rollbackStudentId]
  );

  // Prove a failure in the audit write rolls back the preceding attempt insert.
  await pool.query(`
    CREATE FUNCTION integration_reject_paystack_audit() RETURNS trigger
    LANGUAGE plpgsql AS $integration$
    BEGIN
      IF NEW.action = 'PAYSTACK_ATTEMPT_CREATED' THEN
        RAISE EXCEPTION 'intentional integration rollback test';
      END IF;
      RETURN NEW;
    END;
    $integration$;
    CREATE TRIGGER integration_reject_paystack_audit
      BEFORE INSERT ON fee_audit_logs
      FOR EACH ROW EXECUTE FUNCTION integration_reject_paystack_audit();
  `);
  await assert.rejects(
    () => repository.createOrReusePostgresPaystackAttempt({
      ...input,
      studentId: rollbackStudentId,
      obligationId: rollbackObligationId,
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

  // Retire the first attempt so the concurrent-create test can exercise a new key
  // against the same obligation without violating the one-open-checkout rule.
  await repository.closePostgresPaystackAttempt(reference, 'ABANDONED', actorUserId, '127.0.0.1');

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

  // Build isolated fixtures for atomic settlement tests. Each fixture uses a
  // distinct student so the one-time fee uniqueness rule remains meaningful.
  async function createSettlementFixture(suffix: string) {
    const fixtureStudentId = 'integration-settle-student-' + suffix;
    const fixtureObligationId = 'integration-settle-obligation-' + suffix;
    const fixtureReference = 'EDOCASTI-PG-SETTLE-' + suffix.toUpperCase();
    const fixtureIdempotencyKey = 'pg-integration-settle-' + suffix;
    await pool.query(
      `INSERT INTO student_fee_obligations
        (id, student_id, programme_id, session, level, fee_catalog_item_id,
         fee_name_snapshot, fee_category_snapshot, fee_type_snapshot,
         allocation_priority_snapshot, amount_due, amount_paid, balance, status,
         due_date, source, generated_at)
       VALUES ($1, $2, 'integration-programme', '2026/2027', 'ND1', 'integration-fee',
         'Integration fee', 'COMPULSORY', 'ONE_TIME', 100,
         7500, 0, 7500, 'UNPAID', NULL, 'ADMISSION', NOW())`,
      [fixtureObligationId, fixtureStudentId]
    );
    const fixtureInput = {
      reference: fixtureReference,
      idempotencyKey: fixtureIdempotencyKey,
      studentId: fixtureStudentId,
      actorUserId,
      obligationId: fixtureObligationId,
      amount: 7500,
      email: 'student@example.invalid',
      mode: 'test' as const,
      ipAddress: '127.0.0.1',
    };
    await repository.createOrReusePostgresPaystackAttempt(fixtureInput);
    return { studentId: fixtureStudentId, obligationId: fixtureObligationId, reference: fixtureReference };
  }

  const settlementFixture = await createSettlementFixture('success');
  await expectConflict(
    () => repository.createOrReusePostgresPaystackAttempt({
      reference: 'EDOCASTI-PG-SECOND-OPEN-ATTEMPT',
      idempotencyKey: 'pg-integration-second-open-attempt',
      studentId: settlementFixture.studentId,
      actorUserId,
      obligationId: settlementFixture.obligationId,
      amount: 7500,
      email: 'student@example.invalid',
      mode: 'test',
      ipAddress: '127.0.0.1',
    }),
    'second pending attempt for the same obligation'
  );
  console.log('[PASS] A second idempotency key cannot create another pending checkout for the same fee obligation.');
  const settlementInput = {
    reference: settlementFixture.reference,
    studentId: settlementFixture.studentId,
    providerTransactionId: '7001001',
    amount: 7500,
    currency: 'NGN' as const,
    email: 'student@example.invalid',
    mode: 'test' as const,
    verifiedAt: new Date('2027-01-01T12:00:00.000Z'),
    ipAddress: '127.0.0.1',
  };
  await expectConflict(
    () => repository.settleVerifiedPostgresPaystackAttempt({ ...settlementInput, amount: 7499 }),
    'verified amount mismatch'
  );
  await assert.rejects(
    () => repository.settleVerifiedPostgresPaystackAttempt({ ...settlementInput, amount: 7500.001 }),
    /valid amount with at most two decimal places/
  );
  await expectConflict(
    () => repository.settleVerifiedPostgresPaystackAttempt({ ...settlementInput, mode: 'live' }),
    'verified mode mismatch'
  );
  await expectConflict(
    () => repository.settleVerifiedPostgresPaystackAttempt({ ...settlementInput, email: 'other@example.invalid' }),
    'verified email mismatch'
  );
  await expectConflict(
    () => repository.settleVerifiedPostgresPaystackAttempt({ ...settlementInput, currency: 'USD' as any }),
    'verified currency mismatch'
  );

  await assert.rejects(
    () => repository.settleVerifiedPostgresPaystackAttempt({
      ...settlementInput,
      studentId: 'another-student',
    }),
    (error: any) => error?.statusCode === 403
  );
  await assert.rejects(
    () => repository.settleVerifiedPostgresPaystackAttempt({
      ...settlementInput,
      providerTransactionId: '0',
    }),
    /positive PostgreSQL BIGINT/
  );
  await assert.rejects(
    () => repository.settleVerifiedPostgresPaystackAttempt({
      ...settlementInput,
      providerTransactionId: 'not-a-number',
    }),
    /positive PostgreSQL BIGINT/
  );

  const concurrentSettlements = await Promise.all([
    repository.settleVerifiedPostgresPaystackAttempt(settlementInput),
    repository.settleVerifiedPostgresPaystackAttempt(settlementInput),
  ]);
  assert.equal(concurrentSettlements.filter((result: any) => result.alreadyProcessed === false).length, 1);
  assert.equal(concurrentSettlements.filter((result: any) => result.alreadyProcessed === true).length, 1);
  assert.equal(concurrentSettlements[0].payment.id, concurrentSettlements[1].payment.id);
  assert.equal(concurrentSettlements[0].allocations.length, 1);
  assert.equal(concurrentSettlements[0].allocations[0].amountAllocated, 7500);
  const settledRows = await pool.query(
    `SELECT a.status, a.provider_transaction_id::text AS provider_transaction_id,
            a.payment_id, o.amount_paid::text AS amount_paid,
            o.balance::text AS balance, o.status AS obligation_status,
            (SELECT COUNT(*)::int FROM student_payments p WHERE p.id = a.payment_id) AS payment_count,
            (SELECT COUNT(*)::int FROM student_payment_allocations x WHERE x.payment_id = a.payment_id) AS allocation_count
       FROM payment_provider_attempts a
       INNER JOIN student_fee_obligations o ON o.id = a.obligation_id
      WHERE a.provider_reference = $1`,
    [settlementFixture.reference]
  );
  assert.equal(settledRows.rows[0]?.status, 'VERIFIED');
  assert.equal(settledRows.rows[0]?.provider_transaction_id, '7001001');
  assert.equal(settledRows.rows[0]?.amount_paid, '7500.00');
  assert.equal(settledRows.rows[0]?.balance, '0.00');
  assert.equal(settledRows.rows[0]?.obligation_status, 'PAID');
  assert.equal(settledRows.rows[0]?.payment_count, 1);
  assert.equal(settledRows.rows[0]?.allocation_count, 1);
  await expectConflict(
    () => repository.settleVerifiedPostgresPaystackAttempt({
      ...settlementInput,
      providerTransactionId: '7001002',
    }),
    'verified attempt replay with different provider transaction ID'
  );
  console.log('[PASS] Atomic settlement allocates once; concurrent retries return the same payment and conflicting replay evidence is rejected.');

  const rollbackFixture = await createSettlementFixture('rollback');
  await pool.query(`
    CREATE FUNCTION integration_reject_paystack_settlement_audit() RETURNS trigger
    LANGUAGE plpgsql AS $settlement_trigger$
    BEGIN
      IF NEW.action = 'PAYSTACK_PAYMENT_SETTLED' THEN
        RAISE EXCEPTION 'intentional settlement rollback test';
      END IF;
      RETURN NEW;
    END;
    $settlement_trigger$;
    CREATE TRIGGER integration_reject_paystack_settlement_audit
      BEFORE INSERT ON fee_audit_logs
      FOR EACH ROW EXECUTE FUNCTION integration_reject_paystack_settlement_audit();
  `);
  await assert.rejects(
    () => repository.settleVerifiedPostgresPaystackAttempt({
      ...settlementInput,
      reference: rollbackFixture.reference,
      studentId: rollbackFixture.studentId,
      providerTransactionId: '7001003',
    }),
    /intentional settlement rollback test/
  );
  await pool.query('DROP TRIGGER integration_reject_paystack_settlement_audit ON fee_audit_logs');
  await pool.query('DROP FUNCTION integration_reject_paystack_settlement_audit()');
  const rollbackState = await pool.query(
    `SELECT a.status, o.balance::text AS balance,
            (SELECT COUNT(*)::int FROM student_payments p
              WHERE p.idempotency_key = 'PAYSTACK:' || a.provider_reference) AS payment_count,
            (SELECT COUNT(*)::int FROM student_payment_allocations x
              JOIN student_payments p ON p.id = x.payment_id
              WHERE p.idempotency_key = 'PAYSTACK:' || a.provider_reference) AS allocation_count
       FROM payment_provider_attempts a
       JOIN student_fee_obligations o ON o.id = a.obligation_id
      WHERE a.provider_reference = $1`,
    [rollbackFixture.reference]
  );
  assert.equal(rollbackState.rows[0]?.status, 'PENDING');
  assert.equal(rollbackState.rows[0]?.balance, '7500.00');
  assert.equal(rollbackState.rows[0]?.payment_count, 0);
  assert.equal(rollbackState.rows[0]?.allocation_count, 0);
  console.log('[PASS] Settlement audit failure rolls back payment, allocation, balance and attempt updates together.');

  const duplicateTransactionFixture = await createSettlementFixture('duplicate-tx');
  await expectConflict(
    () => repository.settleVerifiedPostgresPaystackAttempt({
      ...settlementInput,
      reference: duplicateTransactionFixture.reference,
      studentId: duplicateTransactionFixture.studentId,
      providerTransactionId: settlementInput.providerTransactionId,
    }),
    'duplicate provider transaction ID across attempts'
  );
  const duplicateTransactionState = await pool.query(
    `SELECT a.status, o.balance::text AS balance
       FROM payment_provider_attempts a
       JOIN student_fee_obligations o ON o.id = a.obligation_id
      WHERE a.provider_reference = $1`,
    [duplicateTransactionFixture.reference]
  );
  assert.equal(duplicateTransactionState.rows[0]?.status, 'PENDING');
  assert.equal(duplicateTransactionState.rows[0]?.balance, '7500.00');
  console.log('[PASS] Duplicate Paystack transaction IDs cannot settle a second attempt or change its fee balance.');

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
  await expectConflict(
    () => repository.settleVerifiedPostgresPaystackAttempt({
      reference: concurrentInput.reference,
      studentId,
      providerTransactionId: '7001999',
      amount: 5000,
      currency: 'NGN',
      email: 'student@example.invalid',
      mode: 'test',
      verifiedAt: new Date('2027-01-01T12:00:00.000Z'),
    }),
    'abandoned attempt settlement'
  );
  console.log('[PASS] Abandoned attempts and invalid provider evidence cannot settle.');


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


  // Actual Express route tests against the disposable PostgreSQL schema.
  // All Paystack HTTP responses are mocked; no real payment is initiated.
  process.env.EDOCASTI_DATABASE_ADAPTER = 'postgres';
  process.env.JWT_SECRET = 'postgres-paystack-route-test-secret-which-is-long-enough';
  process.env.PAYSTACK_ENABLED = 'true';
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_routeintegration1234567890';
  process.env.PAYSTACK_MODE = 'test';
  process.env.PAYSTACK_WEBHOOK_SECRET = 'whsec_routeintegration_test_secret';
  process.env.EDOCASTI_PAYMENT_SIMULATION = 'false';

  const routeStudentId = 'integration-route-student-001';
  const routeUserId = 'integration-route-user-001';
  const webhookStudentId = 'integration-webhook-student-001';
  const webhookUserId = 'integration-webhook-user-001';
  const nonStudentUserId = 'integration-route-bursar-user';
  const otherStudentId = 'integration-route-other-student';
  const otherStudentUserId = 'integration-route-other-student-user';
  const routeEmail = 'route-student@example.invalid';
  const webhookEmail = 'webhook-student@example.invalid';

  await pool.query(`INSERT INTO student_fee_obligations
      (id, student_id, programme_id, session, level, fee_catalog_item_id,
       fee_name_snapshot, fee_category_snapshot, fee_type_snapshot,
       allocation_priority_snapshot, amount_due, amount_paid, balance, status,
       due_date, source, generated_at)
     VALUES
      ($1, $2, 'integration-programme', '2026/2027', 'ND1', 'integration-fee',
       'Route integration fee', 'COMPULSORY', 'ONE_TIME', 100,
       2750, 0, 2750, 'UNPAID', NULL, 'ADMISSION', NOW()),
      ($3, $4, 'integration-programme', '2026/2027', 'ND1', 'integration-fee',
       'Webhook integration fee', 'COMPULSORY', 'ONE_TIME', 100,
       1900, 0, 1900, 'UNPAID', NULL, 'ADMISSION', NOW())`,
    ['integration-route-obligation-001', routeStudentId, 'integration-webhook-obligation-001', webhookStudentId]
  );

  const routeState = {
    users: [
      { id: routeUserId, role: 'STUDENT', email: routeEmail, isActive: true, isLocked: false },
      { id: webhookUserId, role: 'STUDENT', email: webhookEmail, isActive: true, isLocked: false },
      { id: nonStudentUserId, role: 'BURSAR', email: 'bursar@example.invalid', isActive: true, isLocked: false },
      { id: otherStudentUserId, role: 'STUDENT', email: 'other-student@example.invalid', isActive: true, isLocked: false },
    ],
    students: [
      { id: routeStudentId, userId: routeUserId },
      { id: webhookStudentId, userId: webhookUserId },
      { id: otherStudentId, userId: otherStudentUserId },
    ],
    payments: [],
    settings: {},
  };

  const { db } = await import('../server/db.ts');
  const originalDbDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['getDatabaseAdapter', 'getState', 'flushPendingWrites']) {
    originalDbDescriptors.set(key, Object.getOwnPropertyDescriptor(db, key));
  }
  Object.defineProperty(db, 'getDatabaseAdapter', { configurable: true, value: () => 'postgres' });
  Object.defineProperty(db, 'getState', { configurable: true, value: () => routeState });
  Object.defineProperty(db, 'flushPendingWrites', { configurable: true, value: async () => undefined });

  const originalFetch = globalThis.fetch;
  const providerTransactions = new Map<string, Record<string, any>>();
  let providerInitializeCalls = 0;
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith('https://api.paystack.co/')) return originalFetch(input, init);
    if (url.endsWith('/transaction/initialize')) {
      providerInitializeCalls += 1;
      const body = JSON.parse(String(init?.body || '{}'));
      const transactionId = providerInitializeCalls === 1 ? '9007199254741001' : '9007199254741002';
      providerTransactions.set(String(body.reference), {
        id: transactionId,
        status: 'success',
        domain: 'test',
        reference: String(body.reference),
        amount: Number(body.amount),
        currency: 'NGN',
        customer: { email: String(body.email) },
        paid_at: new Date().toISOString(),
      });
      return new Response(JSON.stringify({
        status: true,
        message: 'Authorization URL created',
        data: {
          authorization_url: `https://checkout.paystack.com/${encodeURIComponent(String(body.reference))}`,
          access_code: `route-access-${providerInitializeCalls}`,
          reference: String(body.reference),
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    const verifyPrefix = 'https://api.paystack.co/transaction/verify/';
    if (url.startsWith(verifyPrefix)) {
      const reference = decodeURIComponent(url.slice(verifyPrefix.length));
      const transaction = providerTransactions.get(reference);
      if (!transaction) {
        return new Response(JSON.stringify({ status: false, message: 'Unknown test reference.' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ status: true, data: transaction }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ status: false, message: 'Unexpected mocked Paystack request.' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  let httpServer: import('node:http').Server | null = null;
  try {
    const express = (await import('express')).default;
    const { default: paystackRouter } = await import('../server/routes/paystack.ts');
    const { JWT_SECRET } = await import('../server/auth.ts');
    const jwt = (await import('jsonwebtoken')).default;
    const app = express();
    app.use(express.json({
      verify: (request: any, _response, buffer) => { request.rawBody = Buffer.from(buffer); },
    }));
    app.use('/api/v1/paystack', paystackRouter);
    httpServer = await new Promise<import('node:http').Server>((resolve, reject) => {
      const server = app.listen(0, '127.0.0.1', () => resolve(server));
      server.once('error', reject);
    });
    const address = httpServer.address();
    assert.ok(address && typeof address !== 'string');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const request = async (path: string, init: RequestInit = {}) => {
      const response = await originalFetch(`${baseUrl}${path}`, init);
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    const tokenFor = (userId: string) => jwt.sign({ sub: userId }, JWT_SECRET, { algorithm: 'HS256' });
    const studentToken = tokenFor(routeUserId);
    const webhookStudentToken = tokenFor(webhookUserId);
    const nonStudentToken = tokenFor(nonStudentUserId);
    const otherStudentToken = tokenFor(otherStudentUserId);
    const studentHeaders = (token: string, idempotencyKey?: string) => ({
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    });

    const unauthenticated = await request('/api/v1/paystack/initialize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ obligationId: 'integration-route-obligation-001' }),
    });
    assert.equal(unauthenticated.status, 401);
    const nonStudent = await request('/api/v1/paystack/initialize', {
      method: 'POST',
      headers: studentHeaders(nonStudentToken, 'route-nonstudent-key-01'),
      body: JSON.stringify({ obligationId: 'integration-route-obligation-001' }),
    });
    assert.equal(nonStudent.status, 403);
    const missingIdempotency = await request('/api/v1/paystack/initialize', {
      method: 'POST',
      headers: studentHeaders(studentToken),
      body: JSON.stringify({ obligationId: 'integration-route-obligation-001' }),
    });
    assert.equal(missingIdempotency.status, 400);
    const legacyInvoice = await request('/api/v1/paystack/initialize', {
      method: 'POST',
      headers: studentHeaders(studentToken, 'route-legacy-invoice-01'),
      body: JSON.stringify({ invoiceId: 'legacy-invoice-001' }),
    });
    assert.equal(legacyInvoice.status, 400);
    console.log('[PASS] HTTP initialization rejects unauthenticated, non-student, missing-idempotency and legacy-invoice requests.');

    const initializeBody = { obligationId: 'integration-route-obligation-001' };
    const initialized = await request('/api/v1/paystack/initialize', {
      method: 'POST',
      headers: studentHeaders(studentToken, 'route-student-idempotency-01'),
      body: JSON.stringify(initializeBody),
    });
    assert.equal(initialized.status, 201, JSON.stringify(initialized.body));
    assert.equal(initialized.body.success, true);
    assert.match(initialized.body.authorizationUrl, /^https:\/\/checkout\.paystack\.com\//);
    const routeReference = String(initialized.body.reference);
    const initializeCallCount = providerInitializeCalls;

    const reusedCheckout = await request('/api/v1/paystack/initialize', {
      method: 'POST',
      headers: studentHeaders(studentToken, 'route-student-idempotency-01'),
      body: JSON.stringify(initializeBody),
    });
    assert.equal(reusedCheckout.status, 200);
    assert.equal(reusedCheckout.body.reusedPendingAttempt, true);
    assert.equal(reusedCheckout.body.reference, routeReference);
    assert.equal(providerInitializeCalls, initializeCallCount);

    const secondPending = await request('/api/v1/paystack/initialize', {
      method: 'POST',
      headers: studentHeaders(studentToken, 'route-student-idempotency-02'),
      body: JSON.stringify(initializeBody),
    });
    assert.equal(secondPending.status, 409);
    console.log('[PASS] HTTP checkout initializes once, reuses the same pending checkout, and rejects a second open checkout.');

    const wrongOwnerVerify = await request(`/api/v1/paystack/verify/${encodeURIComponent(routeReference)}`, {
      method: 'GET',
      headers: studentHeaders(otherStudentToken),
    });
    assert.equal(wrongOwnerVerify.status, 404);

    const routeTransaction = providerTransactions.get(routeReference)!;
    routeTransaction.amount += 1;
    const mismatchedEvidence = await request(`/api/v1/paystack/verify/${encodeURIComponent(routeReference)}`, {
      method: 'GET',
      headers: studentHeaders(studentToken),
    });
    assert.equal(mismatchedEvidence.status, 409);
    assert.equal(mismatchedEvidence.body.paymentRecorded, false);
    const stillPending = await repository.getPostgresPaystackAttempt(routeReference);
    assert.equal(stillPending?.status, 'PENDING');
    const unchangedBalance = await pool.query(
      'SELECT balance::text AS balance FROM student_fee_obligations WHERE id = $1',
      ['integration-route-obligation-001']
    );
    assert.equal(Number(unchangedBalance.rows[0]?.balance), 2750);

    routeTransaction.amount -= 1;
    const verified = await request(`/api/v1/paystack/verify/${encodeURIComponent(routeReference)}`, {
      method: 'GET',
      headers: studentHeaders(studentToken),
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(verified.body.status, 'VERIFIED');
    assert.equal(verified.body.paymentRecorded, true);
    const settledAttempt = await repository.getPostgresPaystackAttempt(routeReference);
    assert.equal(settledAttempt?.status, 'VERIFIED');
    const verifyReplay = await request(`/api/v1/paystack/verify/${encodeURIComponent(routeReference)}`, {
      method: 'GET',
      headers: studentHeaders(studentToken),
    });
    assert.equal(verifyReplay.status, 200);
    assert.equal(verifyReplay.body.paymentRecorded, true);
    console.log('[PASS] HTTP verification enforces attempt ownership and provider evidence, settles atomically, and safely handles replay.');

    const webhookInitialized = await request('/api/v1/paystack/initialize', {
      method: 'POST',
      headers: studentHeaders(webhookStudentToken, 'route-webhook-idempotency-01'),
      body: JSON.stringify({ obligationId: 'integration-webhook-obligation-001' }),
    });
    assert.equal(webhookInitialized.status, 201, JSON.stringify(webhookInitialized.body));
    const webhookReference = String(webhookInitialized.body.reference);
    const webhookBody = Buffer.from(JSON.stringify({
      event: 'charge.success',
      data: { reference: webhookReference },
    }));
    const timestamp = String(Math.floor(Date.now() / 1000));
    const webhookDigest = crypto.createHmac('sha512', process.env.PAYSTACK_WEBHOOK_SECRET!)
      .update(`${timestamp}.`)
      .update(webhookBody)
      .digest('hex');
    const webhookSignature = `t=${timestamp},v1=sha512:${webhookDigest}`;

    const invalidWebhook = await request('/api/v1/paystack/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paystack-Signature': 'invalid' },
      body: webhookBody.toString('utf8'),
    });
    assert.equal(invalidWebhook.status, 401);
    const webhookProcessed = await request('/api/v1/paystack/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paystack-Signature': webhookSignature },
      body: webhookBody.toString('utf8'),
    });
    assert.equal(webhookProcessed.status, 200, JSON.stringify(webhookProcessed.body));
    assert.equal(webhookProcessed.body.processed, true);
    const webhookSettledAttempt = await repository.getPostgresPaystackAttempt(webhookReference);
    assert.equal(webhookSettledAttempt?.status, 'VERIFIED');
    const webhookReplay = await request('/api/v1/paystack/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paystack-Signature': webhookSignature },
      body: webhookBody.toString('utf8'),
    });
    assert.equal(webhookReplay.status, 200);
    assert.equal(webhookReplay.body.alreadyProcessed, true);
    console.log('[PASS] HTTP webhook rejects invalid signatures, independently verifies Paystack, settles once, and handles replay.');
  } finally {
    globalThis.fetch = originalFetch;
    if (httpServer) {
      await new Promise<void>((resolve, reject) => {
        httpServer!.close((error) => error ? reject(error) : resolve());
      });
    }
    for (const [key, descriptor] of originalDbDescriptors) {
      if (descriptor) Object.defineProperty(db, key, descriptor);
      else delete (db as any)[key];
    }
    for (const key of [
      'EDOCASTI_DATABASE_ADAPTER',
      'JWT_SECRET',
      'PAYSTACK_ENABLED',
      'PAYSTACK_SECRET_KEY',
      'PAYSTACK_MODE',
      'PAYSTACK_WEBHOOK_SECRET',
      'EDOCASTI_PAYMENT_SIMULATION',
    ]) delete process.env[key];
  }

  resetRepositoryPoolOverride?.();
  resetRepositoryPoolOverride = null;
  console.log(`RESULT: isolated PostgreSQL Paystack repository and mocked HTTP route integration tests passed (${target} target).`);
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
