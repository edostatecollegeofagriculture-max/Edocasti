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
  provider_reference: 'EDOCASTI-PSK-TEST',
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
      const normalized = sql.trim().replace(/\\s+/g, ' ').toUpperCase();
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

async function read(repository: PostgresStudentFeeEvidenceRepository, options: Parameters<typeof createPool>[0] = {}) {
  const fixture = createPool(options);
  setPgPoolOverrideForTesting(fixture.pool);
  const result = await repository.findByStudentId('student-001');
  return { result, fixture };
}

async function main() {
  try {
    const repository = new PostgresStudentFeeEvidenceRepository();
    const { result, fixture } = await read(repository);
    assert.equal(result.studentId, 'student-001');
    assert.equal(result.obligations.length, 1);
    assert.equal(result.obligations[0].balance, '0.00');
    assert.equal(result.obligations[0].amountDue, '25000.00');
    assert.equal(result.payments.length, 1);
    assert.equal(result.payments[0].evidenceStatus, 'PAYSTACK_VERIFIED');
    assert.equal(result.payments[0].providerTransactionId, '9007199254740993');
    assert.equal(result.payments[0].allocations.length, 1);
    assert.equal(result.payments[0].allocations[0].amountAllocated, '25000.00');
    const readOnlyIndex = fixture.statements.findIndex((entry) => entry.sql === 'SET TRANSACTION READ ONLY');
    const obligationIndex = fixture.statements.findIndex((entry) => entry.sql.startsWith('SELECT ID, STUDENT_ID, PROGRAMME_ID'));
    const paymentIndex = fixture.statements.findIndex((entry) => entry.sql.startsWith('SELECT P.ID AS PAYMENT_ID'));
    assert.ok(readOnlyIndex >= 0 && readOnlyIndex < obligationIndex && obligationIndex < paymentIndex);
    assert.deepEqual(fixture.statements[obligationIndex].params, ['student-001']);
    assert.deepEqual(fixture.statements[paymentIndex].params, ['student-001']);
    assert.ok(fixture.statements[paymentIndex].sql.includes('PAYMENT_PROVIDER_ATTEMPTS'));
    assert.ok(!fixture.statements[paymentIndex].sql.includes('PASSWORD_HASH'));
    assert.equal(fixture.releaseCount(), 1);
    console.log('[PASS] Single-allocation verified payment is returned once with exact decimal and BIGINT strings.');

    const secondAllocation = {
      ...paymentRow,
      obligation_id: 'obligation-002',
      joined_obligation_id: 'obligation-002',
      fee_catalog_item_id: 'fee-002',
      fee_name_snapshot: 'Tuition Fee',
      amount_allocated: '15000.00',
    };
    const firstAllocation = {
      ...paymentRow,
      obligation_id: 'obligation-001',
      joined_obligation_id: 'obligation-001',
      amount_allocated: '10000.00',
    };
    const multi = await read(repository, { payments: [firstAllocation, secondAllocation] });
    assert.equal(multi.result.payments.length, 1);
    assert.equal(multi.result.payments[0].allocations.length, 2);
    assert.equal(multi.result.payments[0].allocations[0].amountAllocated, '10000.00');
    assert.equal(multi.result.payments[0].allocations[1].amountAllocated, '15000.00');
    console.log('[PASS] Multiple allocations are grouped under one payment and their exact sum matches the payment amount.');

    await assert.rejects(
      () => read(repository, { payments: [firstAllocation, { ...secondAllocation, amount_allocated: '14999.99' }] }),
      /total allocation amounts do not match/,
    );
    console.log('[PASS] Verified payment fails closed when total allocations differ from the payment amount.');

    await assert.rejects(
      () => read(repository, { payments: [{ ...paymentRow, obligation_id: null, joined_obligation_id: null, fee_catalog_item_id: null, fee_name_snapshot: null, fee_category_snapshot: null, amount_allocated: null }] }),
      /obligation linkage is inconsistent/,
    );
    console.log('[PASS] Verified payment without a linked allocation fails closed.');

    const unverified = await read(repository, {
      payments: [{ ...paymentRow, provider_reference: 'EDOCASTI-PSK-TEST',
    provider_status: 'PENDING', provider_transaction_id: null, provider_verified_at: null }],
    });
    assert.equal(unverified.result.payments[0].evidenceStatus, 'PAYSTACK_UNVERIFIED');
    assert.equal(unverified.result.payments[0].providerTransactionId, null);
    console.log('[PASS] Pending or incomplete Paystack attempts are never reported as verified payment evidence.');

    const staff = await read(repository, {
      payments: [{ ...paymentRow, method: 'BANK_TRANSFER', provider_reference: 'EDOCASTI-PSK-TEST',
    provider_status: null, provider_transaction_id: null, provider_verified_at: null }],
    });
    assert.equal(staff.result.payments[0].evidenceStatus, 'STAFF_RECORDED_REQUIRES_REVIEW');
    console.log('[PASS] Staff-recorded payments remain review-required.');

    await assert.rejects(
      () => read(repository, { payments: [{ ...paymentRow, joined_obligation_id: null }] }),
      /does not belong to the payment student/,
    );
    console.log('[PASS] Cross-student or orphaned payment allocations fail closed.');

    await assert.rejects(
      () => read(repository, { payments: [{ ...paymentRow, provider_student_id: 'another-student' }] }),
      /ownership or obligation linkage is inconsistent/,
    );
    console.log('[PASS] Verified provider evidence with mismatched student ownership fails closed.');

    const empty = await read(repository, { obligations: [], payments: [] });
    assert.deepEqual(empty.result, { studentId: 'student-001', obligations: [], payments: [] });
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
