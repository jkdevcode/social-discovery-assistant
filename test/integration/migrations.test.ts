import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IdempotencyConflictError } from '../../src/application/errors/idempotency-conflict-error.js';
import { createLegacyProfileEvent } from '../../src/domain/entities/profile-event.js';
import { ProfileStatus } from '../../src/domain/enums/profile-status.js';
import { SqliteProfileEventStore } from '../../src/infrastructure/persistence/sqlite/sqlite-profile-event-store.js';
import { MigrationRunner } from '../../src/infrastructure/persistence/sqlite/migration-runner.js';
import { createProfileEvent, createProfileIdentity } from '../fixtures/profile-event-fixtures.js';
import { createSqliteTestContext } from '../helpers/sqlite-test-context.js';

const INITIAL_MIGRATION_PATH = fileURLToPath(
  new URL('../../migrations/001_initial_schema.sql', import.meta.url),
);

describe('SQLite migrations', () => {
  it('creates a database and applies migrations once', () => {
    const context = createSqliteTestContext({ migrate: false });

    try {
      expect(context.migrations.getStatus()).toEqual({
        applied: 0,
        pending: 3,
        total: 3,
        pendingNames: [
          'initial-schema',
          'versioned-event-payloads-and-do-not-contact',
          'profile-review-contact-persistence',
        ],
        unverified: 0,
        unverifiedNames: [],
      });

      expect(context.migrations.migrateUp()).toBe(3);
      expect(context.migrations.migrateUp()).toBe(0);
      expect(context.migrations.getStatus()).toEqual({
        applied: 3,
        pending: 0,
        total: 3,
        pendingNames: [],
        unverified: 0,
        unverifiedNames: [],
      });
      expect(context.database.pragma('integrity_check', { simple: true })).toBe('ok');
      expect(context.database.pragma('foreign_key_check')).toEqual([]);
    } finally {
      context.dispose();
    }
  });

  it('preserves historical rows, relationships, indexes, and append-only triggers while expanding status checks', () => {
    const migrationRoot = mkdtempSync(join(tmpdir(), 'social-discovery-initial-only-'));
    const initialMigrationsDirectory = join(migrationRoot, 'migrations');
    mkdirSync(initialMigrationsDirectory);
    writeFileSync(
      join(initialMigrationsDirectory, '001_initial_schema.sql'),
      readFileSync(INITIAL_MIGRATION_PATH, 'utf8'),
      'utf8',
    );
    const context = createSqliteTestContext({ migrate: false });

    try {
      const initialRunner = new MigrationRunner(context.database, initialMigrationsDirectory);
      expect(initialRunner.migrateUp()).toBe(1);

      context.database.exec(`
        INSERT INTO profiles (profile_id, current_status, first_seen_at, last_event_at)
        VALUES ('legacy-profile', 'accepted', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
        INSERT INTO profile_identities
          (profile_id, platform, identity_kind, identifier, is_primary)
        VALUES ('legacy-profile', 'example-network', 'external-id', 'legacy-id', 1);
        INSERT INTO profile_aliases
          (alias_id, profile_id, alias, source, created_at)
        VALUES ('legacy-alias', 'legacy-profile', 'old-name', 'migration-test', '2026-01-01T00:00:00.000Z');
        INSERT INTO profile_events
          (event_id, profile_id, idempotency_key, event_type, occurred_at, status_after)
        VALUES (
          'legacy-event',
          'legacy-profile',
          'legacy-key',
          'legacy.profile-event',
          '2026-01-02T00:00:00.000Z',
          'accepted'
        );
      `);

      const runner = new MigrationRunner(context.database);
      expect(runner.migrateUp()).toBe(2);
      expect(runner.getStatus()).toMatchObject({
        applied: 3,
        pending: 0,
        total: 3,
      });

      expect(
        context.database
          .prepare<[string], { readonly status: string; readonly firstSeenAt: string }>(
            `SELECT current_status AS status, first_seen_at AS firstSeenAt
             FROM profiles WHERE profile_id = ?`,
          )
          .get('legacy-profile'),
      ).toEqual({
        status: 'accepted',
        firstSeenAt: '2026-01-01T00:00:00.000Z',
      });
      expect(
        context.database
          .prepare<[], { readonly count: number }>(
            `SELECT COUNT(*) AS count FROM profile_identities
             WHERE profile_id = 'legacy-profile' AND identifier = 'legacy-id'`,
          )
          .get()?.count,
      ).toBe(1);
      expect(
        context.database
          .prepare<[], { readonly count: number }>(
            `SELECT COUNT(*) AS count FROM profile_aliases
             WHERE profile_id = 'legacy-profile' AND alias = 'old-name'`,
          )
          .get()?.count,
      ).toBe(1);
      expect(
        context.database
          .prepare<[], { readonly eventType: string; readonly statusAfter: string | null }>(
            `SELECT event_type AS eventType, status_after AS statusAfter
             FROM profile_events WHERE event_id = 'legacy-event'`,
          )
          .get(),
      ).toEqual({
        eventType: 'legacy.profile-event',
        statusAfter: 'accepted',
      });
      expect(
        context.database
          .prepare<
            [],
            { readonly payloadSchemaVersion: number; readonly payloadJson: string | null }
          >(
            `SELECT event_schema_version AS payloadSchemaVersion, payload_json AS payloadJson
             FROM profile_events WHERE event_id = 'legacy-event'`,
          )
          .get(),
      ).toEqual({ payloadSchemaVersion: 0, payloadJson: null });

      const schemaObjects = context.database
        .prepare<[], { readonly type: string; readonly name: string }>(
          `SELECT type, name FROM sqlite_master
           WHERE name IN (
             'profile_identities_one_primary',
             'profile_events_by_profile_time',
             'profile_events_by_event_identity',
             'profile_aliases_by_legacy_raw_value',
             'profile_aliases_by_typed_key',
             'contact_interactions_by_profile',
             'profile_events_are_append_only_update',
             'profile_events_are_append_only_delete',
             'profile_events_require_identity_insert',
             'profile_aliases_require_typed_insert',
             'profile_aliases_type_pair_update',
             'profile_aliases_prevent_legacy_raw_collision_insert',
             'profile_aliases_prevent_legacy_raw_collision_update',
             'review_decisions_are_append_only_update',
             'review_decisions_are_append_only_delete',
             'contact_interaction_history_is_append_only_update',
             'contact_interaction_history_is_append_only_delete'
           )
           ORDER BY name`,
        )
        .all();
      expect(schemaObjects.map(({ name }) => name)).toEqual([
        'contact_interaction_history_is_append_only_delete',
        'contact_interaction_history_is_append_only_update',
        'contact_interactions_by_profile',
        'profile_aliases_by_legacy_raw_value',
        'profile_aliases_by_typed_key',
        'profile_aliases_prevent_legacy_raw_collision_insert',
        'profile_aliases_prevent_legacy_raw_collision_update',
        'profile_aliases_require_typed_insert',
        'profile_aliases_type_pair_update',
        'profile_events_are_append_only_delete',
        'profile_events_are_append_only_update',
        'profile_events_by_event_identity',
        'profile_events_by_profile_time',
        'profile_events_require_identity_insert',
        'profile_identities_one_primary',
        'review_decisions_are_append_only_delete',
        'review_decisions_are_append_only_update',
      ]);

      context.database
        .prepare("UPDATE profiles SET current_status = 'do-not-contact' WHERE profile_id = ?")
        .run('legacy-profile');
      expect(() =>
        context.database
          .prepare("UPDATE profiles SET current_status = 'invalid' WHERE profile_id = ?")
          .run('legacy-profile'),
      ).toThrow();

      context.database
        .prepare(
          `INSERT INTO profile_events
             (event_id, profile_id, idempotency_key, event_type, occurred_at, status_after,
              event_schema_version, payload_json, event_platform, event_identity_kind, event_identifier)
           VALUES ('dnc-event', 'legacy-profile', 'dnc-event-key', 'legacy.profile-event',
                   '2026-01-03T00:00:00.000Z', 'do-not-contact', 1, '{}',
                   'example-network', 'external-id', 'legacy-id')`,
        )
        .run();
      expect(() =>
        context.database
          .prepare(
            `INSERT INTO profile_events
               (event_id, profile_id, idempotency_key, event_type, occurred_at, status_after,
                event_schema_version, payload_json, event_platform, event_identity_kind, event_identifier)
             VALUES ('invalid-event', 'legacy-profile', 'invalid-event-key', 'legacy.profile-event',
                     '2026-01-04T00:00:00.000Z', 'invalid', 1, '{}',
                     'example-network', 'external-id', 'legacy-id')`,
          )
          .run(),
      ).toThrow();
      expect(() =>
        context.database
          .prepare(
            `INSERT INTO profile_events
               (event_id, profile_id, idempotency_key, event_type, occurred_at, status_after,
                event_schema_version, payload_json, event_platform, event_identity_kind, event_identifier)
             VALUES ('invalid-version', 'legacy-profile', 'invalid-version-key',
                     'legacy.profile-event', '2026-01-05T00:00:00.000Z', NULL, 2, '{}',
                     'example-network', 'external-id', 'legacy-id')`,
          )
          .run(),
      ).toThrow();
      expect(() =>
        context.database
          .prepare(
            `INSERT INTO profile_events
               (event_id, profile_id, idempotency_key, event_type, occurred_at, status_after,
                event_schema_version, payload_json, event_platform, event_identity_kind, event_identifier)
             VALUES ('missing-payload', 'legacy-profile', 'missing-payload-key',
                     'legacy.profile-event', '2026-01-06T00:00:00.000Z', NULL, 1, NULL,
                     'example-network', 'external-id', 'legacy-id')`,
          )
          .run(),
      ).toThrow();
      expect(() =>
        context.database
          .prepare('UPDATE profile_events SET status_after = ? WHERE event_id = ?')
          .run('do-not-contact', 'dnc-event'),
      ).toThrow();

      expect(context.database.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(context.database.pragma('foreign_key_check')).toEqual([]);
    } finally {
      context.dispose();
      rmSync(migrationRoot, { recursive: true, force: true });
    }
  });

  it('rolls back a failed table rebuild without leaving a partial schema', () => {
    const migrationRoot = mkdtempSync(join(tmpdir(), 'social-discovery-failed-rebuild-'));
    const initialMigrationsDirectory = join(migrationRoot, 'migrations');
    mkdirSync(initialMigrationsDirectory);
    writeFileSync(
      join(initialMigrationsDirectory, '001_initial_schema.sql'),
      readFileSync(INITIAL_MIGRATION_PATH, 'utf8'),
      'utf8',
    );
    const context = createSqliteTestContext({ migrate: false });

    try {
      expect(new MigrationRunner(context.database, initialMigrationsDirectory).migrateUp()).toBe(1);
      context.database.exec(`
        INSERT INTO profiles (profile_id, current_status, first_seen_at, last_event_at)
        VALUES ('rollback-profile', 'unreviewed', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
        INSERT INTO profile_identities
          (profile_id, platform, identity_kind, identifier, is_primary)
        VALUES ('rollback-profile', 'example-network', 'external-id', 'rollback-id', 1);
        INSERT INTO profile_events
          (event_id, profile_id, idempotency_key, event_type, occurred_at, status_after)
        VALUES (
          'rollback-event',
          'rollback-profile',
          'rollback-key',
          'legacy.profile-event',
          '2026-01-01T00:00:00.000Z',
          NULL
        );
        CREATE TRIGGER fail_version_two_tracking
          BEFORE INSERT ON schema_migrations
          WHEN NEW.version = 2
          BEGIN
            SELECT RAISE(ABORT, 'forced migration tracking failure');
          END;
      `);

      expect(() => new MigrationRunner(context.database).migrateUp()).toThrow();
      expect(
        context.database
          .prepare<[], { readonly count: number }>(
            `SELECT COUNT(*) AS count FROM sqlite_master
             WHERE type = 'table' AND name IN (
               'profiles_new',
               'profile_identities_new',
               'profile_aliases_new',
               'profile_events_new'
             )`,
          )
          .get()?.count,
      ).toBe(0);
      expect(
        context.database
          .prepare<[], { readonly count: number }>(
            'SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 2',
          )
          .get()?.count,
      ).toBe(0);
      expect(
        context.database
          .prepare<[], { readonly count: number }>(
            `SELECT COUNT(*) AS count FROM profiles
             WHERE profile_id = 'rollback-profile'`,
          )
          .get()?.count,
      ).toBe(1);
      expect(
        context.database
          .prepare<[], { readonly count: number }>(
            `SELECT COUNT(*) AS count FROM profile_identities
             WHERE profile_id = 'rollback-profile' AND identifier = 'rollback-id'`,
          )
          .get()?.count,
      ).toBe(1);
      expect(
        context.database
          .prepare<[], { readonly count: number }>(
            `SELECT COUNT(*) AS count FROM profile_events
             WHERE event_id = 'rollback-event'`,
          )
          .get()?.count,
      ).toBe(1);
      expect(
        context.database
          .prepare<[], { readonly name: string }>("PRAGMA table_info('profile_events')")
          .all()
          .map((column) => column.name),
      ).toEqual([
        'event_id',
        'profile_id',
        'idempotency_key',
        'event_type',
        'occurred_at',
        'status_after',
      ]);
      expect(() =>
        context.database
          .prepare("UPDATE profiles SET current_status = 'do-not-contact' WHERE profile_id = ?")
          .run('rollback-profile'),
      ).toThrow();
      expect(
        context.database
          .prepare<[], { readonly count: number }>(
            `SELECT COUNT(*) AS count FROM sqlite_master
             WHERE type = 'trigger' AND name = 'profile_events_are_append_only_delete'`,
          )
          .get()?.count,
      ).toBe(1);
      expect(
        context.database
          .prepare<[], { readonly count: number }>(
            `SELECT COUNT(*) AS count FROM sqlite_master
             WHERE type = 'trigger' AND name = 'profile_events_are_append_only_update'`,
          )
          .get()?.count,
      ).toBe(1);
      expect(context.database.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(context.database.pragma('foreign_key_check')).toEqual([]);
    } finally {
      context.dispose();
      rmSync(migrationRoot, { recursive: true, force: true });
    }
  });

  it('reports an idempotency retry against an incomplete historical payload as unverifiable', () => {
    const migrationRoot = mkdtempSync(join(tmpdir(), 'social-discovery-historical-event-'));
    const initialMigrationsDirectory = join(migrationRoot, 'migrations');
    mkdirSync(initialMigrationsDirectory);
    writeFileSync(
      join(initialMigrationsDirectory, '001_initial_schema.sql'),
      readFileSync(INITIAL_MIGRATION_PATH, 'utf8'),
      'utf8',
    );
    const context = createSqliteTestContext({ migrate: false });

    try {
      expect(new MigrationRunner(context.database, initialMigrationsDirectory).migrateUp()).toBe(1);
      context.database.exec(`
        INSERT INTO profiles (profile_id, current_status, first_seen_at, last_event_at)
        VALUES ('historical-profile', 'accepted', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
        INSERT INTO profile_identities
          (profile_id, platform, identity_kind, identifier, is_primary)
        VALUES ('historical-profile', 'example-network', 'external-id', 'historical-id', 1);
        INSERT INTO profile_events
          (event_id, profile_id, idempotency_key, event_type, occurred_at, status_after)
        VALUES (
          'historical-event',
          'historical-profile',
          'historical-key',
          'legacy.profile-event',
          '2026-01-02T00:00:00.000Z',
          'accepted'
        );
      `);
      expect(new MigrationRunner(context.database).migrateUp()).toBe(1);

      const retry = createLegacyProfileEvent({
        identity: createProfileIdentity('historical-id', 'example-network'),
        idempotencyKey: 'historical-key',
        type: 'profile.discovered',
        occurredAt: '2026-01-02T00:00:00.000Z',
        statusAfter: ProfileStatus.Accepted,
      });

      let retryError: unknown;

      try {
        new SqliteProfileEventStore(context.database).append(retry);
      } catch (error) {
        retryError = error;
      }

      expect(retryError).toBeInstanceOf(IdempotencyConflictError);
      expect((retryError as IdempotencyConflictError).reason).toBe(
        'historical-payload-unavailable',
      );
      let identityConflict: unknown;

      try {
        new SqliteProfileEventStore(context.database).append(
          createLegacyProfileEvent({
            identity: createProfileIdentity('different-historical-id', 'example-network'),
            idempotencyKey: retry.idempotencyKey,
            type: 'profile.discovered',
            occurredAt: retry.occurredAt,
            statusAfter: ProfileStatus.Accepted,
          }),
        );
      } catch (error) {
        identityConflict = error;
      }

      expect(identityConflict).toBeInstanceOf(IdempotencyConflictError);
      expect((identityConflict as IdempotencyConflictError).reason).toBe('different-content');
    } finally {
      context.dispose();
      rmSync(migrationRoot, { recursive: true, force: true });
    }
  });

  it('enforces foreign keys and append-only event history', () => {
    const context = createSqliteTestContext();

    try {
      expect(() =>
        context.database
          .prepare(
            `INSERT INTO profile_events
               (event_id, profile_id, idempotency_key, event_type, occurred_at,
                event_schema_version, payload_json)
             VALUES ('orphan', 'missing-profile', 'orphan-key', 'profile.discovered', ?, 1, '{}')`,
          )
          .run('2026-01-01T12:00:00.000Z'),
      ).toThrow();

      new SqliteProfileEventStore(context.database).append(
        createProfileEvent({ idempotencyKey: 'append-only-event-01' }),
      );
      expect(() =>
        context.database.prepare('UPDATE profile_events SET event_type = ?').run('profile.changed'),
      ).toThrow();
    } finally {
      context.dispose();
    }
  });

  it('enforces unique profile identities and unique aliases per profile', () => {
    const context = createSqliteTestContext();

    try {
      const store = new SqliteProfileEventStore(context.database);
      const event = createProfileEvent({
        idempotencyKey: 'uniqueness-event-01',
      });
      const profile = store.append(event);
      const otherProfileId = 'profile-with-duplicate-identity';

      context.database
        .prepare(
          `INSERT INTO profiles
             (profile_id, current_status, first_seen_at, last_event_at)
           VALUES (?, 'unreviewed', ?, ?)`,
        )
        .run(otherProfileId, event.occurredAt, event.occurredAt);

      expect(() =>
        context.database
          .prepare(
            `INSERT INTO profile_identities
               (profile_id, platform, identity_kind, identifier, is_primary)
             VALUES (?, ?, ?, ?, 1)`,
          )
          .run(
            otherProfileId,
            event.identity.platform.value,
            event.identity.kind,
            event.identity.identifier,
          ),
      ).toThrow();

      const insertAlias = context.database.prepare(
        `INSERT INTO profile_aliases
           (alias_id, profile_id, alias, source, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      );

      insertAlias.run('alias-01', profile.profileId, 'example-alias', 'test', event.occurredAt);
      expect(() =>
        insertAlias.run('alias-02', profile.profileId, 'example-alias', 'test', event.occurredAt),
      ).toThrow();
    } finally {
      context.dispose();
    }
  });
});
