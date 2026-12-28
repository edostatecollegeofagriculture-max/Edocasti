import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initializeSqliteFeeSchema } from '../server/services/sqliteFeeSchema';
import * as fee from '../server/services/sqliteFeeRepository';

const db = new DatabaseSync(':memory:');

try {
  initializeSqliteFeeSchema(db);

  const actor = 'sqlite-obligation-test-admin';

  const admissionFee = fee.createSqliteFeeCatalogItem(db, {
    name: 'Test Admission Fee',
    amount: 50000,
    feeType: 'ONE_TIME',
    category: 'COMPULSORY',
    description: 'Admission obligation test',
    actorUserId: actor,
  });

  const sessionFee = fee.createSqliteFeeCatalogItem(db, {
    name: 'Test Session Fee',
    amount: 75000,
    feeType: 'PER_SESSION',
    category: 'COMPULSORY',
    description: 'Recurring obligation test',
    actorUserId: actor,
  });

  const schedule = fee.createSqliteProgramFeeSchedule(db, {
    programmeId: 'TEST-ND-AGRIC',
    session: '2026/2027',
    level: 'ND I',
    actorUserId: actor,
  });

  fee.addSqliteFeeScheduleItem(db, {
    scheduleId: schedule.id,
    feeCatalogItemId: admissionFee.id,
    actorUserId: actor,
  });

  fee.addSqliteFeeScheduleItem(db, {
    scheduleId: schedule.id,
    feeCatalogItemId: sessionFee.id,
    actorUserId: actor,
  });

  fee.publishSqliteProgramFeeSchedule(db, schedule.id, actor);

  const admission = fee.generateSqliteStudentFeeObligations(db, {
    studentId: 'TEST-STUDENT-ADMISSION',
    programmeId: 'TEST-ND-AGRIC',
    session: '2026/2027',
    level: 'ND I',
    source: 'ADMISSION',
    actorUserId: actor,
  });

  assert.equal(admission.generatedCount, 2);
  assert.equal(admission.skippedCount, 0);
  assert.equal(admission.totalAmount, 125000);

  const admissionRows = db.prepare(`
    SELECT fee_name_snapshot, fee_type_snapshot, amount_due, balance, status
    FROM student_fee_obligations
    WHERE student_id = ?
    ORDER BY fee_name_snapshot
  `).all('TEST-STUDENT-ADMISSION') as Array<{
    fee_name_snapshot: string;
    fee_type_snapshot: string;
    amount_due: number;
    balance: number;
    status: string;
  }>;

  assert.equal(admissionRows.length, 2);
  assert.ok(admissionRows.some((row) =>
    row.fee_type_snapshot === 'ONE_TIME' &&
    Number(row.amount_due) === 50000
  ));
  assert.ok(admissionRows.some((row) =>
    row.fee_type_snapshot === 'PER_SESSION' &&
    Number(row.amount_due) === 75000
  ));
  assert.ok(admissionRows.every((row) =>
    Number(row.balance) === Number(row.amount_due) &&
    row.status === 'UNPAID'
  ));

  console.log('PASS: ADMISSION generates one-time and per-session obligations');

  const repeatedAdmission = fee.generateSqliteStudentFeeObligations(db, {
    studentId: 'TEST-STUDENT-ADMISSION',
    programmeId: 'TEST-ND-AGRIC',
    session: '2026/2027',
    level: 'ND I',
    source: 'ADMISSION',
    actorUserId: actor,
  });

  assert.equal(repeatedAdmission.generatedCount, 0);
  assert.equal(repeatedAdmission.skippedCount, 2);

  console.log('PASS: repeated ADMISSION generation skips duplicates');

  const newSession = fee.generateSqliteStudentFeeObligations(db, {
    studentId: 'TEST-STUDENT-RETURNING',
    programmeId: 'TEST-ND-AGRIC',
    session: '2026/2027',
    level: 'ND I',
    source: 'NEW_SESSION',
    actorUserId: actor,
  });

  assert.equal(newSession.generatedCount, 1);
  assert.equal(newSession.skippedCount, 0);
  assert.equal(newSession.totalAmount, 75000);

  const returningRows = db.prepare(`
    SELECT fee_type_snapshot, amount_due
    FROM student_fee_obligations
    WHERE student_id = ?
  `).all('TEST-STUDENT-RETURNING') as Array<{
    fee_type_snapshot: string;
    amount_due: number;
  }>;

  assert.equal(returningRows.length, 1);
  assert.equal(returningRows[0].fee_type_snapshot, 'PER_SESSION');
  assert.equal(Number(returningRows[0].amount_due), 75000);

  console.log('PASS: NEW_SESSION generates only per-session obligations');

  const repeatedNewSession = fee.generateSqliteStudentFeeObligations(db, {
    studentId: 'TEST-STUDENT-RETURNING',
    programmeId: 'TEST-ND-AGRIC',
    session: '2026/2027',
    level: 'ND I',
    source: 'NEW_SESSION',
    actorUserId: actor,
  });

  assert.equal(repeatedNewSession.generatedCount, 0);
  assert.equal(repeatedNewSession.skippedCount, 1);

  console.log('PASS: repeated NEW_SESSION generation skips duplicates');
  console.log('SQLITE STUDENT FEE OBLIGATIONS TEST PASSED');
} finally {
  db.close();
}
