import { ApplicationError } from './application-error.js';

export class IdempotencyConflictError extends ApplicationError {
  public constructor() {
    super('An idempotency key was reused for a different profile event.', 'IDEMPOTENCY_CONFLICT');
    this.name = new.target.name;
  }
}
