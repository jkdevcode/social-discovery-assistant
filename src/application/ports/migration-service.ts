import type { MigrationStatus } from './doctor-diagnostics.js';

export interface MigrationService {
  migrateUp(): number;
  getStatus(): MigrationStatus;
}
