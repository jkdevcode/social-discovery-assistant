import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MigrationStatus } from '../../../application/ports/doctor-diagnostics.js';
import type { MigrationService } from '../../../application/ports/migration-service.js';
import { MigrationDriftError } from '../../errors/migration-drift-error.js';
import { PersistenceError } from '../../errors/persistence-error.js';

interface MigrationFile {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
  readonly requiresForeignKeysOff: boolean;
}

interface AppliedMigrationRow {
  readonly version: number;
  readonly name: string;
  readonly checksum: string | null;
}

interface SchemaColumn {
  readonly name: string;
}

const MIGRATIONS_DIRECTORY = fileURLToPath(new URL('../../../../migrations/', import.meta.url));

export class MigrationRunner implements MigrationService {
  public constructor(
    private readonly database: Database.Database,
    private readonly migrationsDirectory = MIGRATIONS_DIRECTORY,
  ) {}

  public getStatus(): MigrationStatus {
    const migrations = this.readMigrations();
    const trackingTable = this.database
      .prepare<[], { readonly name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
      )
      .get();

    if (trackingTable === undefined) {
      return {
        applied: 0,
        pending: migrations.length,
        total: migrations.length,
        pendingNames: migrations.map((migration) => migration.name),
        unverified: 0,
        unverifiedNames: [],
      };
    }

    const hasChecksum = this.readTrackingColumns().has('checksum');
    const appliedRows = hasChecksum
      ? this.database
          .prepare<[], AppliedMigrationRow>(
            'SELECT version, name, checksum FROM schema_migrations ORDER BY version',
          )
          .all()
      : this.database
          .prepare<[], AppliedMigrationRow>(
            'SELECT version, name, NULL AS checksum FROM schema_migrations ORDER BY version',
          )
          .all();

    const migrationsByVersion = new Map(
      migrations.map((migration) => [migration.version, migration]),
    );
    const unverifiedNames: string[] = [];

    for (const applied of appliedRows) {
      const migration = migrationsByVersion.get(applied.version);

      if (migration === undefined || migration.name !== applied.name) {
        throw new MigrationDriftError(applied.version, applied.name);
      }

      if (applied.checksum === null) {
        unverifiedNames.push(applied.name);
        continue;
      }

      if (applied.checksum !== migration.checksum) {
        throw new MigrationDriftError(applied.version, applied.name);
      }
    }

    const appliedVersions = new Set(appliedRows.map((migration) => migration.version));
    const pending = migrations.filter((migration) => !appliedVersions.has(migration.version));

    return {
      applied: appliedRows.length,
      pending: pending.length,
      total: migrations.length,
      pendingNames: pending.map((migration) => migration.name),
      unverified: unverifiedNames.length,
      unverifiedNames,
    };
  }

  public migrateUp(): number {
    this.ensureTrackingTable();

    const migrations = this.readMigrations();
    this.getStatus();
    let appliedCount = 0;

    for (const migration of migrations) {
      try {
        const foreignKeysWereEnabled =
          migration.requiresForeignKeysOff &&
          this.database.pragma('foreign_keys', { simple: true }) === 1;

        if (foreignKeysWereEnabled) {
          this.database.pragma('foreign_keys = OFF');
        }

        let applied: boolean;

        try {
          applied = this.database
            .transaction(() => {
              const existing = this.database
                .prepare<[number], AppliedMigrationRow>(
                  'SELECT version, name, checksum FROM schema_migrations WHERE version = ?',
                )
                .get(migration.version);

              if (existing !== undefined) {
                if (existing.name !== migration.name) {
                  throw new MigrationDriftError(migration.version, existing.name);
                }

                if (existing.checksum !== null && existing.checksum !== migration.checksum) {
                  throw new MigrationDriftError(migration.version, migration.name);
                }

                // Historical rows without a checksum stay explicitly unverified.
                return false;
              }

              this.database.exec(migration.sql);

              if (migration.requiresForeignKeysOff) {
                const violations = this.database.pragma('foreign_key_check') as readonly unknown[];

                if (violations.length > 0) {
                  throw new PersistenceError(
                    `Migration ${migration.version} left ${violations.length} foreign-key violation(s).`,
                  );
                }
              }

              this.database
                .prepare(
                  `INSERT INTO schema_migrations
                     (version, name, checksum, applied_at)
                   VALUES (?, ?, ?, ?)`,
                )
                .run(
                  migration.version,
                  migration.name,
                  migration.checksum,
                  new Date().toISOString(),
                );

              return true;
            })
            .immediate();
        } finally {
          if (foreignKeysWereEnabled) {
            this.database.pragma('foreign_keys = ON');
          }
        }

        if (applied) {
          appliedCount += 1;
        }
      } catch (error) {
        if (error instanceof MigrationDriftError) {
          throw error;
        }

        throw new PersistenceError(
          `Failed to apply migration ${migration.version} (${migration.name}).`,
          { cause: error },
        );
      }
    }

    return appliedCount;
  }

  private ensureTrackingTable(): void {
    try {
      this.database
        .transaction(() => {
          this.database.exec(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
              version INTEGER PRIMARY KEY CHECK (version > 0),
              name TEXT NOT NULL,
              checksum TEXT,
              applied_at TEXT NOT NULL
            ) STRICT;
          `);

          const columns = this.readTrackingColumns();
          const requiredColumns = ['version', 'name', 'applied_at'];

          if (requiredColumns.some((column) => !columns.has(column))) {
            throw new PersistenceError(
              'The schema_migrations table is missing required legacy columns.',
            );
          }

          if (!columns.has('checksum')) {
            // Keep old rows NULL; their historical SQL content cannot be verified retroactively.
            this.database.exec('ALTER TABLE schema_migrations ADD COLUMN checksum TEXT;');
          }
        })
        .immediate();
    } catch (error) {
      if (error instanceof PersistenceError) {
        throw error;
      }

      throw new PersistenceError('Unable to prepare the migration tracking table.', {
        cause: error,
      });
    }
  }

  private readTrackingColumns(): ReadonlySet<string> {
    const columns = this.database
      .prepare<[], SchemaColumn>('PRAGMA table_info(schema_migrations)')
      .all();

    return new Set(columns.map((column) => column.name));
  }

  private readMigrations(): readonly MigrationFile[] {
    try {
      const fileNames = readdirSync(this.migrationsDirectory)
        .filter((fileName) => fileName.endsWith('.sql'))
        .sort();
      const migrations = fileNames.map((fileName): MigrationFile => {
        const match = /^(\d{3,})_([a-z0-9_-]+)\.sql$/.exec(fileName);

        if (match === null || match[1] === undefined || match[2] === undefined) {
          throw new PersistenceError(`Migration file name is invalid: ${fileName}.`);
        }

        const sql = readFileSync(join(this.migrationsDirectory, fileName), 'utf8');

        return {
          version: Number(match[1]),
          name: match[2].replaceAll('_', '-'),
          sql,
          checksum: createHash('sha256').update(sql, 'utf8').digest('hex'),
          requiresForeignKeysOff: /^-- @sqlite-requires-foreign-keys-off\s*$/m.test(sql),
        };
      });

      migrations.sort((left, right) => left.version - right.version);
      const versions = migrations.map((migration) => migration.version);

      if (new Set(versions).size !== versions.length) {
        throw new PersistenceError('Migration versions must be unique.');
      }

      return migrations;
    } catch (error) {
      if (error instanceof PersistenceError) {
        throw error;
      }

      throw new PersistenceError('Unable to read versioned SQLite migrations.', {
        cause: error,
      });
    }
  }
}
