import assert from 'node:assert/strict';
import {
  setPgPoolOverrideForTesting,
  type PgClientLike,
  type PgPoolLike,
} from '../server/neon';
import { PostgresStudentFeeEvidenceRepository } from '../server/persistence/postgresStudentFeeEvidenceRepository';

const expectedDatabase = 'edocasti_repository_contract_test';
const originalExpectedDatabase = process.env.EDOCASTI_EXPECTED_DATABASE_NAME;
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = expectedDatabase;

const obligationRow = {
  id: 'obligation-001',
  student_id: 'student-001',
  programme_id: 'programme-001',
  session: '2025/2026',
  level: 'ND I',
  fee_catalog_item_id: 'fee-001',
  fee_name_snapshot: 'Acceptance Fee',
  fee_category_snapshot: 'COMPULSORY',
  fee_type_snapshot: 'ONE_TIME',
  amount_due: '25000.00',
  amount_paid: '25000.00',
  balance: '0.00',
  status: 'PAID',
  due_date: null,
  source: 'ADMISSION',
  generated_at: '2025-09-01T10:00:00.000Z',
};

const paymentRow = {
  payment_id: 'payment-001',
  receipt_number: 'EDO-PAY-20250901-ABCD1234',
  student_id: 'student-001',
  amount: '25000.00',
  method: 'PAYSTACK',
  recorded_at: '2025-09-01T10:00:00.000Z',
  obligation_id: 'obligation-001',
  joined_obligation_id: 'obligation-001',
  fee_catalog_item_id: 'fee-001',
  fee_name_snapshot: 'Acceptance Fee',
  fee_category_snapshot: 'COMPULSORY',
  amount_allocated: '25000.00',
  provider_status: 'VERIFIED',
  provider_student_id: 'student-001',
  provider_obligation_id: 'obligation-001',
  provider_amount: '25000.00',
  provider_transaction_id: '9007199254740993',
  provider_verified_at: '2025-09-01T10:01:00.000Z',
};

function createPool(options: {
  obligations?: Record<string, unknown>[];
  payments?: Record<string, unknown>[];
} = {}) {
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  let releases = 0;
  const client: PgClientLike = {
    async query(sql, params) {
      const normalized = sql.trim().replace(/\s+/g, ' ').toUpperCase();
      statements.push({ sql: normalized, params });
      if (normalized.startsWith('SELECT CURRENT_DATABASE()')) {
        return { rows: [{ database_name: expectedDatabase }], rowCount: 1 };
      }
      if (normalized.startsWith('SELECT ID, STUDENT_ID, PROGRAMME_ID')) {
        const rows = options.obligations ?? [obligationRow];
        return { rows, rowCount: rows.length };
      }
      if (normalized.startsWith('SELECT P.ID AS PAYMENT_ID')) {
        const rows = options.payments ?? [paymentRow];
        return { rows, rowCount: rows.length };
      }
      return { rows: [], rowCount: 1 };
    },
    release() { releases += 1; },
  };
  const pool: PgPoolLike = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { return client; },
  };
  return { pool, statements, releaseCount: () => releases };
}

async function main() {
  try {
    const repository = new PostgresStudentFeeEvidenceRepository();
    const fixture = createPool();
    setPgPoolOverrideForTesting(fixture.pool);

    const result = await repository.findByStudentId('student-001');
    assert.equal(result.studentId, 'student-001');
    assert.equal(result.obligations.length, 1);
    assert.equal(result.obligations[0].balance, '0.00');
    assert.equal(result.obligations[0].amountDue, '25000.00');
    assert.equal(result.payments.length, 1);
    assert.equal(result.payments[0].evidenceStatus, 'PAYSTACK_VERIFIED');
    assert.equal(result.payments[0].providerTransactionId, '9007199254740993');
    assert.equal(result.payments[0].amountAllocated, '25000.00');

    const readOnlyIndex = fixture.statements.findIndex((entry) => entry.sql === 'SET TRANSACTION READ ONLY');
    const obligationIndex = fixture.statements.findIndex((entry) => entry.sql.startsWith('SELECT ID, STUDENT_ID, PROGRAMME_ID'));
    const paymentIndex = fixture.statements.findIndex((entry) => entry.sql.startsWith('SELECT P.ID AS PAYMENT_ID'));
    assert.ok(readOnlyIndex >= 0 && readOnlyIndex < obligationIndex && obligationIndex < paymentIndex);
    assert.deepEqual(fixture.statements[obligationIndex].params, ['student-001']);
    assert.deepEqual(fixture.statements[paymentIndex].params, ['student-001']);
    assert.ok(fixture.statements[paymentIndex].sql.includes('PAYMENT_PROVIDER_ATTEMPTS'));
    assert.ok(!fixture.statements[paymentIndex].sql.includes('PASSWORD_HASH'));
    assert.ok(!fixture.statements[paymentIndex].sql.includes('DATE_OF_BIRTH'));
    assert.equal(fixture.releaseCount(), 1);
    console.log('[PASS] Student obligations and linked verified Paystack evidence are returned with exact decimal and BIGINT strings.');

    const unverifiedFixture = createPool({
      payments: [{ ...paymentRow, provider_status: 'PENDING', provider_transaction_id: null, provider_verified_at: null }],
    });
    setPgPoolOverrideForTesting(unverifiedFixture.pool);
    const unverified = await repository.findByStudentId('student-001');
    assert.equal(unverified.payments[0].evidenceStatus, 'PAYSTACK_UNVERIFIED');
    assert.equal(unverified.payments[0].providerTransactionId, null);
    console.log('[PASS] Pending or incomplete Paystack attempts are never reported as verified payment evidence.');

    const staffFixture = createPool({
      payments: [{ ...paymentRow, method: 'BANK_TRANSFER', provider_status: null, provider_transaction_id: null, provider_verified_at: null }],
    });
    setPgPoolOverrideForTesting(staffFixture.pool);
    const staff = await repository.findByStudentId('student-001');
    assert.equal(staff.payments[0].evidenceStatus, 'STAFF_RECORDED_REQUIRES_REVIEW');
    console.log('[PASS] Staff-recorded payments remain review-required and are not promoted to provider-verified evidence.');

    const mismatchFixture = createPool({
      payments: [{ ...paymentRow, joined_obligation_id: null }],
    });
    setPgPoolOverrideForTesting(mismatchFixture.pool);
    await assert.rejects(() => repository.findByStudentId('student-001'), /does not belong to the payment student/);
    console.log('[PASS] Cross-student or orphaned payment allocations fail closed.');

    const providerMismatchFixture = createPool({
      payments: [{ ...paymentRow, provider_student_id: 'another-student' }],
    });
    setPgPoolOverrideForTesting(providerMismatchFixture.pool);
    await assert.rejects(() => repository.findByStudentId('student-001'), /ownership or obligation linkage is inconsistent/);
    console.log('[PASS] Verified provider evidence with mismatched student ownership fails closed.');

    const providerAmountFixture = createPool({
      payments: [{ ...paymentRow, provider_amount: '24999.00' }],
    });
    setPgPoolOverrideForTesting(providerAmountFixture.pool);
    await assert.rejects(() => repository.findByStudentId('student-001'), /amounts do not match/);
    console.log('[PASS] Verified provider, payment and allocation amounts must agree exactly.');

    const emptyFixture = createPool({ obligations: [], payments: [] });
    setPgPoolOverrideForTesting(emptyFixture.pool);
    const empty = await repository.findByStudentId('student-001');
    assert.deepEqual(empty, { studentId: 'student-001', obligations: [], payments: [] });
    console.log('[PASS] A student with no fee obligations or payment records returns empty collections.');

    const invalidFixture = createPool();
    setPgPoolOverrideForTesting(invalidFixture.pool);
    await assert.rejects(() => repository.findByStudentId('  '), /invalid student id/);
    assert.equal(invalidFixture.statements.length, 0);
    console.log('[PASS] Invalid student IDs are rejected before opening a database connection.');

    console.log('RESULT: PostgreSQL read-only student fee evidence repository contract tests passed (mocked connection; no database connection or SQL execution).');
  } finally {
    setPgPoolOverrideForTesting(null);
    if (originalExpectedDatabase === undefined) {
      delete process.env.EDOCASTI_EXPECTED_DATABASE_NAME;
    } else {
      process.env.EDOCASTI_EXPECTED_DATABASE_NAME = originalExpectedDatabase;
    }
  }
}

main().catch((error) => {
  console.error('RESULT: PostgreSQL read-only student fee evidence repository contract tests failed.');
  console.error(error);
  process.exitCode = 1;
});
