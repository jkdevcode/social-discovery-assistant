import type { ReviewDecision } from '../../domain/entities/review-decision.js';

/**
 * Persists actual review decisions as history. It does not own a second
 * current-status projection; Profile remains the Domain state authority.
 * The persisted decision, corresponding profile projection update, and
 * profile event append must be coordinated in the same ApplicationUnitOfWork.
 * When `ProfileRepository.update` changes review state, the decision recorded
 * here must be the exact Domain decision represented by `next.review`.
 */
export interface ReviewRepository {
  /**
   * Records a decision append-only. An identical decision ID/content is an
   * idempotent no-op; reusing an ID with different content is a conflict.
   */
  record(decision: ReviewDecision): 'inserted' | 'already-present' | 'conflict';
}
