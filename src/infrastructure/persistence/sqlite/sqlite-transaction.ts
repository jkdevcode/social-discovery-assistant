import type Database from 'better-sqlite3';
import { PersistenceError } from '../../errors/persistence-error.js';

/**
 * Identifies repositories bound to one synchronous unit of work and prevents
 * an escaped repository from being used after that unit of work has ended.
 */
export class SqliteTransactionScope {
  private active = true;

  public assertActive(): void {
    if (!this.active) {
      throw new PersistenceError('The SQLite transaction scope is no longer active.');
    }
  }

  public close(): void {
    this.active = false;
  }
}

/**
 * Checks both the logical scope token and the SQLite connection state. This
 * also detects automatic SQLite rollbacks that invalidate an open scope.
 */
export function assertSqliteTransaction(
  database: Database.Database,
  scope: SqliteTransactionScope,
): void {
  scope.assertActive();

  if (!database.inTransaction) {
    throw new PersistenceError('The SQLite transaction is no longer active.');
  }
}

/**
 * Runs work under BEGIN IMMEDIATE and rejects promise-like results before the
 * transaction callback can commit. The scope is closed on both success and
 * failure, including when a caller accidentally returns an async result.
 */
export function runSqliteTransaction<T>(
  database: Database.Database,
  work: (scope: SqliteTransactionScope) => T,
): T {
  return database
    .transaction(() => {
      const scope = new SqliteTransactionScope();

      try {
        const result = work(scope);

        if (isThenable(result)) {
          throw new PersistenceError('SQLite unit-of-work callbacks must complete synchronously.');
        }

        return result;
      } finally {
        scope.close();
      }
    })
    .immediate();
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return false;
  }

  return typeof (value as { readonly then?: unknown }).then === 'function';
}
