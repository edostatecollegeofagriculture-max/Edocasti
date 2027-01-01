import assert from 'node:assert/strict';
import {
  findPostgresVerifiedAcceptancePayment,
  type AcceptanceFeeResolution,
} from '../server/services/studentClearance';
import type { PostgresStudentFeeEvidence } from '../server/persistence/postgresStudentFeeEvidenceRepository';

const resolution: AcceptanceFeeResolution = {
  feeCatalogItemId: 'catalog-acceptance',
  feeName: 'Admission Acceptance Fee',
  feeCode: 'ACCEPTANCE_FEE',
  amount: 50000,
  obligationId: 'obligation-1',
  obligationAmountDue: 50000,
  obligationAmountPaid: 50000,
  obligationBalance: 0,
  obligationStatus: 'PAID',
  source: 'ADMISSION',
};
const student = { id: 'student-1' };

function evidence(overrides: Record<string, any> = {}): PostgresStudentFeeEvidence {
  return {
    studentId: 'student-1',
    obligations: [],
    payments: [{
      paymentId: 'payment-1',
      receiptNumber: 'RCT-1',
      providerReference: 'EDOCASTI-PSK-REFERENCE',
      studentId: 'student-1',
      amount: '50000.00',
      method: 'PAYSTACK',
      recordedAt: '2026-12-19T10:00:00.000Z',
      allocations: [{
        obligationId: 'obligation-1',
        feeCatalogItemId: 'catalog-acceptance',
        feeNameSnapshot: 'Admission Acceptance Fee',
        feeCategorySnapshot: 'COMPULSORY',
        amountAllocated: '50000.00',
      }],
      evidenceStatus: 'PAYSTACK_VERIFIED',
      providerTransactionId: '123456789',
      verifiedAt: '2026-12-19T10:00:00.000Z',
      ...overrides,
    }],
  };
}

function run() {
  const verified = findPostgresVerifiedAcceptancePayment(evidence(), student, resolution, null);
  assert.equal(verified?.reference, 'EDOCASTI-PSK-REFERENCE');
  assert.equal(verified?.source, 'POSTGRES_RELATIONAL_LEDGER');
  console.log('[PASS] verified PostgreSQL Paystack evidence for the exact student, obligation and fee unlocks the evidence check');

  assert.equal(findPostgresVerifiedAcceptancePayment(evidence({ evidenceStatus: 'PAYSTACK_UNVERIFIED' }), student, resolution, null), null);
  console.log('[PASS] pending or incomplete Paystack evidence is ineligible');

  assert.equal(findPostgresVerifiedAcceptancePayment(evidence({ evidenceStatus: 'STAFF_RECORDED_REQUIRES_REVIEW', method: 'BANK_TRANSFER' }), student, resolution, null), null);
  console.log('[PASS] staff-recorded payment evidence remains review-required');

  assert.equal(findPostgresVerifiedAcceptancePayment(evidence({ studentId: 'student-2' }), student, resolution, null), null);
  console.log('[PASS] payment owned by another student is rejected');

  const wrongObligation = evidence();
  wrongObligation.payments[0].allocations[0].obligationId = 'obligation-other';
  assert.equal(findPostgresVerifiedAcceptancePayment(wrongObligation, student, resolution, null), null);
  console.log('[PASS] allocation to a different obligation is rejected');

  const wrongFee = evidence();
  wrongFee.payments[0].allocations[0].feeCatalogItemId = 'catalog-other';
  assert.equal(findPostgresVerifiedAcceptancePayment(wrongFee, student, resolution, null), null);
  console.log('[PASS] allocation to a different fee catalogue item is rejected');

  const underpaid = evidence();
  underpaid.payments[0].amount = '49999.99';
  assert.equal(findPostgresVerifiedAcceptancePayment(underpaid, student, resolution, null), null);
  console.log('[PASS] payment amount mismatch is rejected');

  const underallocated = evidence();
  underallocated.payments[0].allocations[0].amountAllocated = '49999.99';
  assert.equal(findPostgresVerifiedAcceptancePayment(underallocated, student, resolution, null), null);
  console.log('[PASS] insufficient allocation is rejected');

  const missingTransaction = evidence({ providerTransactionId: null });
  assert.equal(findPostgresVerifiedAcceptancePayment(missingTransaction, student, resolution, null), null);
  console.log('[PASS] missing provider transaction ID is rejected');

  const reset = { status: 'UNPAID', correctedAt: '2026-12-20T00:00:00.000Z' };
  assert.equal(findPostgresVerifiedAcceptancePayment(evidence(), student, resolution, reset), null);
  console.log('[PASS] pre-reset verification cannot satisfy a reopened obligation');

  const afterReset = evidence();
  afterReset.payments[0].verifiedAt = '2026-12-21T10:00:00.000Z';
  assert.ok(findPostgresVerifiedAcceptancePayment(afterReset, student, resolution, reset));
  console.log('[PASS] new verified payment after reset restores evidence eligibility');

  const ambiguous = evidence();
  ambiguous.payments.push({ ...ambiguous.payments[0], paymentId: 'payment-2', receiptNumber: 'RCT-2', providerReference: 'SECOND-REFERENCE' });
  assert.throws(
    () => findPostgresVerifiedAcceptancePayment(ambiguous, student, resolution, null),
    (error: any) => error?.code === 'ACCEPTANCE_FEE_PAYMENT_AMBIGUOUS'
  );
  console.log('[PASS] multiple matching verified payments fail closed for reconciliation');

  console.log('RESULT: PostgreSQL clearance evidence regression tests passed.');
}

run();
