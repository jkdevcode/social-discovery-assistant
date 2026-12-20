import { DomainError } from './domain-error.js';

export class InvalidReviewDecisionError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_REVIEW_DECISION');
  }
}
