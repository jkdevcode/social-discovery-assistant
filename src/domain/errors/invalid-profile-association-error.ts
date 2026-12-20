import { DomainError } from './domain-error.js';

export class InvalidProfileAssociationError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_PROFILE_ASSOCIATION');
  }
}
