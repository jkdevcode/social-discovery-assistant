import { ApplicationError } from './application-error.js';

export type IdempotencyConflictReason = 'different-content' | 'historical-payload-unavailable';

export class IdempotencyConflictError extends ApplicationError {
  public constructor(public readonly reason: IdempotencyConflictReason = 'different-content') {
    super(
      reason === 'historical-payload-unavailable'
        ? 'An idempotency key belongs to a historical event whose payload was not stored; equivalence cannot be verified.'
        : 'An idempotency key was reused for a different profile event.',
      'IDEMPOTENCY_CONFLICT',
    );
    this.name = new.target.name;
  }
}
