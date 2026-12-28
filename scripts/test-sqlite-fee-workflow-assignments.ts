import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initializeSqliteFeeSchema } from '../server/services/sqliteFeeSchema';
import * as fee from '../server/services/sqliteFeeRepository';

const db = new DatabaseSync(':memory:');
const actor = 'workflow-assignment-test-admin';

try {
  initializeSqliteFeeSchema(db);

  const item = fee.createSqliteFeeCatalogItem(db, {
    name: 'Configurable Workflow Test Item',
    amount: 6500,
    feeType: 'ONE_TIME',
    category: 'COMPULSORY',
    description: 'Temporary workflow assignment test',
    actorUserId: actor,
  });

  fee.saveSqliteFeeWorkflowAssignment(db, {
    workflowKey: 'TEST_WORKFLOW',
    contextKey: 'TEST_CONTEXT',
    feeCatalogItemId: item.id,
    actorUserId: actor,
  });

  assert.equal(
    fee.resolveSqliteWorkflowFeeAmount(db, 'TEST_WORKFLOW', 'TEST_CONTEXT'),
    6500
  );
  console.log('PASS: workflow resolves its assigned Fee Item amount');

  fee.updateSqliteFeeCatalogItem(db, actor, item.id, { amount: 7250 });

  assert.equal(
    fee.resolveSqliteWorkflowFeeAmount(db, 'TEST_WORKFLOW', 'TEST_CONTEXT'),
    7250
  );
  console.log('PASS: workflow uses the updated catalogue amount');

  db.prepare(`
    UPDATE fee_workflow_assignments
    SET is_active = 0
    WHERE workflow_key = ? AND context_key = ?
  `).run('TEST_WORKFLOW', 'TEST_CONTEXT');

  assert.equal(
    fee.resolveSqliteWorkflowFeeAmount(db, 'TEST_WORKFLOW', 'TEST_CONTEXT'),
    null
  );
  console.log('PASS: inactive assignment does not resolve');

  db.prepare(`
    UPDATE fee_workflow_assignments
    SET is_active = 1
    WHERE workflow_key = ? AND context_key = ?
  `).run('TEST_WORKFLOW', 'TEST_CONTEXT');

  fee.deleteSqliteFeeCatalogItem(db, item.id, actor);

  assert.equal(
    fee.resolveSqliteWorkflowFeeAmount(db, 'TEST_WORKFLOW', 'TEST_CONTEXT'),
    null
  );

  const remaining = db.prepare(`
    SELECT fee_catalog_item_id
    FROM fee_workflow_assignments
    WHERE workflow_key = ? AND context_key = ?
  `).get('TEST_WORKFLOW', 'TEST_CONTEXT') as {
    fee_catalog_item_id: string | null;
  };

  assert.equal(remaining.fee_catalog_item_id, null);
  console.log('PASS: deleting a Fee Item safely detaches its assignment');

  console.log('SQLITE WORKFLOW ASSIGNMENT TESTS PASSED');
} finally {
  db.close();
}
