/**
 * Shared contracts for domain repositories.
 *
 * Repository methods describe domain operations; transaction-aware writes
 * receive their transaction explicitly so callers cannot accidentally split
 * a multi-record operation across independent database connections.
 */
export type PersistenceAdapter = 'postgres' | 'mysql' | 'sqlite' | 'json';

export interface RepositoryTransaction {
  readonly adapter: PersistenceAdapter;
}

/** A read capability. Repositories need not expose generic CRUD operations. */
export interface RepositoryReader<TEntity, TId> {
  findById(id: TId): Promise<TEntity | null>;
}

/** A create capability that must participate in the supplied transaction. */
export interface TransactionalRepositoryCreator<
  TEntity,
  TInput,
  TTransaction extends RepositoryTransaction,
> {
  create(input: TInput, transaction: TTransaction): Promise<TEntity>;
}

/** An update capability that must participate in the supplied transaction. */
export interface TransactionalRepositoryUpdater<
  TEntity,
  TId,
  TInput,
  TTransaction extends RepositoryTransaction,
> {
  update(id: TId, input: TInput, transaction: TTransaction): Promise<TEntity | null>;
}

/** Executes a unit of work with one transaction-scoped context. */
export interface TransactionRunner<TTransaction extends RepositoryTransaction> {
  run<T>(operation: (transaction: TTransaction) => Promise<T>): Promise<T>;
}
