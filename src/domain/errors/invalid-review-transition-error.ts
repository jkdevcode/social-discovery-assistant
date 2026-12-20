import { DomainError } from './domain-error.js';

export class InvalidReviewTransitionError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_REVIEW_TRANSITION');
  }
}
