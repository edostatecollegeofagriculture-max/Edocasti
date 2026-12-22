import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initializeSqliteFeeSchema } from '../server/services/sqliteFeeSchema';
import * as fee from '../server/services/sqliteFeeRepository';

const db = new DatabaseSync(':memory:');

try {
  initializeSqliteFeeSchema(db);

  const actor = 'sqlite-test-admin';

  const catalog = fee.createSqliteFeeCatalogItem(db, {
    name: 'Test Acceptance Fee',
    amount: 50000,
    feeType: 'ONE_TIME',
    category: 'COMPULSORY',
    description: 'Temporary repository test',
    actorUserId: actor,
  });

  assert.ok(catalog.id);

  const schedule = fee.createSqliteProgramFeeSchedule(db, {
    programmeId: 'TEST-ND-AGRIC',
    session: '2026/2027',
    level: 'ND I',
    actorUserId: actor,
  });

  assert.ok(schedule.id);
  assert.equal(schedule.status, 'DRAFT');
  assert.equal(schedule.isActive, true);

  const item = fee.addSqliteFeeScheduleItem(db, {
    scheduleId: schedule.id,
    feeCatalogItemId: catalog.id,
    actorUserId: actor,
  });

  assert.equal(item.effectiveAmount, 50000);

  const updated = fee.updateSqliteFeeScheduleItem(db, {
    scheduleId: schedule.id,
    itemId: item.id,
    amountOverride: 45000,
    allocationPriority: 10,
    actorUserId: actor,
  });

  assert.equal(updated.effectiveAmount, 45000);

  const detail = fee.getSqliteProgramFeeSchedule(db, schedule.id);
  assert.equal(detail.items.length, 1);
  assert.equal(detail.items[0].baseAmountSnapshot, 50000);
  assert.equal(detail.items[0].effectiveAmount, 45000);

  fee.publishSqliteProgramFeeSchedule(db, schedule.id, actor);
  assert.equal(fee.getSqliteProgramFeeSchedule(db, schedule.id).status, 'PUBLISHED');

  fee.unpublishSqliteProgramFeeSchedule(db, schedule.id, actor);
  assert.equal(fee.getSqliteProgramFeeSchedule(db, schedule.id).status, 'DRAFT');

  const clone = fee.cloneSqliteProgramFeeSchedule(db, {
    sourceScheduleId: schedule.id,
    actorUserId: actor,
  });

  assert.ok(clone.id);
  assert.equal(clone.isActive, false);
  assert.equal(fee.getSqliteProgramFeeSchedule(db, clone.id).items.length, 1);

  fee.setSqliteFeeScheduleActive(db, schedule.id, false, actor);
  fee.setSqliteFeeScheduleActive(db, clone.id, true, actor);

  assert.equal(fee.getSqliteProgramFeeSchedule(db, clone.id).isActive, true);

  const auditCount = Number(
    (db.prepare('SELECT COUNT(*) AS count FROM fee_audit_logs').get() as { count: number }).count
  );

  assert.ok(auditCount >= 8);
  assert.throws(() => db.prepare('DELETE FROM fee_audit_logs').run());

  console.log('PASS: catalogue creation');
  console.log('PASS: schedule creation and item snapshots');
  console.log('PASS: amount override and priority update');
  console.log('PASS: publish and unpublish');
  console.log('PASS: clone and activation/deactivation');
  console.log('PASS: audit records and append-only protection');
  console.log('AUDIT RECORDS:', auditCount);
  console.log('SQLITE FEE REPOSITORY SMOKE TEST PASSED');
} finally {
  db.close();
}
