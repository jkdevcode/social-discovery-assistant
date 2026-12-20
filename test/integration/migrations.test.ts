import { describe, expect, it } from 'vitest';
import { SqliteProfileEventStore } from '../../src/infrastructure/persistence/sqlite/sqlite-profile-event-store.js';
import { createProfileEvent } from '../fixtures/profile-event-fixtures.js';
import { createSqliteTestContext } from '../helpers/sqlite-test-context.js';

describe('SQLite migrations', () => {
  it('creates a database and applies migrations once', () => {
    const context = createSqliteTestContext({ migrate: false });

    try {
      expect(context.migrations.getStatus()).toEqual({
        applied: 0,
        pending: 1,
        total: 1,
        pendingNames: ['initial-schema'],
        unverified: 0,
        unverifiedNames: [],
      });

      expect(context.migrations.migrateUp()).toBe(1);
      expect(context.migrations.migrateUp()).toBe(0);
      expect(context.migrations.getStatus()).toEqual({
        applied: 1,
        pending: 0,
        total: 1,
        pendingNames: [],
        unverified: 0,
        unverifiedNames: [],
      });
      expect(context.database.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally {
      context.dispose();
    }
  });

  it('enforces foreign keys and append-only event history', () => {
    const context = createSqliteTestContext();

    try {
      expect(() =>
        context.database
          .prepare(
            `INSERT INTO profile_events
               (event_id, profile_id, idempotency_key, event_type, occurred_at)
             VALUES ('orphan', 'missing-profile', 'orphan-key', 'profile.discovered', ?)`,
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
