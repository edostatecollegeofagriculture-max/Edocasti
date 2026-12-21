import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initializeSqliteFeeSchema } from '../server/services/sqliteFeeSchema';
import { createSqliteFeeCatalogItem, designateSqliteFeeCatalogItem } from '../server/services/sqliteFeeRepository';

const d = new DatabaseSync(':memory:');
try {
  initializeSqliteFeeSchema(d);
  initializeSqliteFeeSchema(d);
  const actorUserId='test-super-admin';
  const base={actorUserId,name:'Test document',amount:100,feeType:'ONE_TIME',category:'OPTIONAL'};
  const now=new Date().toISOString();
  d.prepare("INSERT INTO system_fee_designations VALUES (?,?, 'DOCUMENT',0,1,?,?)").run('TEST_DOCUMENT_FEE','Test document',now,now);
  const item=createSqliteFeeCatalogItem(d,{...base,feeCode:'TEST_DOCUMENT_FEE'});
  assert.equal(item.feeCode,'TEST_DOCUMENT_FEE');
  assert.throws(()=>createSqliteFeeCatalogItem(d,{...base,feeCode:'UNKNOWN_FEE'}));
  d.prepare('UPDATE system_fee_designations SET is_active=0 WHERE code=?').run('TEST_DOCUMENT_FEE');
  assert.throws(()=>createSqliteFeeCatalogItem(d,{...base,feeCode:'TEST_DOCUMENT_FEE'}));
  const plain=createSqliteFeeCatalogItem(d,base);
  assert.throws(()=>designateSqliteFeeCatalogItem(d,actorUserId,plain.id,'UNKNOWN_FEE'));
  const designated=designateSqliteFeeCatalogItem(d,actorUserId,plain.id,'TRANSCRIPT_PROCESSING_FEE');
  assert.equal(designated.feeCode,'TRANSCRIPT_PROCESSING_FEE');
  assert.throws(()=>designateSqliteFeeCatalogItem(d,actorUserId,plain.id,'ACCEPTANCE_FEE'));
  assert.equal(d.prepare("SELECT scope FROM system_fee_designations WHERE code='ACCEPTANCE_FEE'").get()?.scope,'ADMISSIONS');
  assert.ok(Number(d.prepare('SELECT COUNT(*) AS n FROM fee_audit_logs').get()?.n)>=3);
  console.log('System designation SQLite integration smoke test passed.');
} finally { d.close(); }
