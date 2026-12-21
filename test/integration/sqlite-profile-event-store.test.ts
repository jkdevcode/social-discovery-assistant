import { describe, expect, it } from 'vitest';
import {
  createProfileRegisteredEvent,
  type ProfileEvent,
} from '../../src/domain/entities/profile-event.js';
import { ProfileStatus } from '../../src/domain/enums/profile-status.js';
import { InvalidProfileEventError } from '../../src/domain/errors/invalid-profile-event-error.js';
import { PersistenceError } from '../../src/infrastructure/errors/persistence-error.js';
import { openSqliteDatabase } from '../../src/infrastructure/persistence/sqlite/database.js';
import { MigrationRunner } from '../../src/infrastructure/persistence/sqlite/migration-runner.js';
import { SqliteProfileEventStore } from '../../src/infrastructure/persistence/sqlite/sqlite-profile-event-store.js';
import { createProfileEvent, createProfileIdentity } from '../fixtures/profile-event-fixtures.js';
import { createSqliteTestContext } from '../helpers/sqlite-test-context.js';

describe('SqliteProfileEventStore', () => {
  it('rejects a typed event with statusAfter before writing and never projects typed status', () => {
    const context = createSqliteTestContext();

    try {
      const store = new SqliteProfileEventStore(context.database);
      const event = createProfileRegisteredEvent({
        identity: createProfileEvent().identity,
        idempotencyKey: 'typed-event-status-01',
        profileId: 'profile-typed-01',
        occurredAt: '2026-06-01T12:00:00.000Z',
      });
      const malformed = {
        ...event,
        statusAfter: ProfileStatus.Accepted,
      } as unknown as ProfileEvent;

      expect(() => store.append(malformed)).toThrow(InvalidProfileEventError);
      expect(context.database.prepare('SELECT COUNT(*) AS count FROM profiles').get()).toEqual({
        count: 0,
      });

      const result = store.append(event);

      expect(result.currentStatus).toBe(ProfileStatus.Unreviewed);
      expect(store.findByIdentity(event.identity)?.status).toBe(ProfileStatus.Unreviewed);
    } finally {
      context.dispose();
    }
  });

  it('ignores a typed row statusAfter when updating the legacy projection', () => {
    const context = createSqliteTestContext();

    try {
      const store = new SqliteProfileEventStore(context.database);
      const legacyEvent = createProfileEvent({
        idempotencyKey: 'legacy-projection-base',
        statusAfter: ProfileStatus.Accepted,
        occurredAt: '2026-06-01T12:00:00.000Z',
      });
      const result = store.append(legacyEvent);

      context.database
        .prepare(
          `INSERT INTO profile_events
             (event_id, profile_id, idempotency_key, event_type, occurred_at, status_after)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'typed-event-with-legacy-status',
          result.profileId,
          'typed-event-with-legacy-status',
          'profile.registered',
          '2026-06-03T12:00:00.000Z',
          ProfileStatus.Dismissed,
        );

      store.append(
        createProfileEvent({
          identity: legacyEvent.identity,
          idempotencyKey: 'legacy-projection-refresh',
          occurredAt: '2026-06-02T12:00:00.000Z',
        }),
      );

      expect(store.findByIdentity(legacyEvent.identity)?.status).toBe(ProfileStatus.Accepted);
    } finally {
      context.dispose();
    }
  });

  it('rolls back profile, identity, event, and projection after a post-insert projection failure', () => {
    const context = createSqliteTestContext();

    try {
      context.database.exec(`
        CREATE TRIGGER fail_selected_projection
          BEFORE UPDATE ON profiles
          WHEN NEW.current_status = 'accepted'
          BEGIN
            SELECT RAISE(ABORT, 'forced projection failure');
          END;
      `);

      const store = new SqliteProfileEventStore(context.database);

      expect(() =>
        store.append(
          createProfileEvent({
            idempotencyKey: 'rollback-event-01',
            type: 'review.decision-recorded',
            statusAfter: ProfileStatus.Accepted,
          }),
        ),
      ).toThrow(PersistenceError);
      expect(context.database.prepare('SELECT COUNT(*) AS count FROM profiles').get()).toEqual({
        count: 0,
      });
      expect(
        context.database.prepare('SELECT COUNT(*) AS count FROM profile_events').get(),
      ).toEqual({ count: 0 });
      expect(
        context.database.prepare('SELECT COUNT(*) AS count FROM profile_identities').get(),
      ).toEqual({ count: 0 });
    } finally {
      context.dispose();
    }
  });

  it('persists the projection after closing and reopening the database', () => {
    const context = createSqliteTestContext();
    const event = createProfileEvent({
      idempotencyKey: 'persistent-event-01',
      type: 'review.decision-recorded',
      statusAfter: ProfileStatus.Dismissed,
    });
    const firstStore = new SqliteProfileEventStore(context.database);

    try {
      firstStore.append(event);
      context.close();

      const reopenedDatabase = openSqliteDatabase(context.databasePath);

      try {
        const migrations = new MigrationRunner(reopenedDatabase);
        expect(migrations.migrateUp()).toBe(0);

        const reopenedStore = new SqliteProfileEventStore(reopenedDatabase);
        const profile = reopenedStore.findByIdentity(event.identity);

        expect(profile?.status).toBe(ProfileStatus.Dismissed);
        expect(profile?.lastEventAt).toBe(event.occurredAt);
      } finally {
        reopenedDatabase.close();
      }
    } finally {
      context.dispose();
    }
  });

  it('uses database uniqueness to return the same profile for repeated identity events', () => {
    const context = createSqliteTestContext();

    try {
      const store = new SqliteProfileEventStore(context.database);
      const first = store.append(
        createProfileEvent({
          idempotencyKey: 'identity-event-01',
          type: 'profile.discovered',
        }),
      );
      const second = store.append(
        createProfileEvent({
          idempotencyKey: 'identity-event-02',
          type: 'profile.updated',
        }),
      );

      expect(second.profileId).toBe(first.profileId);
      expect(context.database.prepare('SELECT COUNT(*) AS count FROM profiles').get()).toEqual({
        count: 1,
      });
      expect(
        context.database.prepare('SELECT COUNT(*) AS count FROM profile_events').get(),
      ).toEqual({ count: 2 });
    } finally {
      context.dispose();
    }
  });

  it('keeps projection state ordered by event time while retaining older events', () => {
    const context = createSqliteTestContext();

    try {
      const store = new SqliteProfileEventStore(context.database);
      const newerEvent = createProfileEvent({
        idempotencyKey: 'ordered-event-newer',
        type: 'review.decision-recorded',
        occurredAt: '2026-01-02T12:00:00.000Z',
        statusAfter: ProfileStatus.Accepted,
      });
      const olderEvent = createProfileEvent({
        idempotencyKey: 'ordered-event-older',
        type: 'review.decision-recorded',
        occurredAt: '2026-01-01T12:00:00.000Z',
        statusAfter: ProfileStatus.Dismissed,
      });

      store.append(newerEvent);
      store.append(olderEvent);

      const profile = store.findByIdentity(newerEvent.identity);
      const eventCount = context.database
        .prepare<[], { readonly count: number }>('SELECT COUNT(*) AS count FROM profile_events')
        .get();

      expect(profile?.status).toBe(ProfileStatus.Accepted);
      expect(profile?.firstSeenAt).toBe(olderEvent.occurredAt);
      expect(profile?.lastEventAt).toBe(newerEvent.occurredAt);
      expect(eventCount?.count).toBe(2);
    } finally {
      context.dispose();
    }
  });

  it('orders equal-time status events by idempotency key, not insertion order', () => {
    const context = createSqliteTestContext();

    try {
      const store = new SqliteProfileEventStore(context.database);
      const firstIdentity = createProfileEvent().identity;
      const secondIdentity = createProfileEvent({
        identity: createProfileIdentity('same-time-second-profile'),
      }).identity;
      const firstProfileEvents = [
        createProfileEvent({
          identity: firstIdentity,
          idempotencyKey: 'same-time-z',
          occurredAt: '2026-03-01T10:00:00.000Z',
          statusAfter: ProfileStatus.Accepted,
        }),
        createProfileEvent({
          identity: firstIdentity,
          idempotencyKey: 'same-time-a',
          occurredAt: '2026-03-01T10:00:00.000Z',
          statusAfter: ProfileStatus.Dismissed,
        }),
      ];
      const secondProfileEvents = [
        createProfileEvent({
          identity: secondIdentity,
          idempotencyKey: 'same-time-a-second',
          occurredAt: '2026-03-01T10:00:00.000Z',
          statusAfter: ProfileStatus.Dismissed,
        }),
        createProfileEvent({
          identity: secondIdentity,
          idempotencyKey: 'same-time-z-second',
          occurredAt: '2026-03-01T10:00:00.000Z',
          statusAfter: ProfileStatus.Accepted,
        }),
      ];

      for (const event of firstProfileEvents) {
        store.append(event);
      }

      for (const event of secondProfileEvents) {
        store.append(event);
      }

      expect(store.findByIdentity(firstIdentity)?.status).toBe(ProfileStatus.Accepted);
      expect(store.findByIdentity(secondIdentity)?.status).toBe(ProfileStatus.Accepted);
    } finally {
      context.dispose();
    }
  });
});
