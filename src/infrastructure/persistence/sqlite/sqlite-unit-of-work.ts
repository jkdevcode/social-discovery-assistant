import type Database from 'better-sqlite3';
import { ApplicationError } from '../../../application/errors/application-error.js';
import type {
  ApplicationTransaction,
  ApplicationUnitOfWork,
} from '../../../application/ports/application-unit-of-work.js';
import { DomainError } from '../../../domain/errors/domain-error.js';
import { SqliteContactInteractionRepository } from './sqlite-contact-interaction-repository.js';
import { SqliteProfileEventStore } from './sqlite-profile-event-store.js';
import { SqliteProfileRepository } from './sqlite-profile-repository.js';
import { SqliteReviewRepository } from './sqlite-review-repository.js';
import { PersistenceError } from '../../errors/persistence-error.js';
import { runSqliteTransaction } from './sqlite-transaction.js';

type NonPromise<T> = T extends PromiseLike<unknown> ? never : T;

export class SqliteUnitOfWork implements ApplicationUnitOfWork {
  public constructor(private readonly database: Database.Database) {}

  public execute<T>(work: (transaction: ApplicationTransaction) => T & NonPromise<T>): T {
    if (this.database.inTransaction) {
      throw new PersistenceError('SQLite unit-of-work execution cannot be nested.');
    }

    let callbackFailed = false;
    let callbackError: unknown;

    try {
      return runSqliteTransaction(this.database, (scope) => {
        const transaction: ApplicationTransaction = Object.freeze({
          profiles: new SqliteProfileRepository(this.database, scope),
          reviewDecisions: new SqliteReviewRepository(this.database, scope),
          contactInteractions: new SqliteContactInteractionRepository(this.database, scope),
          profileEvents: new SqliteProfileEventStore(this.database, scope),
        });

        try {
          return work(transaction);
        } catch (error) {
          callbackFailed = true;
          callbackError = error;
          throw error;
        }
      });
    } catch (error) {
      if (callbackFailed && error === callbackError) {
        throw error;
      }

      if (
        error instanceof PersistenceError ||
        error instanceof DomainError ||
        error instanceof ApplicationError
      ) {
        throw error;
      }

      throw new PersistenceError('Unable to execute the SQLite unit of work.', { cause: error });
    }
  }
}
