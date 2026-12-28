import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initializeSqliteFeeSchema } from '../server/services/sqliteFeeSchema';
import * as fee from '../server/services/sqliteFeeRepository';

const db = new DatabaseSync(':memory:');
const actor = 'workflow-key-options-test-admin';

try {
  initializeSqliteFeeSchema(db);

  const created = fee.createSqliteFeeWorkflowKeyOption(db, {
    workflowKey: 'TEST_APPLICATION',
    contextKey: 'TEST_BASIC',
    actorUserId: actor,
  });

  assert.ok(created);
  assert.equal(created.workflowKey, 'TEST_APPLICATION');
  assert.equal(created.contextKey, 'TEST_BASIC');
  assert.equal(created.isActive, true);
  console.log('PASS: creates a managed Workflow Key / Context Key option');

  assert.throws(
    () => fee.createSqliteFeeWorkflowKeyOption(db, {
      workflowKey: 'TEST_APPLICATION',
      contextKey: 'TEST_BASIC',
      actorUserId: actor,
    }),
    /already exists/
  );
  console.log('PASS: prevents duplicate key combinations');

  const inactive = fee.updateSqliteFeeWorkflowKeyOption(db, created.id, {
    workflowKey: 'TEST_APPLICATION',
    contextKey: 'TEST_BASIC',
    isActive: false,
    actorUserId: actor,
  });

  assert.equal(inactive?.isActive, false);
  assert.equal(
    fee.listSqliteFeeWorkflowKeyOptions(db, false)
      .some((option) => option.id === created.id),
    false
  );
  console.log('PASS: inactive options are excluded from active selections');

  const reactivated = fee.updateSqliteFeeWorkflowKeyOption(db, created.id, {
    workflowKey: 'TEST_APPLICATION',
    contextKey: 'TEST_BASIC',
    isActive: true,
    actorUserId: actor,
  });

  assert.equal(reactivated?.isActive, true);
  console.log('PASS: managed options can be reactivated');

  const item = fee.createSqliteFeeCatalogItem(db, {
    name: 'Workflow Key Option Test Fee',
    amount: 5000,
    feeType: 'ONE_TIME',
    category: 'COMPULSORY',
    description: 'Temporary test item',
    actorUserId: actor,
  });

  fee.saveSqliteFeeWorkflowAssignment(db, {
    workflowKey: 'TEST_APPLICATION',
    contextKey: 'TEST_BASIC',
    feeCatalogItemId: item.id,
    actorUserId: actor,
  });

  assert.throws(
    () => fee.deleteSqliteFeeWorkflowKeyOption(db, created.id, actor),
    /assignment/i
  );
  console.log('PASS: prevents deleting an option referenced by an assignment');

  const assignment = db.prepare(`
    SELECT id
    FROM fee_workflow_assignments
    WHERE workflow_key = ? AND context_key = ?
  `).get('TEST_APPLICATION', 'TEST_BASIC') as { id: string };

  fee.deleteSqliteFeeWorkflowAssignment(db, assignment.id, actor);

  fee.deleteSqliteFeeWorkflowKeyOption(db, created.id, actor);

  assert.equal(
    fee.listSqliteFeeWorkflowKeyOptions(db)
      .some((option) => option.id === created.id),
    false
  );
  console.log('PASS: allows deletion after the assignment is removed');

  const systemOption = fee.createSqliteFeeWorkflowKeyOption(db, {
    workflowKey: 'APPLICATION',
    contextKey: 'BASIC',
    actorUserId: actor,
  });

  db.prepare(`
    UPDATE fee_workflow_key_options
    SET system_code = ?
    WHERE id = ?
  `).run('APPLICATION_BASIC', systemOption.id);

  fee.saveSqliteFeeWorkflowAssignment(db, {
    workflowKey: 'APPLICATION',
    contextKey: 'BASIC',
    feeCatalogItemId: item.id,
    actorUserId: actor,
  });

  assert.equal(
    fee.resolveSqliteSystemWorkflowFeeAmount(db, 'APPLICATION_BASIC'),
    5000
  );

  fee.updateSqliteFeeWorkflowKeyOption(db, systemOption.id, {
    workflowKey: 'ADMISSIONS',
    contextKey: 'FOUNDATION',
    isActive: true,
    actorUserId: actor,
  });

  assert.equal(
    fee.resolveSqliteSystemWorkflowFeeAmount(db, 'APPLICATION_BASIC'),
    5000
  );
  assert.equal(
    fee.resolveSqliteWorkflowFeeAmount(db, 'ADMISSIONS', 'FOUNDATION'),
    5000
  );

  console.log('PASS: system fee resolution survives visible key renaming');

  assert.throws(
    () => fee.deleteSqliteFeeWorkflowKeyOption(db, systemOption.id, actor),
    /reserved for a system process/i
  );

  console.log('PASS: system-managed workflow options cannot be deleted');
  console.log('SQLITE WORKFLOW KEY OPTION TESTS PASSED');
} finally {
  db.close();
}
