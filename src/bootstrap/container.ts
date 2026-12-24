import type Database from 'better-sqlite3';
import { Doctor } from '../application/use-cases/doctor.js';
import { ImportDiscoveredProfile } from '../application/use-cases/import-discovered-profile.js';
import type { ApplicationUnitOfWork } from '../application/ports/application-unit-of-work.js';
import type { DiscoverySource } from '../application/ports/discovery-source.js';
import type { MigrationService } from '../application/ports/migration-service.js';
import type { AppConfig } from '../infrastructure/config/config.js';
import { createLogger } from '../infrastructure/logging/logger.js';
import { openSqliteDatabase } from '../infrastructure/persistence/sqlite/database.js';
import { MigrationRunner } from '../infrastructure/persistence/sqlite/migration-runner.js';
import { SqliteDoctorDiagnostics } from '../infrastructure/persistence/sqlite/sqlite-doctor-diagnostics.js';
import { SqliteProfileEventStore } from '../infrastructure/persistence/sqlite/sqlite-profile-event-store.js';
import { SqliteUnitOfWork } from '../infrastructure/persistence/sqlite/sqlite-unit-of-work.js';
import type { ProfileEventStore } from '../application/ports/profile-event-store.js';
import { SimulatedDiscoveryAdapter } from '../infrastructure/discovery/simulated-discovery-adapter.js';

export interface AppContainer {
  readonly logger: ReturnType<typeof createLogger>;
  readonly database: Database.Database;
  readonly migrations: MigrationService;
  readonly profileEventStore: ProfileEventStore;
  readonly unitOfWork: ApplicationUnitOfWork;
  readonly doctor: Doctor;
  readonly importDiscoveredProfile: ImportDiscoveredProfile;
  readonly discoverySource: DiscoverySource;
  close(): void;
}

export function createContainer(config: AppConfig): AppContainer {
  const logger = createLogger(config);
  let database: Database.Database;

  try {
    database = openSqliteDatabase(config.DATABASE_PATH);
  } catch (error) {
    logger.error(
      { errorCode: 'PERSISTENCE_ERROR', err: error },
      'Could not initialize local SQLite persistence.',
    );
    throw error;
  }

  try {
    const migrations = new MigrationRunner(database);
    const diagnostics = new SqliteDoctorDiagnostics(database, migrations);
    const doctor = new Doctor(
      {
        databasePath: config.DATABASE_PATH,
        runtimeVersion: process.versions.node,
      },
      diagnostics,
    );
    const unitOfWork = new SqliteUnitOfWork(database);
    const discoverySource = new SimulatedDiscoveryAdapter();

    return {
      logger,
      database,
      migrations,
      profileEventStore: new SqliteProfileEventStore(database),
      unitOfWork,
      doctor,
      importDiscoveredProfile: new ImportDiscoveredProfile(unitOfWork),
      discoverySource,
      close: () => database.close(),
    };
  } catch (error) {
    if (database.open) {
      database.close();
    }

    logger.error(
      { errorCode: 'BOOTSTRAP_ERROR', err: error },
      'Could not finish application composition.',
    );
    throw error;
  }
}
