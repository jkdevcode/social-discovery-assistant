import { DomainError } from './domain-error.js';

export class InvalidContactInteractionError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_CONTACT_INTERACTION');
  }
}
