import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;
const DB = 'edocasti_fee_correction_test';
const ACK = 'I_ACKNOWLEDGE_THIS_IS_A_DISPOSABLE_NEON_TEST_BRANCH';
const raw = (process.env.EDOCASTI_FEE_CORRECTION_NEON_TEST_DATABASE_URL || '').trim();
assert.equal(process.env.EDOCASTI_FEE_CORRECTION_NEON_TEST_ALLOW_REMOTE, ACK,
  'Explicit disposable-Neon acknowledgement is required.');
assert.ok(raw, 'Set EDOCASTI_FEE_CORRECTION_NEON_TEST_DATABASE_URL; DATABASE_URL is never used.');
const parsed = new URL(raw);
assert.ok(['postgres:', 'postgresql:'].includes(parsed.protocol));
assert.ok(parsed.hostname.endsWith('.neon.tech'), 'Only Neon PostgreSQL endpoints are accepted.');
const expectedHost = (process.env.EDOCASTI_FEE_CORRECTION_NEON_TEST_EXPECTED_HOST || '').trim().toLowerCase();
const expectedUser = (process.env.EDOCASTI_FEE_CORRECTION_NEON_TEST_EXPECTED_USER || '').trim();
assert.ok(expectedHost && expectedUser, 'Exact expected Neon host and role are required.');
assert.equal((process.env.EDOCASTI_FEE_CORRECTION_NEON_TEST_EXPECTED_DATABASE_NAME || '').trim(), DB);
assert.equal(parsed.hostname.toLowerCase(), expectedHost);
assert.equal(parsed.pathname, '/' + DB);
assert.equal(decodeURIComponent(parsed.username), expectedUser);
assert.ok(parsed.password);
assert.ok(['require', 'verify-full'].includes(parsed.searchParams.get('sslmode') || ''), 'TLS is mandatory.');
for (const key of parsed.searchParams.keys()) {
  assert.ok(['sslmode', 'channel_binding'].includes(key), 'Unexpected PostgreSQL URL option.');
  if (key === 'channel_binding') assert.equal(parsed.searchParams.get(key), 'require');
}
parsed.search = '';

const pool = new Pool({
  connectionString: parsed.toString(), max: 6, connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 10000, ssl: { rejectUnauthorized: true },
});
let clearOverride = null;
const readMigration = (name: string) => fs.readFileSync(path.resolve(process.cwd(), 'database/migrations', name), 'utf8');

async function main() {
  try {
    const identity = await pool.query("SELECT current_database() AS db, current_user AS role, current_setting('transaction_read_only') AS read_only");
    assert.equal(identity.rows[0]?.db, DB);
    assert.equal(identity.rows[0]?.role, expectedUser);
    assert.equal(identity.rows[0]?.read_only, 'off');
    const existing = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'");
    assert.equal(existing.rowCount, 0, 'Refusing to modify a non-empty database.');
    console.log('[PASS] Exact Neon endpoint/database/role/TLS identity verified; target database is empty.');

    for (const name of [
      '001_fee_management_schema.sql',
      '002_fee_audit_logs.sql',
      '010_core_entities_and_legacy_finance.sql',
      '017_paystack_provider_attempts.sql',
      '019_postgres_clearance_records_and_corrections.sql',
      '020_fee_status_corrections_append_only.sql',
    ]) {
      await pool.query(readMigration(name));
      console.log('[PASS] Applied ' + name + ' to the isolated empty disposable database.');
    }

    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = '';
    process.env.EDOCASTI_EXPECTED_DATABASE_NAME = DB;
    const neon = await import('../server/neon.ts');
    neon.setPgPoolOverrideForTesting(pool);
    clearOverride = () => neon.setPgPoolOverrideForTesting(null);
    const { resetPostgresFeeObligation } = await import('../server/persistence/postgresFeeCorrectionRepository.ts');
    const { createOrReusePostgresPaystackAttempt } = await import('../server/services/postgresPaystackRepository.ts');

    const suffix = crypto.randomUUID().replaceAll('-', '');
    const student = 'integration-reset-student-' + suffix;
    const fee = 'integration-reset-fee-' + suffix;
    const obligation = 'integration-reset-obligation-' + suffix;
    const actor = 'integration-reset-actor';
    await pool.query(
      "INSERT INTO fee_catalog (id,name,amount,fee_type,category,is_active,description,created_at,updated_at) VALUES ($1,'Synthetic test fee',5000,'ONE_TIME','COMPULSORY',TRUE,'',NOW(),NOW())",
      [fee]
    );
    await pool.query(
      "INSERT INTO student_fee_obligations (id,student_id,programme_id,session,level,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,fee_type_snapshot,allocation_priority_snapshot,amount_due,amount_paid,balance,status,due_date,source,generated_at) VALUES ($1,$2,'integration-programme','2026/2027','ND1',$3,'Synthetic test fee','COMPULSORY','ONE_TIME',100,5000,2500,2500,'PARTIALLY_PAID',NULL,'ADMISSION',NOW())",
      [obligation, student, fee]
    );
    const attempt = {
      reference: 'EDOCASTI-RESET-' + suffix, idempotencyKey: 'reset-test-' + suffix,
      studentId: student, actorUserId: actor, obligationId: obligation, amount: 2500,
      email: 'synthetic@example.invalid', mode: 'test' as const, ipAddress: '127.0.0.1',
    };
    await createOrReusePostgresPaystackAttempt(attempt);
    const result = await resetPostgresFeeObligation({
      studentId: student, obligationId: obligation, feeItemId: fee,
      reason: 'Disposable Neon integration test.', actorUserId: actor,
      correctedBy: 'Integration Test', ipAddress: '127.0.0.1',
    });
    assert.equal(result.obligation.status, 'UNPAID');
    assert.equal(result.obligation.amountPaid, '0');
    assert.equal(result.obligation.balance, '5000');
    assert.deepEqual(result.abandonedPaymentReferences, [attempt.reference]);
    const saved = await pool.query(
      "SELECT o.status,o.amount_paid::text AS amount_paid,o.balance::text AS balance,a.status AS attempt_status,c.fee_item_id,c.payload->>'obligationId' AS correction_obligation,(SELECT COUNT(*)::int FROM fee_audit_logs WHERE resource_id=$1 AND action='FEE_OBLIGATION_RESET_TO_UNPAID') AS audit_count FROM student_fee_obligations o JOIN payment_provider_attempts a ON a.obligation_id=o.id JOIN fee_status_corrections c ON c.id=$2 WHERE o.id=$1",
      [obligation, result.correction.id]
    );
    assert.equal(saved.rows[0]?.status, 'UNPAID');
    assert.equal(saved.rows[0]?.amount_paid, '0.00');
    assert.equal(saved.rows[0]?.balance, '5000.00');
    assert.equal(saved.rows[0]?.attempt_status, 'ABANDONED');
    assert.equal(saved.rows[0]?.fee_item_id, 'obligation-' + obligation);
    assert.equal(saved.rows[0]?.correction_obligation, obligation);
    assert.equal(saved.rows[0]?.audit_count, 1);
    console.log('[PASS] Reset transaction updates obligation, abandons pending attempt, and writes matching correction plus audit.');

    await assert.rejects(
      pool.query("UPDATE fee_status_corrections SET status='PAID' WHERE id=$1", [result.correction.id]),
      /append-only|cannot be changed or deleted/i
    );
    await assert.rejects(
      pool.query('DELETE FROM fee_status_corrections WHERE id=$1', [result.correction.id]),
      /append-only|cannot be changed or deleted/i
    );
    console.log('[PASS] Append-only trigger rejects update and delete of correction history.');

    const rollbackStudent = 'integration-rollback-student-' + suffix;
    const rollbackFee = 'integration-rollback-fee-' + suffix;
    const rollbackObligation = 'integration-rollback-obligation-' + suffix;
    await pool.query(
      "INSERT INTO fee_catalog (id,name,amount,fee_type,category,is_active,description,created_at,updated_at) VALUES ($1,'Synthetic rollback fee',4000,'ONE_TIME','COMPULSORY',TRUE,'',NOW(),NOW())",
      [rollbackFee]
    );
    await pool.query(
      "INSERT INTO student_fee_obligations (id,student_id,programme_id,session,level,fee_catalog_item_id,fee_name_snapshot,fee_category_snapshot,fee_type_snapshot,allocation_priority_snapshot,amount_due,amount_paid,balance,status,due_date,source,generated_at) VALUES ($1,$2,'integration-programme','2026/2027','ND1',$3,'Synthetic rollback fee','COMPULSORY','ONE_TIME',100,4000,1000,3000,'PARTIALLY_PAID',NULL,'ADMISSION',NOW())",
      [rollbackObligation, rollbackStudent, rollbackFee]
    );
    const rollbackAttempt = {
      reference: 'EDOCASTI-RESET-ROLLBACK-' + suffix, idempotencyKey: 'reset-rollback-' + suffix,
      studentId: rollbackStudent, actorUserId: actor, obligationId: rollbackObligation,
      amount: 3000, email: 'synthetic@example.invalid', mode: 'test' as const, ipAddress: '127.0.0.1',
    };
    await createOrReusePostgresPaystackAttempt(rollbackAttempt);
    await pool.query(
      "CREATE FUNCTION integration_reject_fee_reset_audit() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN IF NEW.action='FEE_OBLIGATION_RESET_TO_UNPAID' THEN RAISE EXCEPTION 'intentional fee reset rollback test'; END IF; RETURN NEW; END; $fn$"
    );
    await pool.query(
      'CREATE TRIGGER integration_reject_fee_reset_audit BEFORE INSERT ON fee_audit_logs FOR EACH ROW EXECUTE FUNCTION integration_reject_fee_reset_audit()'
    );
    await assert.rejects(
      resetPostgresFeeObligation({
        studentId: rollbackStudent, obligationId: rollbackObligation, feeItemId: rollbackFee,
        reason: 'Intentional rollback integration test.', actorUserId: actor,
        correctedBy: 'Integration Test', ipAddress: '127.0.0.1',
      }),
      /intentional fee reset rollback test/
    );
    await pool.query('DROP TRIGGER integration_reject_fee_reset_audit ON fee_audit_logs');
    await pool.query('DROP FUNCTION integration_reject_fee_reset_audit()');
    const rollback = await pool.query(
      "SELECT o.status,o.amount_paid::text AS amount_paid,o.balance::text AS balance,a.status AS attempt_status,(SELECT COUNT(*)::int FROM fee_status_corrections WHERE student_id=$1) AS corrections FROM student_fee_obligations o JOIN payment_provider_attempts a ON a.obligation_id=o.id WHERE o.id=$2",
      [rollbackStudent, rollbackObligation]
    );
    assert.equal(rollback.rows[0]?.status, 'PARTIALLY_PAID');
    assert.equal(rollback.rows[0]?.amount_paid, '1000.00');
    assert.equal(rollback.rows[0]?.balance, '3000.00');
    assert.equal(rollback.rows[0]?.attempt_status, 'PENDING');
    assert.equal(rollback.rows[0]?.corrections, 0);
    console.log('[PASS] Audit failure rolls back the obligation, pending attempt and correction insert atomically.');
    console.log('RESULT: Disposable Neon fee-correction integration passed. Synthetic records remain in this dedicated test database only.');
  } finally {
    clearOverride?.();
    await pool.end();
  }
}

main().catch((error) => {
  console.error('RESULT: Disposable Neon fee-correction integration failed.');
  console.error(error instanceof Error ? error.message : 'Unknown integration error.');
  process.exitCode = 1;
});
