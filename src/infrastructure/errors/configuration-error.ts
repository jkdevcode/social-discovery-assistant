import { InfrastructureError } from './infrastructure-error.js';

export class ConfigurationError extends InfrastructureError {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, 'CONFIGURATION_ERROR', options);
  }
}
