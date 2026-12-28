import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initializeSqliteFeeSchema } from '../server/services/sqliteFeeSchema';
import * as fee from '../server/services/sqliteFeeRepository';

const db = new DatabaseSync(':memory:');
const actor = 'system-code-migration-test';

try {
  initializeSqliteFeeSchema(db);

  const combinations = [
    ['APPLICATION', 'BASIC', 'APPLICATION_BASIC'],
    ['APPLICATION', 'ND', 'APPLICATION_ND'],
    ['APPLICATION', 'HND', 'APPLICATION_HND'],
    ['ACCEPTANCE', 'GENERAL', 'ACCEPTANCE_GENERAL'],
    ['CUSTOM_WORKFLOW', 'CUSTOM_CONTEXT', null],
  ] as const;

  for (const [workflowKey, contextKey] of combinations) {
    fee.createSqliteFeeWorkflowKeyOption(db, {
      workflowKey,
      contextKey,
      actorUserId: actor,
    });
  }

  db.exec(`
    DROP INDEX IF EXISTS uq_fee_workflow_key_options_system_code;
    ALTER TABLE fee_workflow_key_options DROP COLUMN system_code;
  `);

  const beforeColumns = db.prepare(
    'PRAGMA table_info(fee_workflow_key_options)'
  ).all() as Array<{ name: string }>;

  assert.equal(
    beforeColumns.some((column) => column.name === 'system_code'),
    false
  );

  initializeSqliteFeeSchema(db);

  const afterColumns = db.prepare(
    'PRAGMA table_info(fee_workflow_key_options)'
  ).all() as Array<{ name: string }>;

  assert.ok(afterColumns.some((column) => column.name === 'system_code'));
  console.log('PASS: migration adds the system_code column');

  const rows = db.prepare(`
    SELECT workflow_key, context_key, system_code
    FROM fee_workflow_key_options
  `).all() as Array<{
    workflow_key: string;
    context_key: string;
    system_code: string | null;
  }>;

  for (const [workflowKey, contextKey, expectedCode] of combinations) {
    const row = rows.find(
      (item) =>
        item.workflow_key === workflowKey &&
        item.context_key === contextKey
    );

    assert.ok(row, `Missing option ${workflowKey}/${contextKey}`);
    assert.equal(row.system_code, expectedCode);
  }

  console.log('PASS: all four system workflow codes are backfilled');
  console.log('PASS: custom workflow options remain without system codes');

  const uniqueIndex = db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'index'
      AND name = 'uq_fee_workflow_key_options_system_code'
  `).get();

  assert.ok(uniqueIndex);
  console.log('PASS: unique system-code index is recreated');

  console.log('SQLITE WORKFLOW SYSTEM-CODE MIGRATION TESTS PASSED');
} finally {
  db.close();
}
