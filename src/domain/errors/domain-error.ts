export class DomainError extends Error {
  public readonly code: string;

  public constructor(message: string, code = 'DOMAIN_ERROR', options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}
