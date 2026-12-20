import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { MigrationRunner } from '../../src/infrastructure/persistence/sqlite/migration-runner.js';
import { openSqliteDatabase } from '../../src/infrastructure/persistence/sqlite/database.js';

export interface SqliteTestContext {
  readonly databasePath: string;
  readonly database: Database.Database;
  readonly migrations: MigrationRunner;
  close(): void;
  dispose(): void;
}

export interface SqliteTestContextOptions {
  readonly migrate?: boolean;
  readonly migrationsDirectory?: string;
  readonly temporaryDirectory?: string;
}

export function createSqliteTestContext(options: SqliteTestContextOptions = {}): SqliteTestContext {
  const directory = mkdtempSync(
    join(options.temporaryDirectory ?? tmpdir(), 'social-discovery-assistant-'),
  );
  const databasePath = join(directory, 'test.sqlite');
  let database: Database.Database | undefined;

  try {
    database = openSqliteDatabase(databasePath);
    const activeDatabase = database;
    const migrations =
      options.migrationsDirectory === undefined
        ? new MigrationRunner(activeDatabase)
        : new MigrationRunner(activeDatabase, options.migrationsDirectory);

    if (options.migrate ?? true) {
      migrations.migrateUp();
    }

    let disposed = false;

    return {
      databasePath,
      database: activeDatabase,
      migrations,
      close: () => {
        if (activeDatabase.open) {
          activeDatabase.close();
        }
      },
      dispose: () => {
        if (disposed) {
          return;
        }

        try {
          if (activeDatabase.open) {
            activeDatabase.close();
          }
        } finally {
          rmSync(directory, { recursive: true, force: true });
          disposed = true;
        }
      },
    };
  } catch (error) {
    try {
      if (database?.open) {
        database.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }

    throw error;
  }
}
