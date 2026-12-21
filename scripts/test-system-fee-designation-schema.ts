import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initializeSqliteSystemFeeDesignationSchema } from '../server/services/systemFeeDesignationSchema';

const db = new DatabaseSync(':memory:');
try {
  initializeSqliteSystemFeeDesignationSchema(db);
  initializeSqliteSystemFeeDesignationSchema(db);
  const rows = db.prepare('SELECT code,scope,is_protected,is_active FROM system_fee_designations ORDER BY code').all();
  assert.equal(rows.length, 3);
  assert.ok(rows.every(r => r.is_protected === 1 && r.is_active === 1));
  assert.equal(rows.find(r => r.code === 'ACCEPTANCE_FEE')?.scope, 'ADMISSIONS');
  assert.throws(() => db.prepare("INSERT INTO system_fee_designations VALUES ('ACCEPTANCE_FEE','Duplicate','DOCUMENT',0,1,'now','now')").run());
  assert.throws(() => db.prepare("INSERT INTO system_fee_designations VALUES ('bad code','Invalid','DOCUMENT',0,1,'now','now')").run());
  console.log('System fee designation schema smoke test passed.');
} finally {
  db.close();
}
