import { DomainError } from './domain-error.js';

export class InvalidProfileStateError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_PROFILE_STATE');
  }
}
