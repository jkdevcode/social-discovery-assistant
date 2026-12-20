import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MigrationDriftError } from '../../src/infrastructure/errors/migration-drift-error.js';
import { PersistenceError } from '../../src/infrastructure/errors/persistence-error.js';
import { MigrationRunner } from '../../src/infrastructure/persistence/sqlite/migration-runner.js';
import { openSqliteDatabase } from '../../src/infrastructure/persistence/sqlite/database.js';
import { createSqliteTestContext } from '../helpers/sqlite-test-context.js';

function createMigrationDirectory(root: string): string {
  const migrationsDirectory = join(root, 'migrations');
  mkdirSync(migrationsDirectory);
  return migrationsDirectory;
}

function writeMigration(directory: string, fileName: string, sql: string): void {
  writeFileSync(join(directory, fileName), sql, 'utf8');
}

describe('SQLite migration integrity', () => {
  it('stores a deterministic SHA-256 checksum for a new migration and verifies it later', () => {
    const root = mkdtempSync(join(tmpdir(), 'social-discovery-migration-integrity-'));
    const migrationsDirectory = createMigrationDirectory(root);
    const sql = 'CREATE TABLE checksum_probe (id INTEGER PRIMARY KEY) STRICT;';
    const context = createSqliteTestContext({ migrate: false });

    try {
      writeMigration(migrationsDirectory, '001_create_probe.sql', sql);
      const runner = new MigrationRunner(context.database, migrationsDirectory);

      expect(runner.getStatus()).toMatchObject({
        applied: 0,
        pending: 1,
        unverified: 0,
      });
      expect(runner.migrateUp()).toBe(1);

      const row = context.database
        .prepare<[number], { readonly name: string; readonly checksum: string | null }>(
          'SELECT name, checksum FROM schema_migrations WHERE version = ?',
        )
        .get(1);

      expect(row).toEqual({
        name: 'create-probe',
        checksum: createHash('sha256').update(sql, 'utf8').digest('hex'),
      });
      expect(runner.getStatus()).toMatchObject({
        applied: 1,
        pending: 0,
        unverified: 0,
      });
      expect(runner.migrateUp()).toBe(0);
    } finally {
      context.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps separate migration runners idempotent across SQLite connections', () => {
    const root = mkdtempSync(join(tmpdir(), 'social-discovery-migration-runners-'));
    const migrationsDirectory = createMigrationDirectory(root);
    const context = createSqliteTestContext({ migrate: false });
    let otherDatabase: ReturnType<typeof openSqliteDatabase> | undefined;

    try {
      otherDatabase = openSqliteDatabase(context.databasePath);
      writeMigration(
        migrationsDirectory,
        '001_create_probe.sql',
        'CREATE TABLE checksum_probe (id INTEGER PRIMARY KEY) STRICT;',
      );
      const firstRunner = new MigrationRunner(context.database, migrationsDirectory);
      const secondRunner = new MigrationRunner(otherDatabase, migrationsDirectory);

      expect(firstRunner.migrateUp()).toBe(1);
      expect(secondRunner.migrateUp()).toBe(0);
      expect(
        context.database
          .prepare<[], { readonly count: number }>(
            'SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 1',
          )
          .get()?.count,
      ).toBe(1);
      expect(
        otherDatabase
          .prepare<[], { readonly name: string; readonly checksum: string | null }>(
            'SELECT name, checksum FROM schema_migrations WHERE version = 1',
          )
          .get(),
      ).toMatchObject({
        name: 'create-probe',
        checksum: expect.any(String),
      });
    } finally {
      if (otherDatabase?.open) {
        otherDatabase.close();
      }
      context.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('detects changed SQL even when the migration version and name stay the same', () => {
    const root = mkdtempSync(join(tmpdir(), 'social-discovery-migration-drift-'));
    const migrationsDirectory = createMigrationDirectory(root);
    const migrationPath = join(migrationsDirectory, '001_create_probe.sql');
    const context = createSqliteTestContext({ migrate: false });
    const originalSql = 'CREATE TABLE checksum_probe (id INTEGER PRIMARY KEY) STRICT;';

    try {
      writeMigration(migrationsDirectory, '001_create_probe.sql', originalSql);
      const runner = new MigrationRunner(context.database, migrationsDirectory);
      expect(runner.migrateUp()).toBe(1);

      writeFileSync(
        migrationPath,
        'CREATE TABLE checksum_probe (id INTEGER PRIMARY KEY, value TEXT) STRICT;',
        'utf8',
      );

      expect(() => runner.getStatus()).toThrow(MigrationDriftError);
      expect(() => runner.migrateUp()).toThrow(MigrationDriftError);
      expect(
        context.database
          .prepare<[], { readonly name: string }>("PRAGMA table_info('checksum_probe')")
          .all()
          .map((column) => column.name),
      ).toEqual(['id']);
    } finally {
      context.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('preserves legacy rows without checksums and reports them as unverified', () => {
    const root = mkdtempSync(join(tmpdir(), 'social-discovery-legacy-migrations-'));
    const migrationsDirectory = createMigrationDirectory(root);
    const legacySql = 'CREATE TABLE legacy_probe (id INTEGER PRIMARY KEY) STRICT;';
    const context = createSqliteTestContext({ migrate: false });

    try {
      writeMigration(migrationsDirectory, '001_legacy_schema.sql', legacySql);
      writeMigration(
        migrationsDirectory,
        '002_next_schema.sql',
        'CREATE TABLE next_probe (id INTEGER PRIMARY KEY) STRICT;',
      );
      context.database.exec(legacySql);
      context.database.exec(`
        CREATE TABLE schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        ) STRICT;
      `);
      context.database
        .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(1, 'legacy-schema', '2026-01-01T00:00:00.000Z');

      const runner = new MigrationRunner(context.database, migrationsDirectory);
      expect(runner.getStatus()).toMatchObject({
        applied: 1,
        pending: 1,
        pendingNames: ['next-schema'],
        unverified: 1,
        unverifiedNames: ['legacy-schema'],
      });

      expect(runner.migrateUp()).toBe(1);

      const status = runner.getStatus();
      expect(status).toMatchObject({
        applied: 2,
        pending: 0,
        unverified: 1,
        unverifiedNames: ['legacy-schema'],
      });
      expect(
        context.database
          .prepare<[number], { readonly checksum: string | null }>(
            'SELECT checksum FROM schema_migrations WHERE version = ?',
          )
          .get(1)?.checksum,
      ).toBeNull();
      expect(
        context.database
          .prepare<[number], { readonly checksum: string | null }>(
            'SELECT checksum FROM schema_migrations WHERE version = ?',
          )
          .get(2)?.checksum,
      ).toBe(
        createHash('sha256')
          .update(readFileSync(join(migrationsDirectory, '002_next_schema.sql'), 'utf8'))
          .digest('hex'),
      );
    } finally {
      context.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rolls back migration SQL and leaves no applied record when migration execution fails', () => {
    const root = mkdtempSync(join(tmpdir(), 'social-discovery-migration-rollback-'));
    const migrationsDirectory = createMigrationDirectory(root);
    const context = createSqliteTestContext({ migrate: false });

    try {
      writeMigration(
        migrationsDirectory,
        '001_atomic_probe.sql',
        `CREATE TABLE atomic_probe (id INTEGER PRIMARY KEY) STRICT;
         INSERT INTO atomic_probe (id) VALUES (1);
         THIS IS NOT VALID SQL;`,
      );
      const runner = new MigrationRunner(context.database, migrationsDirectory);

      expect(() => runner.migrateUp()).toThrow(PersistenceError);
      expect(
        context.database
          .prepare<[], { readonly count: number }>(
            "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'atomic_probe'",
          )
          .get()?.count,
      ).toBe(0);
      expect(
        context.database
          .prepare<[], { readonly count: number }>(
            'SELECT COUNT(*) AS count FROM schema_migrations',
          )
          .get()?.count,
      ).toBe(0);
      expect(runner.getStatus()).toMatchObject({
        applied: 0,
        pending: 1,
        unverified: 0,
      });
    } finally {
      context.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('cleans up the database and temporary directory when test context migration setup fails', () => {
    const root = mkdtempSync(join(tmpdir(), 'social-discovery-test-helper-cleanup-'));

    try {
      expect(() =>
        createSqliteTestContext({
          temporaryDirectory: root,
          migrationsDirectory: join(root, 'missing-migrations'),
        }),
      ).toThrow(PersistenceError);
      expect(readdirSync(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
