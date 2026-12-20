import { InfrastructureError } from './infrastructure-error.js';

export class ExternalDependencyError extends InfrastructureError {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, 'EXTERNAL_DEPENDENCY_ERROR', options);
  }
}
