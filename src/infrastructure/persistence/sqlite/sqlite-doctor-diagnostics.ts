import type Database from 'better-sqlite3';
import { constants } from 'node:fs';
import { accessSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  DoctorDiagnosticsPort,
  MigrationStatus,
} from '../../../application/ports/doctor-diagnostics.js';
import { MigrationRunner } from './migration-runner.js';

export class SqliteDoctorDiagnostics implements DoctorDiagnosticsPort {
  public constructor(
    private readonly database: Database.Database,
    private readonly migrations: MigrationRunner,
  ) {}

  public checkDataDirectory(databasePath: string): void {
    if (databasePath === ':memory:') {
      return;
    }

    accessSync(dirname(databasePath), constants.W_OK);
  }

  public checkDatabaseConnection(): void {
    const result = this.database
      .prepare<[], { readonly healthy: number }>('SELECT 1 AS healthy')
      .get();

    if (result?.healthy !== 1) {
      throw new Error('SQLite did not return the expected health-check result.');
    }
  }

  public getMigrationStatus(): MigrationStatus {
    return this.migrations.getStatus();
  }
}
