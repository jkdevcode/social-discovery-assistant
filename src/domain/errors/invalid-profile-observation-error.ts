import { DomainError } from './domain-error.js';

export class InvalidProfileObservationError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_PROFILE_OBSERVATION');
  }
}
