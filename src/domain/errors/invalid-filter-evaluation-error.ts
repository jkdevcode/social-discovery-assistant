import { DomainError } from './domain-error.js';

export class InvalidFilterEvaluationError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_FILTER_EVALUATION');
  }
}
