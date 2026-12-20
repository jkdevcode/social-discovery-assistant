import { InfrastructureError } from './infrastructure-error.js';

export class PersistenceError extends InfrastructureError {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, 'PERSISTENCE_ERROR', options);
  }
}
