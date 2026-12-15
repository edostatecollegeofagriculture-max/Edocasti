import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createPool } from 'mysql2/promise';
import { MysqlStateStore } from '../server/persistence/mysqlStateStore';
import { SqliteStateStore } from '../server/persistence/sqliteStateStore';

const databaseUrl = process.env.MYSQL_TEST_URL || '';
const expectedDatabase = process.env.MYSQL_TEST_DATABASE || 'edocasti_test';
if (!databaseUrl) {
  throw new Error('MYSQL_TEST_URL is required for the isolated MySQL state-store test.');
}

const adminPool = createPool(databaseUrl);
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edocasti-mysql-import-'));
let restarted: MysqlStateStore | undefined;
let db: typeof import('../server/db').db | undefined;

try {
  const [identityRows] = await adminPool.query('SELECT DATABASE() AS database_name');
  assert.equal((identityRows as any[])[0]?.database_name, expectedDatabase);

  await adminPool.query(`
    CREATE TABLE IF NOT EXISTS ecasti_application_state (
      singleton_id TINYINT UNSIGNED NOT NULL,
      state LONGTEXT NOT NULL,
      revision BIGINT UNSIGNED NOT NULL,
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
        ON UPDATE CURRENT_TIMESTAMP(3),
      PRIMARY KEY (singleton_id),
      CONSTRAINT chk_test_singleton CHECK (singleton_id = 1),
      CONSTRAINT chk_test_revision CHECK (revision >= 1),
      CONSTRAINT chk_test_json CHECK (JSON_VALID(state))
    ) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `);
  await adminPool.query('DELETE FROM ecasti_application_state');

  assert.throws(
    () => new MysqlStateStore(databaseUrl, 'deliberately_wrong_database', new URL(databaseUrl).hostname, false),
    /does not identify the explicitly approved database/
  );
  assert.throws(
    () => new MysqlStateStore(databaseUrl, expectedDatabase, 'deliberately_wrong_host', false),
    /does not identify the explicitly approved database host/
  );

  process.env.NODE_ENV = 'test';
  process.env.EDOCASTI_DATABASE_ADAPTER = 'mysql';
  process.env.DATABASE_URL = databaseUrl;
  process.env.EDOCASTI_EXPECTED_DATABASE_NAME = expectedDatabase;
  process.env.EDOCASTI_EXPECTED_DATABASE_HOST = new URL(databaseUrl).hostname;
  process.env.MYSQL_SSL = 'false';
  const databaseModule = await import('../server/db');
  db = databaseModule.db;

  const syntheticState = db.generateSeedData();
  // Normalize only synthetic CI data. Production startup itself never performs
  // reconciliation or imports generated seed data.
  const normalizeSyntheticState = (db as any).reconcileLoadedState.bind(db);
  let normalized = false;
  for (let pass = 0; pass < 10; pass += 1) {
    if (!normalizeSyntheticState(syntheticState)) {
      normalized = true;
      break;
    }
  }
  assert.equal(normalized, true, 'Synthetic state must be stable before export.');
  syntheticState.integrationMarker = 'mysql-ci-synthetic-state';

  const sqlitePath = path.join(tempDir, 'source.sqlite');
  const exportPath = path.join(tempDir, 'approved-state-export.json');
  const sourceStore = new SqliteStateStore(sqlitePath);
  sourceStore.initialize(syntheticState);
  sourceStore.close();

  const exportResult = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/export-sqlite-state.ts'],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        EDOCASTI_ALLOW_STATE_EXPORT: 'true',
        EDOCASTI_SOURCE_SQLITE_FILE: sqlitePath,
        EDOCASTI_STATE_EXPORT_FILE: exportPath,
      },
    }
  );
  assert.equal(exportResult.status, 0, exportResult.stderr + exportResult.stdout);
  const hashMatch = /Export SHA-256: ([a-f0-9]{64})/.exec(exportResult.stdout);
  assert.ok(hashMatch, 'Export tool must print a SHA-256 checksum.');

  const importEnv = {
    ...process.env,
    EDOCASTI_ALLOW_INITIAL_STATE_IMPORT: 'true',
    EDOCASTI_MYSQL_BACKUP_VERIFIED: 'true',
    EDOCASTI_STATE_IMPORT_FILE: exportPath,
    EDOCASTI_STATE_IMPORT_SHA256: hashMatch[1],
    DATABASE_URL: databaseUrl,
    EDOCASTI_EXPECTED_DATABASE_NAME: expectedDatabase,
    EDOCASTI_EXPECTED_DATABASE_HOST: new URL(databaseUrl).hostname,
    MYSQL_SSL: 'false',
  };
  const importResult = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/import-mysql-state.ts'],
    { cwd: process.cwd(), encoding: 'utf8', env: importEnv }
  );
  assert.equal(importResult.status, 0, importResult.stderr + importResult.stdout);
  assert.match(importResult.stdout, /read-back verified/);

  const duplicateImport = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/import-mysql-state.ts'],
    { cwd: process.cwd(), encoding: 'utf8', env: importEnv }
  );
  assert.notEqual(duplicateImport.status, 0, 'A second import must never overwrite the existing state row.');
  assert.match(duplicateImport.stderr + duplicateImport.stdout, /already exists/);

  await db.initializePersistentStore();
  assert.equal(db.getDatabaseAdapter(), 'mysql');
  assert.equal(db.getState().integrationMarker, 'mysql-ci-synthetic-state');
  db.getState().integrationMarker = 'mysql-database-engine-write-confirmed';
  db.saveState();
  await db.flushPendingWrites();
  await db.closePersistentStore();
  db = undefined;

  restarted = new MysqlStateStore(databaseUrl, expectedDatabase, new URL(databaseUrl).hostname, false);
  const recovered = await restarted.read();
  assert.equal(recovered.revision, 2);
  assert.equal(recovered.state.integrationMarker, 'mysql-database-engine-write-confirmed');
  assert.equal(await restarted.testConnection(), true);
  await assert.rejects(
    () => restarted!.save({ marker: 'stale-write' }, 1),
    /revision conflict/
  );
} finally {
  await db?.closePersistentStore();
  await restarted?.close();
  await adminPool.query('DROP TABLE IF EXISTS ecasti_application_state');
  await adminPool.end();
  fs.rmSync(tempDir, { recursive: true, force: true });
}

process.stdout.write('SQLite export, checksum-guarded MySQL import, database-engine persistence and restart tests passed.\n');
