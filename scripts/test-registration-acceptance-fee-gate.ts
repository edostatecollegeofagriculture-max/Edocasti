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
    invoices: [],
    studentFeeObligations: [{
      id: 'obligation-1',
      studentId,
      feeNameSnapshot: 'Admission Acceptance Fee',
      amountDue: 50000,
      amountPaid: 0,
      balance: 50000,
      status: 'UNPAID',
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
  assert.equal(hasStudentPaidAcceptanceFee(state, student), false);
  student.acceptanceFeePaid = true;
  student.acceptancePaidAt = '2026-12-19T10:00:00Z';
  assert.equal(hasStudentPaidAcceptanceFee(state, student), true);
  state.studentFeeObligations[0].lastPaymentAt = '2026-12-19T10:00:00Z';
  state.studentFeeObligations[0].amountPaid = 10000;
  state.studentFeeObligations[0].balance = 40000;
  state.studentFeeObligations[0].status = 'PARTIALLY_PAID';
  student.acceptanceFeePaid = false;
  student.acceptancePaidAt = '';
  assert.equal(hasStudentPaidAcceptanceFee(state, student), false);
});


// Contract checks ensure the production route invokes the tested helper and
// the MySQL repository scopes obligations to the requested student.
const apiSource = fs.readFileSync('server/routes/api.ts', 'utf8');
const mysqlSource = fs.readFileSync('server/services/mysqlFeeRepository.ts', 'utf8');
assert.ok(apiSource.replace(/\r\n/g, '\n').includes('evaluateMysqlAcceptanceFeeEligibility(\n        obligations,\n        String(student.id)'));
assert.ok(mysqlSource.includes('WHERE o.student_id=?'));
console.log('[PASS] registration route calls the tested helper with the authenticated student ID');
console.log('[PASS] MySQL obligation query is scoped by student ID');

console.log('\nALL REGISTRATION ACCEPTANCE-FEE GATE TESTS PASSED.');
