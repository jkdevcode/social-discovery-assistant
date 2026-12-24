import type { ContactInteractionRepository } from './contact-interaction-repository.js';
import type { ProfileEventStore } from './profile-event-store.js';
import type { ProfileRepository } from './profile-repository.js';
import type { ReviewRepository } from './review-repository.js';

export interface ApplicationTransaction {
  /** Every port below is bound to this transaction; none owns a transaction. */
  readonly profiles: ProfileRepository;
  readonly reviewDecisions: ReviewRepository;
  readonly contactInteractions: ContactInteractionRepository;
  readonly profileEvents: ProfileEventStore;
}

type NonPromise<T> = T extends PromiseLike<unknown> ? never : T;

export interface ApplicationUnitOfWork {
  /**
   * Runs synchronous work in one transaction. Adapters must reject a
   * thenable at runtime before committing, since TypeScript cannot prevent
   * every promise-producing callback (for example, callbacks using `any`).
   *
   * Every port exposed to the callback participates in the outer commit or
   * rollback and must not independently begin or commit a transaction.
   * The transaction begins before the callback's first read. Reads and writes
   * must observe a coherent state, and a concurrent change that invalidates a
   * state used for authorization must cause conflict/rollback rather than
   * allowing a stale authorization to commit.
   *
   * Review decision history, its corresponding Profile projection update, and
   * the matching event append (when applicable) are one atomic unit. A caller
   * must not supply an external Profile as authorization for an outbound
   * contact operation.
   */
  execute<T>(work: (transaction: ApplicationTransaction) => T & NonPromise<T>): T;
}
