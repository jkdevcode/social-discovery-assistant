import { DomainError } from './domain-error.js';

export class DoNotContactBlockedError extends DomainError {
  public constructor(message = 'DoNotContact blocks new outbound contact proposals.') {
    super(message, 'DO_NOT_CONTACT_BLOCKED');
  }
}
