import { DomainError } from './domain-error.js';

export class InvalidProfileEventError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_PROFILE_EVENT');
  }
}
