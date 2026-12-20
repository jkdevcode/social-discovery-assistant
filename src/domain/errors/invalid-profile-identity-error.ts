import { DomainError } from './domain-error.js';

export class InvalidProfileIdentityError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_PROFILE_IDENTITY');
  }
}
