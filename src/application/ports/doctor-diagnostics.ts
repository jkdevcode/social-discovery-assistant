export interface MigrationStatus {
  readonly applied: number;
  readonly pending: number;
  readonly total: number;
  readonly pendingNames: readonly string[];
  readonly unverified: number;
  readonly unverifiedNames: readonly string[];
}

export interface DoctorDiagnosticsPort {
  checkDataDirectory(databasePath: string): void;
  checkDatabaseConnection(): void;
  getMigrationStatus(): MigrationStatus;
}
