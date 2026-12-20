import { DomainError } from './domain-error.js';

export class InvalidSocialPlatformError extends DomainError {
  public constructor() {
    super(
      'Social platform must be a non-empty lowercase-compatible slug.',
      'INVALID_SOCIAL_PLATFORM',
    );
  }
}
