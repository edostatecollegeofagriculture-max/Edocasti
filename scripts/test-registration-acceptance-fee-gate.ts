import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  evaluateMysqlAcceptanceFeeEligibility
} from '../server/services/registrationEligibility';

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

// Contract checks ensure the production route invokes the tested helper and
// the MySQL repository scopes obligations to the requested student.
const apiSource = fs.readFileSync('server/routes/api.ts', 'utf8');
const mysqlSource = fs.readFileSync('server/services/mysqlFeeRepository.ts', 'utf8');
assert.ok(apiSource.replace(/\r\n/g, '\n').includes('evaluateMysqlAcceptanceFeeEligibility(\n        obligations,\n        String(student.id)'));
assert.ok(mysqlSource.includes('WHERE o.student_id=?'));
console.log('[PASS] registration route calls the tested helper with the authenticated student ID');
console.log('[PASS] MySQL obligation query is scoped by student ID');

console.log('\nALL REGISTRATION ACCEPTANCE-FEE GATE TESTS PASSED.');
