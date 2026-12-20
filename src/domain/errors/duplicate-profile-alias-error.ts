import { DomainError } from './domain-error.js';

export class DuplicateProfileAliasError extends DomainError {
  public constructor(message = 'Profile already contains the same alias.') {
    super(message, 'DUPLICATE_PROFILE_ALIAS');
  }
}
