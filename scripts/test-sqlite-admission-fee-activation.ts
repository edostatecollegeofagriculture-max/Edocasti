import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initializeSqliteFeeSchema } from '../server/services/sqliteFeeSchema';
import * as fee from '../server/services/sqliteFeeRepository';

const db = new DatabaseSync(':memory:');

try {
  initializeSqliteFeeSchema(db);

  const actor = 'sqlite-admission-activation-test-admin';

  const admissionFee = fee.createSqliteFeeCatalogItem(db, {
    name: 'Activation Test Admission Fee',
    amount: 50000,
    feeType: 'ONE_TIME',
    category: 'COMPULSORY',
    description: 'Admission activation test',
    actorUserId: actor,
  });

  const sessionFee = fee.createSqliteFeeCatalogItem(db, {
    name: 'Activation Test Session Fee',
    amount: 75000,
    feeType: 'PER_SESSION',
    category: 'COMPULSORY',
    description: 'Session activation test',
    actorUserId: actor,
  });

  const schedule = fee.createSqliteProgramFeeSchedule(db, {
    programmeId: 'TEST-ND-ACTIVATION',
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

  const activation = {
    applicationId: 'TEST-APP-ACTIVATION-001',
    studentId: 'TEST-STUDENT-ACTIVATION-001',
    programmeId: 'TEST-ND-ACTIVATION',
    session: '2026/2027',
    level: 'ND I',
    activatedBy: actor,
  };

  const started = fee.startSqliteAdmissionFeeActivation(db, activation);

  assert.equal(started.status, 'PENDING');
  assert.equal(started.alreadyCompleted, false);

  const obligations = fee.generateSqliteStudentFeeObligations(db, {
    studentId: activation.studentId,
    programmeId: activation.programmeId,
    session: activation.session,
    level: activation.level,
    source: 'ADMISSION',
    actorUserId: actor,
  });

  assert.equal(obligations.generatedCount, 2);
  assert.equal(obligations.totalAmount, 125000);

  fee.completeSqliteAdmissionFeeActivation(db, {
    ...activation,
    generatedCount: obligations.generatedCount,
    skippedCount: obligations.skippedCount,
    totalAmount: obligations.totalAmount,
  });

  const completed = db.prepare(`
    SELECT status, attempts, completed_at
    FROM admission_fee_activation_ledger
    WHERE application_id = ?
  `).get(activation.applicationId) as {
    status: string;
    attempts: number;
    completed_at: string | null;
  };

  assert.equal(completed.status, 'COMPLETED');
  assert.equal(Number(completed.attempts), 1);
  assert.ok(completed.completed_at);

  console.log('PASS: first activation generates obligations and completes ledger');

  const duplicate = fee.startSqliteAdmissionFeeActivation(db, activation);

  assert.equal(duplicate.alreadyCompleted, true);
  assert.equal(duplicate.status, 'COMPLETED');

  const obligationCount = db.prepare(`
    SELECT COUNT(*) AS count
    FROM student_fee_obligations
    WHERE student_id = ?
  `).get(activation.studentId) as { count: number };

  assert.equal(Number(obligationCount.count), 2);

  console.log('PASS: repeated activation detects completion without duplicate obligations');

  const retrySchedule = fee.createSqliteProgramFeeSchedule(db, {
    programmeId: 'TEST-ND-ACTIVATION-RETRY',
    session: '2026/2027',
    level: 'ND I',
    actorUserId: actor,
  });

  fee.addSqliteFeeScheduleItem(db, {
    scheduleId: retrySchedule.id,
    feeCatalogItemId: admissionFee.id,
    actorUserId: actor,
  });

  fee.addSqliteFeeScheduleItem(db, {
    scheduleId: retrySchedule.id,
    feeCatalogItemId: sessionFee.id,
    actorUserId: actor,
  });

  const retryActivation = {
    applicationId: 'TEST-APP-ACTIVATION-RETRY',
    studentId: 'TEST-STUDENT-ACTIVATION-RETRY',
    programmeId: 'TEST-ND-ACTIVATION-RETRY',
    session: '2026/2027',
    level: 'ND I',
    activatedBy: actor,
  };

  fee.startSqliteAdmissionFeeActivation(db, retryActivation);

  assert.throws(() => {
    fee.generateSqliteStudentFeeObligations(db, {
      studentId: retryActivation.studentId,
      programmeId: retryActivation.programmeId,
      session: retryActivation.session,
      level: retryActivation.level,
      source: 'ADMISSION',
      actorUserId: actor,
    });
  });

  fee.failSqliteAdmissionFeeActivation(db, retryActivation);

  const failed = db.prepare(`
    SELECT status, completed_at
    FROM admission_fee_activation_ledger
    WHERE application_id = ?
  `).get(retryActivation.applicationId) as {
    status: string;
    completed_at: string | null;
  };

  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.completed_at, null);

  console.log('PASS: failed generation records a retryable FAILED activation');

  const retryable = fee.listSqliteRetryableAdmissionFeeActivations(db);

  assert.ok(retryable.some((item) =>
    item.applicationId === retryActivation.applicationId &&
    item.status === 'FAILED'
  ));

  console.log('PASS: failed activation appears in retry list');

  fee.publishSqliteProgramFeeSchedule(db, retrySchedule.id, actor);

  const retryStarted = fee.startSqliteAdmissionFeeActivation(db, retryActivation);

  assert.equal(retryStarted.alreadyCompleted, false);
  assert.equal(retryStarted.status, 'PENDING');

  const retriedObligations = fee.generateSqliteStudentFeeObligations(db, {
    studentId: retryActivation.studentId,
    programmeId: retryActivation.programmeId,
    session: retryActivation.session,
    level: retryActivation.level,
    source: 'ADMISSION',
    actorUserId: actor,
  });

  assert.equal(retriedObligations.generatedCount, 2);
  assert.equal(retriedObligations.totalAmount, 125000);

  fee.completeSqliteAdmissionFeeActivation(db, {
    ...retryActivation,
    generatedCount: retriedObligations.generatedCount,
    skippedCount: retriedObligations.skippedCount,
    totalAmount: retriedObligations.totalAmount,
  });

  const retried = db.prepare(`
    SELECT status, attempts, completed_at
    FROM admission_fee_activation_ledger
    WHERE application_id = ?
  `).get(retryActivation.applicationId) as {
    status: string;
    attempts: number;
    completed_at: string | null;
  };

  assert.equal(retried.status, 'COMPLETED');
  assert.equal(Number(retried.attempts), 2);
  assert.ok(retried.completed_at);

  console.log('PASS: failed activation can be retried and completed');
  console.log('SQLITE ADMISSION FEE ACTIVATION TEST PASSED');
} finally {
  db.close();
}