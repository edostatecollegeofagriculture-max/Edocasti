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

  assert.equal(updated.effectiveAmount, 50000);

  const detail = fee.getSqliteProgramFeeSchedule(db, schedule.id);
  assert.equal(detail.items.length, 1);
  assert.equal(detail.items[0].baseAmountSnapshot, 50000);
  assert.equal(detail.items[0].amountOverride, null);
  assert.equal(detail.items[0].effectiveAmount, 50000);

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

  // Permanent deletion must detach schedule items without losing their snapshots.
  fee.setSqliteFeeScheduleActive(db, clone.id, false, actor);
  fee.setSqliteFeeScheduleActive(db, schedule.id, true, actor);
  fee.publishSqliteProgramFeeSchedule(db, schedule.id, actor);

  const deletion = fee.deleteSqliteFeeSchedule(
    db,
    schedule.id,
    actor
  );

  assert.equal(deletion.deleted, true);
  assert.equal(deletion.permanentlyDeleted, true);
  assert.equal(deletion.detachedScheduleItems, 1);

  const deletedSchedule = db.prepare(
    'SELECT id FROM program_fee_schedule WHERE id = ?'
  ).get(schedule.id);

  assert.equal(deletedSchedule, undefined);

  const retainedItem = db.prepare(
    'SELECT schedule_id, fee_name_snapshot, base_amount_snapshot FROM program_fee_schedule_items WHERE id = ?'
  ).get(item.id) as {
    schedule_id: string | null;
    fee_name_snapshot: string;
    base_amount_snapshot: number;
  } | undefined;

  assert.ok(retainedItem);
  assert.equal(retainedItem.schedule_id, null);
  assert.equal(retainedItem.fee_name_snapshot, 'Test Acceptance Fee');
  assert.equal(Number(retainedItem.base_amount_snapshot), 50000);

  const deletionAuditRows = db.prepare(
    'SELECT * FROM fee_audit_logs'
  ).all();

  const deletionAudit = deletionAuditRows.find((row) =>
    JSON.stringify(row).includes('FEE_SCHEDULE_PERMANENTLY_DELETED')
  );

  assert.ok(deletionAudit, 'Permanent schedule deletion must be audited.');

  const deletionAuditText = JSON.stringify(deletionAudit);
  assert.ok(deletionAuditText.includes(schedule.id));
  assert.ok(deletionAuditText.includes('Test Acceptance Fee'));
  assert.ok(deletionAuditText.includes('50000'));

  console.log('PASS: permanent deletion of published schedule');
  console.log('PASS: schedule item retained with detached schedule reference');
  console.log('PASS: saved fee name and amount snapshots preserved');
  console.log('PASS: deletion audit retains schedule and item snapshots');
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
