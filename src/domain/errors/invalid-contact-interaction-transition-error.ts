import { DomainError } from './domain-error.js';

export class InvalidContactInteractionTransitionError extends DomainError {
  public constructor(message: string) {
    super(message, 'INVALID_CONTACT_INTERACTION_TRANSITION');
  }
}
