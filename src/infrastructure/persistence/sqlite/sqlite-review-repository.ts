import type Database from 'better-sqlite3';
import { ApplicationError } from '../../../application/errors/application-error.js';
import type { ReviewRepository } from '../../../application/ports/review-repository.js';
import { ReviewDecision } from '../../../domain/entities/review-decision.js';
import { DomainError } from '../../../domain/errors/domain-error.js';
import type { ReviewDecisionProvenance } from '../../../domain/enums/review-decision-provenance.js';
import type { ReviewReasonCode } from '../../../domain/enums/review-reason-code.js';
import type { ReviewDecisionType } from '../../../domain/enums/review-status.js';
import { PersistenceError } from '../../errors/persistence-error.js';
import { assertSqliteTransaction, SqliteTransactionScope } from './sqlite-transaction.js';

interface ReviewDecisionRow {
  readonly decisionId: string;
  readonly profileId: string;
  readonly decision: string;
  readonly reasonCode: string;
  readonly note: string | null;
  readonly decidedBy: string;
  readonly decidedAt: string;
  readonly provenance: string;
  readonly decisionOrder: number;
}

interface ReviewHistoryStateRow {
  readonly reviewHistoryState: string;
}

interface DecisionOrderRow {
  readonly nextOrder: number;
}

export class SqliteReviewRepository implements ReviewRepository {
  public constructor(
    private readonly database: Database.Database,
    private readonly transactionScope: SqliteTransactionScope,
  ) {}

  public record(decision: ReviewDecision): 'inserted' | 'already-present' | 'conflict' {
    assertSqliteTransaction(this.database, this.transactionScope);

    try {
      return this.recordWithinTransaction(decision);
    } catch (error) {
      if (
        error instanceof PersistenceError ||
        error instanceof DomainError ||
        error instanceof ApplicationError
      ) {
        throw error;
      }

      throw new PersistenceError('Unable to persist the review decision.', { cause: error });
    }
  }

  private recordWithinTransaction(
    decision: ReviewDecision,
  ): 'inserted' | 'already-present' | 'conflict' {
    if (!(decision instanceof ReviewDecision)) {
      throw new PersistenceError('Review repository received an invalid ReviewDecision.');
    }

    const existing = this.database
      .prepare<[string], ReviewDecisionRow>(
        `SELECT
           decision_id AS decisionId,
           profile_id AS profileId,
           decision,
           reason_code AS reasonCode,
           note,
           decided_by AS decidedBy,
           decided_at AS decidedAt,
           provenance,
           decision_order AS decisionOrder
         FROM review_decisions
         WHERE decision_id = ?`,
      )
      .get(decision.id);

    if (existing !== undefined) {
      return this.restoreDecision(existing).equals(decision) ? 'already-present' : 'conflict';
    }

    const profile = this.database
      .prepare<[string], ReviewHistoryStateRow>(
        `SELECT review_history_state AS reviewHistoryState
         FROM profiles
         WHERE profile_id = ?`,
      )
      .get(decision.profileId);

    if (profile === undefined) {
      throw new PersistenceError('Review decision references a profile that does not exist.');
    }

    if (
      profile.reviewHistoryState !== 'complete' &&
      profile.reviewHistoryState !== 'incomplete' &&
      profile.reviewHistoryState !== 'projection-restored'
    ) {
      throw new PersistenceError('Profile review history marker is unsupported.');
    }

    const order = this.database
      .prepare<[string], DecisionOrderRow>(
        `SELECT COALESCE(MAX(decision_order), 0) + 1 AS nextOrder
         FROM review_decisions
         WHERE profile_id = ?`,
      )
      .get(decision.profileId);

    if (order === undefined || !Number.isSafeInteger(order.nextOrder) || order.nextOrder < 1) {
      throw new PersistenceError('Unable to determine the next review history position.');
    }

    this.database
      .prepare(
        `INSERT INTO review_decisions
           (
             decision_id,
             profile_id,
             decision,
             reason_code,
             note,
             decided_by,
             decided_at,
             provenance,
             decision_order
           )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        decision.id,
        decision.profileId,
        decision.decision,
        decision.reasonCode,
        decision.note ?? null,
        decision.decidedBy,
        decision.decidedAt,
        decision.provenance,
        order.nextOrder,
      );

    // ProfileRepository.update owns the projection CAS and changes a
    // projection-restored marker to incomplete in the same profile update.
    return 'inserted';
  }

  private restoreDecision(row: ReviewDecisionRow): ReviewDecision {
    try {
      return ReviewDecision.create({
        id: row.decisionId,
        profileId: row.profileId,
        decision: row.decision as ReviewDecisionType,
        reasonCode: row.reasonCode as ReviewReasonCode,
        ...(row.note === null ? {} : { note: row.note }),
        decidedBy: row.decidedBy,
        decidedAt: row.decidedAt,
        provenance: row.provenance as ReviewDecisionProvenance,
      });
    } catch (error) {
      throw new PersistenceError('Persisted review decision cannot be restored.', { cause: error });
    }
  }
}
