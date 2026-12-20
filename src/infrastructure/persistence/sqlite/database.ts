import Database from 'better-sqlite3';
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { PersistenceError } from '../../errors/persistence-error.js';

export function openSqliteDatabase(databasePath: string): Database.Database {
  let database: Database.Database | undefined;

  try {
    if (databasePath !== ':memory:') {
      mkdirSync(dirname(databasePath), { recursive: true });
    }

    database = new Database(databasePath);
    database.pragma('foreign_keys = ON');
    database.pragma('busy_timeout = 5000');

    const journalMode = database.pragma('journal_mode = WAL', { simple: true });
    const expectedJournalMode = databasePath === ':memory:' ? 'memory' : 'wal';

    if (typeof journalMode !== 'string' || journalMode.toLowerCase() !== expectedJournalMode) {
      const actualJournalMode = typeof journalMode === 'string' ? journalMode : 'unknown';
      throw new Error(
        `SQLite journal mode is ${actualJournalMode}; expected ${expectedJournalMode}.`,
      );
    }

    database.pragma('synchronous = FULL');

    return database;
  } catch (error) {
    if (database?.open) {
      database.close();
    }

    throw new PersistenceError('Unable to open or configure the SQLite database.', {
      cause: error,
    });
  }
}
