import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';

assert.equal(process.env.NODE_ENV, 'test');
const raw = process.env.MYSQL_TEST_URL || '';
assert.ok(raw, 'MYSQL_TEST_URL is required');
const url = new URL(raw);
assert.ok(['127.0.0.1', 'localhost', '::1'].includes(url.hostname), 'Local CI MySQL only');
assert.equal(url.pathname, '/edocasti_test', 'Unexpected test database');
assert.equal(url.username, 'root', 'CI root test account required');
const connectionOptions = { host: url.hostname, port: url.port ? Number(url.port) : 3306, user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), multipleStatements: true };
const admin = await mysql.createConnection({ ...connectionOptions, database: 'edocasti_test' });
let created = false;
try {
  const [rows] = await admin.execute("SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = 'edocasti_fee_schema_test'");
  assert.equal((rows as any[]).length, 0, 'Refusing to reuse an existing schema');
  await admin.query('CREATE DATABASE edocasti_fee_schema_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
  created = true;
  url.pathname = '/edocasti_fee_schema_test';
  const db = await mysql.createConnection({ ...connectionOptions, database: 'edocasti_fee_schema_test' });
  try {
    const ddl = fs.readFileSync(path.resolve('database/mysql/002_fee_management_schema.sql'), 'utf8');
    await db.query(ddl);
    await db.query(fs.readFileSync(path.resolve('database/mysql/003_paystack_provider_attempts.sql'), 'utf8'));
    const [tables] = await db.query("SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'");
    assert.equal((tables as any[]).length, 9, 'All nine fee and provider-ledger tables must be created');
    const [triggers] = await db.query("SELECT TRIGGER_NAME FROM INFORMATION_SCHEMA.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()");
    assert.equal((triggers as any[]).length, 2, 'Both immutable-audit triggers must be created');
    await db.execute("INSERT INTO fee_catalog (id,name,amount,fee_type,category,is_active,description,fee_code,created_at,updated_at) VALUES ('f1','Transcript',100,'ONE_TIME','COMPULSORY',TRUE,'','TRANSCRIPT_PROCESSING_FEE',NOW(3),NOW(3))");
    let duplicateRejected = false;
    try { await db.execute("INSERT INTO fee_catalog (id,name,amount,fee_type,category,is_active,description,fee_code,created_at,updated_at) VALUES ('f2','Duplicate',100,'ONE_TIME','COMPULSORY',TRUE,'','TRANSCRIPT_PROCESSING_FEE',NOW(3),NOW(3))"); } catch { duplicateRejected = true; }
    assert.equal(duplicateRejected, true, 'Duplicate designated fee codes must be rejected');
    await db.execute("INSERT INTO fee_audit_logs (id,actor_user_id,action,resource_type,details) VALUES ('a1','u1','CREATED','FEE',JSON_OBJECT('ok',TRUE))");
    let immutable = false;
    try { await db.execute("UPDATE fee_audit_logs SET action='ALTERED' WHERE id='a1'"); } catch { immutable = true; }
    assert.equal(immutable, true, 'Audit UPDATE must be rejected');
  } finally { await db.end(); }
} finally {
  if (created) await admin.query('DROP DATABASE edocasti_fee_schema_test');
  await admin.end();
}
process.stdout.write('Disposable MySQL fee schema DDL and core constraints passed.\\n');