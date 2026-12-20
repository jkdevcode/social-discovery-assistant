import { DomainError } from './domain-error.js';

export class InvalidProfileAliasError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_PROFILE_ALIAS');
  }
}
