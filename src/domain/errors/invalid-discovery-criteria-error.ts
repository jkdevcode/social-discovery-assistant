import { DomainError } from './domain-error.js';

export class InvalidDiscoveryCriteriaError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_DISCOVERY_CRITERIA');
  }
}
