import type Database from 'better-sqlite3';
import { CancelContactRequest } from '../application/use-cases/cancel-contact-request.js';
import { Doctor } from '../application/use-cases/doctor.js';
import { EstablishContactConnection } from '../application/use-cases/establish-contact-connection.js';
import { GetContactHistory } from '../application/use-cases/get-contact-history.js';
import { GetProfileById } from '../application/use-cases/get-profile-by-id.js';
import { ImportDiscoveredProfile } from '../application/use-cases/import-discovered-profile.js';
import { RecordManualConnection } from '../application/use-cases/record-manual-connection.js';
import { RegisterManualProfile } from '../application/use-cases/register-manual-profile.js';
import { RecordReviewDecision } from '../application/use-cases/record-review-decision.js';
import { StartContactConversation } from '../application/use-cases/start-contact-conversation.js';
import { StartOutboundRequest } from '../application/use-cases/start-outbound-request.js';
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
  readonly getProfileById: GetProfileById;
  readonly registerManualProfile: RegisterManualProfile;
  readonly importDiscoveredProfile: ImportDiscoveredProfile;
  readonly discoverySource: DiscoverySource;
  readonly recordReviewDecision: RecordReviewDecision;
  readonly startOutboundRequest: StartOutboundRequest;
  readonly recordManualConnection: RecordManualConnection;
  readonly cancelContactRequest: CancelContactRequest;
  readonly establishContactConnection: EstablishContactConnection;
  readonly startContactConversation: StartContactConversation;
  readonly getContactHistory: GetContactHistory;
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
      getProfileById: new GetProfileById(unitOfWork),
      registerManualProfile: new RegisterManualProfile(unitOfWork),
      importDiscoveredProfile: new ImportDiscoveredProfile(unitOfWork),
      discoverySource,
      recordReviewDecision: new RecordReviewDecision(unitOfWork),
      startOutboundRequest: new StartOutboundRequest(unitOfWork),
      recordManualConnection: new RecordManualConnection(unitOfWork),
      cancelContactRequest: new CancelContactRequest(unitOfWork),
      establishContactConnection: new EstablishContactConnection(unitOfWork),
      startContactConversation: new StartContactConversation(unitOfWork),
      getContactHistory: new GetContactHistory(unitOfWork),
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
