import assert from 'node:assert/strict';
import pg from 'pg';

const { Pool } = pg;
const DATABASE_NAME = 'edocasti_paystack_test';
const ACKNOWLEDGEMENT = 'I_ACKNOWLEDGE_THIS_IS_A_DISPOSABLE_NEON_TEST_BRANCH';

function getNeonConnection(): { connectionString: string; expectedHost: string; expectedUser: string } {
  assert.equal(
    process.env.EDOCASTI_PAYSTACK_NEON_TEST_ALLOW_REMOTE,
    ACKNOWLEDGEMENT,
    'Explicit disposable-Neon-branch acknowledgement is required.'
  );

  const raw = (process.env.EDOCASTI_PAYSTACK_NEON_TEST_DATABASE_URL || '').trim();
  assert.ok(raw, 'EDOCASTI_PAYSTACK_NEON_TEST_DATABASE_URL is required; DATABASE_URL is never used.');

  const parsed = new URL(raw);
  assert.ok(
    parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:',
    'The test connection must use PostgreSQL.'
  );
  assert.ok(parsed.hostname.endsWith('.neon.tech'), 'Only a Neon PostgreSQL endpoint is accepted.');

  const expectedHost = (process.env.EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_HOST || '').trim().toLowerCase();
  const expectedDatabase = (process.env.EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_DATABASE_NAME || '').trim();
  const expectedUser = (process.env.EDOCASTI_PAYSTACK_NEON_TEST_EXPECTED_USER || '').trim();

  assert.ok(expectedHost, 'Set the exact expected Neon endpoint hostname.');
  assert.ok(expectedUser, 'Set the expected Neon database role.');
  assert.equal(expectedDatabase, DATABASE_NAME, `Expected database must be exactly ${DATABASE_NAME}.`);
  assert.equal(parsed.hostname.toLowerCase(), expectedHost, 'Neon hostname does not match the expected endpoint.');
  assert.equal(parsed.pathname, `/${DATABASE_NAME}`, `Refusing any database other than ${DATABASE_NAME}.`);
  assert.equal(decodeURIComponent(parsed.username), expectedUser, 'Neon role does not match the expected role.');
  assert.ok(parsed.password, 'Neon test connection URL must include its password.');
  assert.ok(
    parsed.searchParams.get('sslmode') === 'require' || parsed.searchParams.get('sslmode') === 'verify-full',
    'Neon connection URL must explicitly require TLS.'
  );

  for (const key of parsed.searchParams.keys()) {
    assert.ok(key === 'sslmode' || key === 'channel_binding', `Unexpected connection parameter: ${key}`);
    if (key === 'channel_binding') {
      assert.equal(parsed.searchParams.get(key), 'require', 'channel_binding must be require when present.');
    }
  }

  // TLS is configured explicitly below so node-postgres cannot weaken certificate verification.
  parsed.search = '';
  return {
    connectionString: parsed.toString(),
    expectedHost,
    expectedUser,
  };
}

const REQUIRED_COLUMNS: Record<string, string[]> = {
  student_fee_obligations: [
    'id', 'student_id', 'programme_id', 'session', 'level', 'fee_catalog_item_id',
    'fee_name_snapshot', 'fee_category_snapshot', 'fee_type_snapshot',
    'amount_due', 'amount_paid', 'balance', 'status', 'due_date', 'source', 'generated_at',
  ],
  student_payments: [
    'id', 'receipt_number', 'student_id', 'amount', 'method', 'recorded_at',
  ],
  student_payment_allocations: [
    'id', 'payment_id', 'obligation_id', 'fee_catalog_item_id',
    'fee_name_snapshot', 'fee_category_snapshot', 'amount_allocated',
  ],
  payment_provider_attempts: [
    'payment_id', 'provider', 'status', 'student_id', 'obligation_id',
    'amount', 'provider_reference', 'provider_transaction_id', 'verified_at',
  ],
};

async function main(): Promise<void> {
  const config = getNeonConnection();
  const pool = new Pool({
    connectionString: config.connectionString,
    max: 2,
    connectionTimeoutMillis: 15000,
    idleTimeoutMillis: 10000,
    ssl: { rejectUnauthorized: true },
    // Every transaction opened by this test defaults to read-only at the PostgreSQL session level.
    options: '-c default_transaction_read_only=on',
  });

  let clearPoolOverride: (() => void) | null = null;

  try {
    const identity = await pool.query(
      `SELECT current_database() AS database_name,
              current_user AS database_user,
              current_setting('default_transaction_read_only') AS default_read_only`
    );
    assert.equal(identity.rows[0]?.database_name, DATABASE_NAME);
    assert.equal(identity.rows[0]?.database_user, config.expectedUser);
    assert.equal(identity.rows[0]?.default_read_only, 'on');
    console.log('[PASS] Neon endpoint database, role and read-only session identity verified.');

    const client = await pool.connect();
    let transactionOpen = false;
    try {
      await client.query('BEGIN');
      transactionOpen = true;
      const readOnly = await client.query('SHOW transaction_read_only');
      assert.equal(readOnly.rows[0]?.transaction_read_only, 'on');
      await client.query('ROLLBACK');
      transactionOpen = false;
    } finally {
      if (transactionOpen) {
        await client.query('ROLLBACK').catch(() => undefined);
      }
      client.release();
    }
    console.log('[PASS] PostgreSQL enforces read-only transactions for this test connection.');

    const schema = await pool.query(
      `SELECT table_name, column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])`,
      [Object.keys(REQUIRED_COLUMNS)]
    );

    const found = new Map<string, Set<string>>();
    for (const row of schema.rows) {
      const tableName = String(row.table_name);
      const columns = found.get(tableName) ?? new Set<string>();
      columns.add(String(row.column_name));
      found.set(tableName, columns);
    }

    for (const [tableName, requiredColumns] of Object.entries(REQUIRED_COLUMNS)) {
      const actual = found.get(tableName);
      assert.ok(actual, `Required table public.${tableName} is missing.`);
      for (const column of requiredColumns) {
        assert.ok(actual.has(column), `Required column public.${tableName}.${column} is missing.`);
      }
    }
    console.log('[PASS] Actual Neon fee-obligation, payment, allocation and provider-attempt columns match repository SQL.');

    // Prefer an existing synthetic verified-payment fixture. Never select a real student identifier.
    let sample = await pool.query(
      `SELECT p.student_id
         FROM student_payments p
         JOIN payment_provider_attempts a
           ON a.payment_id = p.id
          AND a.provider = 'PAYSTACK'
          AND a.status = 'VERIFIED'
        WHERE p.student_id LIKE 'integration-%'
        ORDER BY p.recorded_at DESC NULLS LAST, p.id
        LIMIT 1`
    );

    if (sample.rows.length === 0) {
      sample = await pool.query(
        `SELECT student_id
           FROM (
             SELECT student_id FROM student_payments WHERE student_id LIKE 'integration-%'
             UNION
             SELECT student_id FROM student_fee_obligations WHERE student_id LIKE 'integration-%'
           ) synthetic_students
          ORDER BY student_id
          LIMIT 1`
      );
    }

    const studentId = sample.rows.length > 0
      ? String(sample.rows[0].student_id)
      : '__edocasti_readonly_fee_evidence_schema_probe__';

    // Import after the test-only environment is set. The repository obtains connections
    // through this exact pool override, never through DATABASE_URL.
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = '';
    process.env.EDOCASTI_EXPECTED_DATABASE_NAME = DATABASE_NAME;

    const neon = await import('../server/neon.ts');
    neon.setPgPoolOverrideForTesting(pool);
    clearPoolOverride = () => neon.setPgPoolOverrideForTesting(null);

    const { PostgresStudentFeeEvidenceRepository } = await import(
      '../server/persistence/postgresStudentFeeEvidenceRepository.ts'
    );
    const repository = new PostgresStudentFeeEvidenceRepository();
    const evidence = await repository.findByStudentId(studentId);

    assert.equal(evidence.studentId, studentId);
    assert.ok(Array.isArray(evidence.obligations));
    assert.ok(Array.isArray(evidence.payments));

    const paymentIds = evidence.payments.map((payment) => payment.paymentId);
    assert.equal(new Set(paymentIds).size, paymentIds.length, 'A payment must appear only once.');
    for (const payment of evidence.payments) {
      assert.ok(Array.isArray(payment.allocations), 'Each payment must expose an allocations array.');
      if (payment.evidenceStatus === 'PAYSTACK_VERIFIED') {
        assert.ok(payment.providerTransactionId);
        assert.ok(payment.verifiedAt);
        assert.ok(payment.allocations.length > 0);
      }
    }

    const verifiedCount = evidence.payments.filter(
      (payment) => payment.evidenceStatus === 'PAYSTACK_VERIFIED'
    ).length;
    const unverifiedCount = evidence.payments.filter(
      (payment) => payment.evidenceStatus === 'PAYSTACK_UNVERIFIED'
    ).length;
    const reviewCount = evidence.payments.filter(
      (payment) => payment.evidenceStatus === 'STAFF_RECORDED_REQUIRES_REVIEW'
    ).length;
    const allocationCount = evidence.payments.reduce(
      (total, payment) => total + payment.allocations.length,
      0
    );

    console.log(
      `[PASS] Actual Neon repository queries and row mapping completed (obligations=${evidence.obligations.length}, payments=${evidence.payments.length}, allocations=${allocationCount}, verified=${verifiedCount}, unverified=${unverifiedCount}, review-required=${reviewCount}).`
    );
    console.log('[PASS] No real student IDs were selected; only synthetic integration fixtures or a fixed schema-probe ID were used.');
    console.log('RESULT: Neon PostgreSQL student fee evidence repository read-only integration test passed.');
  } finally {
    clearPoolOverride?.();
    await pool.end();
  }
}

main().catch((error) => {
  console.error('RESULT: Neon PostgreSQL student fee evidence repository read-only integration test failed.');
  // Avoid printing connection strings or credentials in error output.
  console.error(error instanceof Error ? error.message : 'Unknown integration-test error.');
  process.exitCode = 1;
});
