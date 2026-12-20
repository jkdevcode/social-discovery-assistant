export class InfrastructureError extends Error {
  public readonly code: string;

  public constructor(message: string, code = 'INFRASTRUCTURE_ERROR', options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}
