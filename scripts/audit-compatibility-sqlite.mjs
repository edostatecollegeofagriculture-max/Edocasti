import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';

const file = process.argv[2];
const db = new DatabaseSync(file, { readOnly: true });

try {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table'"
  ).all();

  assert.deepEqual(
    tables.map(x => x.name),
    ['ecasti_application_state'],
    'Unexpected database tables.'
  );

  const row = db.prepare(`
    SELECT singleton_id, state, revision
    FROM ecasti_application_state
  `).get();

  assert.equal(Number(row.singleton_id), 1);
  assert.equal(Number(row.revision), 1);

  const state = JSON.parse(row.state);

  const collections = [
    'users', 'departments', 'programmes', 'courses', 'students',
    'applications', 'registrations', 'results', 'payments',
    'auditLogs', 'newsArticles', 'schools',
    'supportingDocumentConfigs', 'resultComplaints',
    'advancementRequests', 'guestUploadedDocuments'
  ];

  for (const key of collections) {
    assert.ok(Array.isArray(state[key]), `${key} is not an array.`);
    console.log(`${key}: ${state[key].length}`);
  }

  assert.equal(state.schools.length, 4);
  assert.equal(state.supportingDocumentConfigs.length, 14);
  assert.equal(state.resultComplaints.length, 0);
  assert.equal(state.advancementRequests.length, 0);
  assert.equal(state.guestUploadedDocuments.length, 0);

  assert.equal(state.departments.length, 1);
  assert.equal(state.programmes.length, 1);
  assert.equal(state.courses.length, 12);
  assert.equal(state.students.length, 1);

  const schoolIds = new Set(state.schools.map(x => x.id));

  for (const collection of [
    'departments', 'programmes', 'courses', 'students'
  ]) {
    for (const record of state[collection]) {
      assert.ok(
        schoolIds.has(record.schoolId),
        `${collection} record ${record.id} has an invalid schoolId.`
      );
    }
  }

  const department = state.departments[0];
  const programme = state.programmes[0];

  assert.equal(department.id, 'dept-ecasti-ga');
  assert.equal(programme.id, 'prog-ecasti-at');
  assert.equal(programme.departmentId, department.id);

  for (const course of state.courses) {
    assert.equal(course.departmentId, department.id);
    assert.equal(course.programmeId, programme.id);
  }

  for (const student of state.students) {
    assert.equal(student.departmentId, department.id);
    assert.equal(student.programmeId, programme.id);
  }

  assert.ok(state.schools.every(
    school => !school.deanUserId && !school.deanId
  ), 'Unexpected dean assignment found.');

  assert.ok(state.settings && typeof state.settings === 'object');
  assert.ok(
    typeof state.settings.currentSession === 'string',
    'Current session setting is missing.'
  );

  console.log('\n[PASS] Read-only compatibility database audit completed.');
  console.log(`Revision: ${row.revision}`);
  console.log(`Current session: ${state.settings.currentSession}`);
  console.log(`Current semester: ${state.settings.currentSemester}`);
} finally {
  db.close();
}