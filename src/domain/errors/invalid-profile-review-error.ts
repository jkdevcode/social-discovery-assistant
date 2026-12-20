import { DomainError } from './domain-error.js';

export class InvalidProfileReviewError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_PROFILE_REVIEW');
  }
}
