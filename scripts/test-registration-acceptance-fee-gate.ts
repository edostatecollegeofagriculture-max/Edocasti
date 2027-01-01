import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  evaluateMysqlAcceptanceFeeEligibility
} from '../server/services/registrationEligibility';
import { hasStudentPaidAcceptanceFee } from '../server/services/acceptanceFee';

const studentId = 'student-100';

function test(name: string, run: () => void) {
  run();
  console.log('[PASS] ' + name);
}

// Mocked rows shaped like getMysqlStudentFees() results.
// No repository, database adapter, server, or database connection is imported.
test('paid acceptance obligation allows registration eligibility', () => {
  assert.equal(evaluateMysqlAcceptanceFeeEligibility([
    { student_id: studentId, fee_code: 'ACCEPTANCE_FEE', balance: 0, status: 'PAID' }
  ], studentId), true);
});

test('unpaid acceptance obligation blocks registration eligibility', () => {
  assert.equal(evaluateMysqlAcceptanceFeeEligibility([
    { student_id: studentId, fee_code: 'ACCEPTANCE_FEE', balance: 2500, status: 'PART_PAID' }
  ], studentId), false);
});

test('missing acceptance obligation blocks registration eligibility', () => {
  assert.equal(evaluateMysqlAcceptanceFeeEligibility([
    { student_id: studentId, fee_code: 'TUITION_FEE', balance: 0, status: 'PAID' }
  ], studentId), false);
});

test('another student paid acceptance obligation cannot satisfy this student', () => {
  assert.equal(evaluateMysqlAcceptanceFeeEligibility([
    { student_id: 'student-200', fee_code: 'ACCEPTANCE_FEE', balance: 0, status: 'PAID' }
  ], studentId), false);
});

test('invalid balance for this student fails closed', () => {
  assert.throws(() => evaluateMysqlAcceptanceFeeEligibility([
    { student_id: studentId, fee_code: 'ACCEPTANCE_FEE', balance: 'not-a-number' }
  ], studentId), /status is unavailable/);
});

test('null or blank balance fails closed rather than being treated as zero', () => {
  for (const balance of [null, '']) {
    assert.throws(() => evaluateMysqlAcceptanceFeeEligibility([
      { student_id: studentId, fee_code: 'ACCEPTANCE_FEE', balance }
    ], studentId), /status is unavailable/);
  }
});

test('unavailable repository response fails closed', () => {
  assert.throws(() => evaluateMysqlAcceptanceFeeEligibility(null, studentId), /status is unavailable/);
});

test('missing student identity fails closed', () => {
  assert.throws(() => evaluateMysqlAcceptanceFeeEligibility([
    { fee_code: 'ACCEPTANCE_FEE', balance: 0 }
  ], studentId), /status is unavailable/);
});

test('empty student ID fails closed', () => {
  assert.throws(() => evaluateMysqlAcceptanceFeeEligibility([], '  '), /student ID is required/);
});

test('administrative acceptance reset overrides stale legacy paid flags', () => {
  const state: Record<string, any> = {
    students: [],
    invoices: [{
      id: 'inv-acc-legacy',
      studentId,
      title: 'Admission Acceptance Fee',
      amount: 50000,
      amountPaid: 50000,
      status: 'PAID',
    }],
    payments: [],
    studentFeeObligations: [{
      id: 'obligation-1',
      studentId,
      feeNameSnapshot: 'Admission Acceptance Fee',
      amountDue: 50000,
      amountPaid: 0,
      balance: 50000,
      status: 'PAID',
      lastPaymentAt: '2026-12-10T10:00:00Z',
    }],
    feeStatusCorrections: [{
      studentId,
      feeItemId: 'obligation-obligation-1',
      status: 'UNPAID',
      correctedAt: '2026-12-18T10:00:00Z',
    }],
  };
  const student = {
    id: studentId,
    acceptanceFeePaid: true,
    acceptancePaidAt: '2026-12-10T10:00:00Z',
  };
  assert.equal(hasStudentPaidAcceptanceFee(state, student), false,
    'legacy invoice status, obligation status and stale student flags are not proof of payment');

  student.acceptancePaidAt = '2026-12-19T10:00:00Z';
  assert.equal(hasStudentPaidAcceptanceFee(state, student), false,
    'a later legacy flag without a verified provider transaction must not unlock access');

  state.payments.push({
    id: 'verified-acceptance-payment',
    reference: 'EDOCASTI-PSK-ACCEPTANCE-1',
    provider: 'Paystack',
    providerTransactionId: '987654',
    status: 'VERIFIED',
    verifiedAt: '2026-12-19T10:00:00Z',
    studentId,
    feeItemId: 'obligation-obligation-1',
    amount: 10000,
  });
  assert.equal(hasStudentPaidAcceptanceFee(state, student), false,
    'a partial verified payment must not unlock the full acceptance fee');

  state.payments.push({
    id: 'duplicate-transaction-record',
    reference: 'DUPLICATE-REF',
    provider: 'Paystack',
    providerTransactionId: '987654',
    status: 'VERIFIED',
    verifiedAt: '2026-12-19T10:00:00Z',
    studentId,
    feeItemId: 'obligation-obligation-1',
    amount: 40000,
  });
  assert.equal(hasStudentPaidAcceptanceFee(state, student), false,
    'duplicate records for one provider transaction must not be counted twice');

  state.payments[0].amount = 50000;
  assert.equal(hasStudentPaidAcceptanceFee(state, student), true,
    'a full verified provider payment after the administrative reset may unlock the fee');

  state.payments[0].providerTransactionId = '';
  assert.equal(hasStudentPaidAcceptanceFee(state, student), false,
    'a VERIFIED label without a provider transaction ID is not sufficient evidence');
});


// Contract checks ensure the production route invokes the tested helper and
// the MySQL repository scopes obligations to the requested student.
const apiSource = fs.readFileSync('server/routes/api.ts', 'utf8');
const mysqlSource = fs.readFileSync('server/services/mysqlFeeRepository.ts', 'utf8');
assert.ok(apiSource.replace(/\r\n/g, '\n').includes('evaluateMysqlAcceptanceFeeEligibility(\n        obligations,\n        String(student.id)'));
assert.match(apiSource, /status !== 'UNPAID'[\s\S]{0,300}PAYMENT_VERIFICATION_REQUIRED/,
  'Super Admin corrections may reopen a fee but cannot declare it paid');
assert.match(apiSource, /const acceptanceFeePaid = hasStudentPaidAcceptanceFee\(state, student\)/,
  'Admissions payment status must use verified acceptance-fee evidence');
assert.ok(mysqlSource.includes('WHERE o.student_id=?'));
console.log('[PASS] registration route calls the tested helper with the authenticated student ID');
console.log('[PASS] MySQL obligation query is scoped by student ID');

console.log('\nALL REGISTRATION ACCEPTANCE-FEE GATE TESTS PASSED.');
