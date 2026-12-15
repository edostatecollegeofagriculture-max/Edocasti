import assert from 'node:assert/strict';
import { createPool } from 'mysql2/promise';
import { MysqlStateStore } from '../server/persistence/mysqlStateStore';

const databaseUrl = process.env.MYSQL_TEST_URL || '';
const expectedDatabase = process.env.MYSQL_TEST_DATABASE || 'edocasti_test';
if (!databaseUrl) {
  throw new Error('MYSQL_TEST_URL is required for the isolated MySQL state-store test.');
}

const adminPool = createPool(databaseUrl);
let store: MysqlStateStore | undefined;
let restarted: MysqlStateStore | undefined;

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
  await adminPool.query(
    'INSERT INTO ecasti_application_state (singleton_id, state, revision) VALUES (1, ?, 1)',
    [JSON.stringify({ marker: 'mysql-ci-synthetic-state', users: [{ id: 'test-user' }] })]
  );

  assert.throws(
    () => new MysqlStateStore(databaseUrl, 'deliberately_wrong_database', false),
    /does not identify the explicitly approved database/
  );

  store = new MysqlStateStore(databaseUrl, expectedDatabase, false);
  const loaded = await store.initialize();
  assert.equal(loaded.revision, 1);
  assert.equal(loaded.state.marker, 'mysql-ci-synthetic-state');

  const revision = await store.save(
    { ...loaded.state, marker: 'mysql-durable-write-confirmed' },
    loaded.revision
  );
  assert.equal(revision, 2);

  await assert.rejects(
    () => store!.save({ marker: 'stale-write' }, 1),
    /revision conflict/
  );
  await store.close();
  store = undefined;

  restarted = new MysqlStateStore(databaseUrl, expectedDatabase, false);
  const recovered = await restarted.read();
  assert.equal(recovered.revision, 2);
  assert.equal(recovered.state.marker, 'mysql-durable-write-confirmed');
  assert.equal(await restarted.testConnection(), true);
} finally {
  await store?.close();
  await restarted?.close();
  await adminPool.query('DROP TABLE IF EXISTS ecasti_application_state');
  await adminPool.end();
}

process.stdout.write('MySQL state-store identity, durable write, revision conflict and restart tests passed.\n');
