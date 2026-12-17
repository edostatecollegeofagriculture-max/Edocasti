import assert from 'node:assert/strict';
import { resetApplicationAdmissionState } from '../server/services/admissionReset';

const state = {
  applications: [],
  students: [
    {
      id: 'student-1',
      userId: 'user-1',
      applicationId: 'application-1',
      matricNumber: 'MAT-001',
    },
  ],
  users: [
    {
      id: 'user-1',
      role: 'STUDENT',
      studentId: 'student-1',
      matricNumber: 'MAT-001',
    },
  ],
};

const app = {
  id: 'application-1',
  userId: 'user-1',
  status: 'ACCEPTED',
  admissionStatus: 'Accepted',
  admissionDecisionStatus: 'ADMITTED',
  admissionDecisionAt: '2026-12-17T00:00:00Z',
  admissionDecisionBy: 'Super Admin',
  admittedMatricNumber: 'MAT-001',
  admissionLetterIssuedAt: '2026-12-17T00:00:00Z',
  admissionLetterRendered: 'letter',
  offerResponse: 'ACCEPTED',
  offerRespondedAt: '2026-12-17T00:00:00Z',
  isUnlockedForEdit: false,
};

const result = resetApplicationAdmissionState(state, app, 'PENDING');

assert.equal(app.status, 'PENDING');
assert.equal(app.admissionStatus, 'Pending');
assert.equal(app.admissionDecisionStatus, null);
assert.equal(app.admissionDecisionAt, null);
assert.equal(app.admissionDecisionBy, null);
assert.equal(app.offerResponse, null);
assert.equal(app.offerRespondedAt, null);
assert.equal(app.isUnlockedForEdit, true);
assert.equal('admittedMatricNumber' in app, false);
assert.equal('admissionLetterIssuedAt' in app, false);
assert.equal('admissionLetterRendered' in app, false);
assert.deepEqual(state.students, []);
assert.equal(state.users[0].role, 'APPLICANT');
assert.equal(state.users[0].studentId, null);
assert.equal(state.users[0].matricNumber, null);
assert.deepEqual(result, {
  removedMatrics: ['MAT-001'],
  resetUserId: 'user-1',
});

console.log('[PASS] PENDING reset clears admission decision and linked student access');
