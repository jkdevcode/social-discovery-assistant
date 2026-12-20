import { PersistenceError } from './persistence-error.js';

export class MigrationDriftError extends PersistenceError {
  public constructor(version: number, name: string) {
    super(`Applied migration ${version} (${name}) has changed; its SHA-256 checksum differs.`);
    this.name = new.target.name;
  }
}
