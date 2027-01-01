import { getPgClient, type PgClientLike } from '../neon';
import type {
  RepositoryTransaction,
  TransactionRunner,
} from './repositoryContracts';

export interface PostgresRepositoryTransaction extends RepositoryTransaction {
  readonly adapter: 'postgres';
  readonly query: PgClientLike['query'];
}

/**
 * Runs one unit of work on a single identity-verified PostgreSQL connection.
 *
 * The callback receives query access only; connection ownership, transaction
 * completion and release remain with this helper. It deliberately performs
 * no schema migration, retry, state-snapshot refresh or automatic conflict
 * recovery.
 */
export async function withPostgresTransaction<T>(
  operation: (transaction: PostgresRepositoryTransaction) => Promise<T>,
): Promise<T> {
  if (typeof operation !== 'function') {
    throw new Error('[EDOCASTI] PostgreSQL transaction requires an operation callback.');
  }

  const client = await getPgClient();
  if (!client) {
    throw new Error('[EDOCASTI] PostgreSQL is not configured or unavailable.');
  }

  let transactionStarted = false;
  let transactionActive = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    transactionActive = true;

    const transaction: PostgresRepositoryTransaction = {
      adapter: 'postgres',
      query: (sql, params) => {
        if (!transactionActive) {
          throw new Error('[EDOCASTI] PostgreSQL transaction context is no longer active.');
        }
        return client.query(sql, params);
      },
    };

    const result = await operation(transaction);
    await client.query('COMMIT');
    transactionStarted = false;
    return result;
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Preserve the operation/commit error; rollback failure must not mask it.
      }
    }
    throw error;
  } finally {
    transactionActive = false;
    try {
      client.release();
    } catch {
      // A release error must not turn a committed operation into an apparent
      // failure, which could cause callers to retry an already-committed write.
    }
  }
}

export const postgresTransactionRunner: TransactionRunner<PostgresRepositoryTransaction> = {
  run: withPostgresTransaction,
};
