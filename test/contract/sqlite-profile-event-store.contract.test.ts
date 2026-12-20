import { registerProfileEventStoreContract } from './profile-event-store.contract.js';
import { createSqliteTestContext } from '../helpers/sqlite-test-context.js';
import { SqliteProfileEventStore } from '../../src/infrastructure/persistence/sqlite/sqlite-profile-event-store.js';

registerProfileEventStoreContract(() => {
  const context = createSqliteTestContext();

  return {
    store: new SqliteProfileEventStore(context.database),
    dispose: context.dispose,
  };
});
