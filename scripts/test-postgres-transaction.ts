import assert from 'node:assert/strict';
import {
  setPgPoolOverrideForTesting,
  type PgClientLike,
  type PgPoolLike,
} from '../server/neon';
import {
  postgresTransactionRunner,
  withPostgresTransaction,
} from '../server/persistence/postgresTransaction';

const expectedDatabase = 'edocasti_repository_contract_test';
const originalExpectedDatabase = process.env.EDOCASTI_EXPECTED_DATABASE_NAME;
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = expectedDatabase;

function createPool(options: { failRollback?: boolean; failRelease?: boolean } = {}) {
  const calls: string[] = [];
  let released = false;

  const client: PgClientLike = {
    async query(sql: string) {
      const normalized = sql.trim().toUpperCase();
      calls.push(normalized);
      if (normalized.startsWith('SELECT CURRENT_DATABASE()')) {
        return { rows: [{ database_name: expectedDatabase }], rowCount: 1 };
      }
      if (normalized === 'ROLLBACK' && options.failRollback) {
        throw new Error('simulated rollback failure');
      }
      return { rows: [], rowCount: 1 };
    },
    release() {
      released = true;
      if (options.failRelease) throw new Error('simulated release failure');
    },
  };

  const pool: PgPoolLike = {
    async query() {
      return { rows: [], rowCount: 0 };
    },
    async connect() {
      return client;
    },
  };

  return {
    pool,
    calls,
    wasReleased: () => released,
  };
}

async function main() {
  try {
    const success = createPool();
    setPgPoolOverrideForTesting(success.pool);

    let escapedTransaction: import('../server/persistence/postgresTransaction').PostgresRepositoryTransaction | null = null;
    const value = await withPostgresTransaction(async (transaction) => {
      escapedTransaction = transaction;
      assert.equal(transaction.adapter, 'postgres');
      const result = await transaction.query('SELECT 42 AS answer');
      assert.deepEqual(result.rows, []);
      return 'committed-result';
    });

    assert.equal(value, 'committed-result');
    assert.deepEqual(success.calls, [
      'SELECT CURRENT_DATABASE() AS DATABASE_NAME',
      'BEGIN',
      'SELECT 42 AS ANSWER',
      'COMMIT',
    ]);
    assert.equal(success.wasReleased(), true);
    assert.ok(escapedTransaction);
    assert.throws(
      () => escapedTransaction!.query('SELECT 1'),
      /transaction context is no longer active/,
    );
    console.log('[PASS] PostgreSQL transaction commits, releases its connection and invalidates escaped transaction contexts.');

    const failed = createPool();
    setPgPoolOverrideForTesting(failed.pool);
    const operationError = new Error('intentional operation failure');

    await assert.rejects(
      () => postgresTransactionRunner.run(async () => {
        throw operationError;
      }),
      (error) => error === operationError,
    );
    assert.deepEqual(failed.calls, [
      'SELECT CURRENT_DATABASE() AS DATABASE_NAME',
      'BEGIN',
      'ROLLBACK',
    ]);
    assert.equal(failed.wasReleased(), true);
    console.log('[PASS] Failed work rolls back and releases its connection.');

    const rollbackFailure = createPool({ failRollback: true });
    setPgPoolOverrideForTesting(rollbackFailure.pool);
    await assert.rejects(
      () => withPostgresTransaction(async () => {
        throw operationError;
      }),
      (error) => error === operationError,
    );
    assert.equal(rollbackFailure.wasReleased(), true);
    console.log('[PASS] Rollback failure does not mask the original operation error.');

    const commitFailure = createPool();
    const commitClient = await commitFailure.pool.connect();
    const originalQuery = commitClient.query.bind(commitClient);
    commitClient.query = async (sql, params) => {
      if (sql.trim().toUpperCase() === 'COMMIT') {
        commitFailure.calls.push('COMMIT');
        throw new Error('simulated commit failure');
      }
      return originalQuery(sql, params);
    };
    setPgPoolOverrideForTesting(commitFailure.pool);
    await assert.rejects(
      () => withPostgresTransaction(async () => 'not-committed'),
      /simulated commit failure/,
    );
    assert.ok(commitFailure.calls.includes('ROLLBACK'));
    console.log('[PASS] Commit failure attempts rollback and does not report success.');

    const releaseFailure = createPool({ failRelease: true });
    setPgPoolOverrideForTesting(releaseFailure.pool);
    const committedDespiteReleaseError = await withPostgresTransaction(async () => 'committed');
    assert.equal(committedDespiteReleaseError, 'committed');
    assert.equal(releaseFailure.wasReleased(), true);
    console.log('[PASS] Connection-release errors do not turn a committed operation into an apparent failure.');

    console.log('RESULT: PostgreSQL transaction-boundary tests passed (mocked connection; no database connection or SQL execution).');
  } finally {
    setPgPoolOverrideForTesting(null);
    if (originalExpectedDatabase === undefined) {
      delete process.env.EDOCASTI_EXPECTED_DATABASE_NAME;
    } else {
      process.env.EDOCASTI_EXPECTED_DATABASE_NAME = originalExpectedDatabase;
    }
  }
}

main().catch((error) => {
  console.error('RESULT: PostgreSQL transaction-boundary tests failed.');
  console.error(error);
  process.exitCode = 1;
});
