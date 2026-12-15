import assert from 'node:assert/strict';
import { createPool } from 'mysql2/promise';
import { MysqlStateStore } from '../server/persistence/mysqlStateStore';

const databaseUrl = process.env.MYSQL_TEST_URL || '';
const expectedDatabase = process.env.MYSQL_TEST_DATABASE || 'edocasti_test';
if (!databaseUrl) {
  throw new Error('MYSQL_TEST_URL is required for the isolated MySQL state-store test.');
}

const adminPool = createPool(databaseUrl);
let importer: MysqlStateStore | undefined;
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
  process.env.NODE_ENV = 'test';
  process.env.EDOCASTI_DATABASE_ADAPTER = 'mysql';
  process.env.DATABASE_URL = databaseUrl;
  process.env.EDOCASTI_EXPECTED_DATABASE_NAME = expectedDatabase;
  process.env.MYSQL_SSL = 'false';
  const databaseModule = await import('../server/db');
  db = databaseModule.db;

  const syntheticState = db.generateSeedData();
  // Production startup must refuse to reconcile durable records. Normalize only
  // this synthetic CI fixture before inserting it into the disposable database.
  const normalizeSyntheticState = (db as any).reconcileLoadedState.bind(db);
  let normalized = false;
  for (let pass = 0; pass < 10; pass += 1) {
    if (!normalizeSyntheticState(syntheticState)) {
      normalized = true;
      break;
    }
  }
  assert.equal(normalized, true, 'Synthetic MySQL fixture must be stable before startup.');
  syntheticState.integrationMarker = 'mysql-ci-synthetic-state';

  importer = new MysqlStateStore(databaseUrl, expectedDatabase, false);
  await importer.importInitialState(syntheticState);
  await assert.rejects(
    () => importer!.importInitialState(syntheticState),
    /already exists/
  );
  await importer.close();
  importer = undefined;

  assert.throws(
    () => new MysqlStateStore(databaseUrl, 'deliberately_wrong_database', false),
    /does not identify the explicitly approved database/
  );

  await db.initializePersistentStore();
  assert.equal(db.getDatabaseAdapter(), 'mysql');
  assert.equal(db.getState().integrationMarker, 'mysql-ci-synthetic-state');
  db.getState().integrationMarker = 'mysql-database-engine-write-confirmed';
  db.saveState();
  await db.flushPendingWrites();
  await db.closePersistentStore();
  db = undefined;

  restarted = new MysqlStateStore(databaseUrl, expectedDatabase, false);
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
  await importer?.close();
  await restarted?.close();
  await adminPool.query('DROP TABLE IF EXISTS ecasti_application_state');
  await adminPool.end();
}

process.stdout.write('MySQL state-store identity, durable write, revision conflict and restart tests passed.\n');
