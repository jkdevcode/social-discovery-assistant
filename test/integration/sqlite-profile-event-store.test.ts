import { describe, expect, it } from 'vitest';
import { IdempotencyConflictError } from '../../src/application/errors/idempotency-conflict-error.js';
import { ContactInteraction } from '../../src/domain/entities/contact-interaction.js';
import { Profile } from '../../src/domain/entities/profile.js';
import {
  createContactConnectionEstablishedEvent,
  createContactConversationStartedEvent,
  createContactRequestCancelledEvent,
  createContactRequestPendingEvent,
  createLegacyProfileEvent,
  createProfileAliasRecordedEvent,
  createProfileAssociationConfirmedEvent,
  createProfileObservationRecordedEvent,
  createProfileRegisteredEvent,
  createReviewDecisionRecordedEvent,
  type ProfileEvent,
} from '../../src/domain/entities/profile-event.js';
import { ProfileAssociation } from '../../src/domain/entities/profile-association.js';
import { AssociationEvidenceKind } from '../../src/domain/enums/association-evidence-kind.js';
import { ProfileStatus } from '../../src/domain/enums/profile-status.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { InvalidProfileEventError } from '../../src/domain/errors/invalid-profile-event-error.js';
import { MigrationRunner } from '../../src/infrastructure/persistence/sqlite/migration-runner.js';
import { SqliteProfileEventStore } from '../../src/infrastructure/persistence/sqlite/sqlite-profile-event-store.js';
import { openSqliteDatabase } from '../../src/infrastructure/persistence/sqlite/database.js';
import { PersistenceError } from '../../src/infrastructure/errors/persistence-error.js';
import { canonicalJson } from '../../src/infrastructure/persistence/sqlite/canonical-json.js';
import {
  createAlias,
  createAvailableObservation,
  createDecision,
  createIdentity,
  OTHER_PLATFORM,
} from '../fixtures/domain-fixtures.js';
import { createProfileEvent, createProfileIdentity } from '../fixtures/profile-event-fixtures.js';
import { createSqliteTestContext } from '../helpers/sqlite-test-context.js';

const OCCURRED_AT = '2026-06-01T12:00:00.000Z';
const EVENT_PAYLOAD_SCHEMA_VERSION = 1;

function createPersistableEvents() {
  const identity = createIdentity('persist-all-variants');
  const association = ProfileAssociation.create({
    id: 'association-persist',
    sourceProfileId: 'profile-persist',
    sourcePlatform: identity.platform,
    targetProfileId: 'profile-target',
    targetPlatform: OTHER_PLATFORM,
    evidenceKind: AssociationEvidenceKind.OfficialCrossLink,
    evidenceReference: 'https://example-network.test/source/links',
    confirmedBy: 'operator-01',
    confirmedAt: OCCURRED_AT,
  });
  const profile = Profile.create({
    id: 'profile-persist',
    identity,
    reviewStatus: ReviewStatus.Approved,
    firstSeenAt: OCCURRED_AT,
    lastEventAt: OCCURRED_AT,
  });
  const pending = ContactInteraction.startOutboundRequest({
    id: 'interaction-persist',
    profileId: profile.id,
    profile,
    initiatedBy: 'operator-01',
    occurredAt: OCCURRED_AT,
  });
  const cancelled = pending.cancelRequest({ occurredAt: '2026-06-02T12:00:00.000Z' });
  const connected = pending.establishConnection({ occurredAt: '2026-06-02T12:00:00.000Z' });
  const conversation = connected.startConversation({ occurredAt: '2026-06-03T12:00:00.000Z' });

  return [
    createProfileRegisteredEvent({
      identity,
      idempotencyKey: 'persist-registered',
      profileId: profile.id,
      occurredAt: OCCURRED_AT,
    }),
    createLegacyProfileEvent({
      identity,
      idempotencyKey: 'persist-legacy',
      type: 'legacy.profile-scraped',
      occurredAt: OCCURRED_AT,
      statusAfter: ProfileStatus.DoNotContact,
    }),
    createProfileAliasRecordedEvent({
      identity,
      idempotencyKey: 'persist-alias',
      profileId: profile.id,
      alias: createAlias('persisted-alias', { recordedAt: OCCURRED_AT }),
    }),
    createProfileAssociationConfirmedEvent({
      identity,
      idempotencyKey: 'persist-association',
      association,
    }),
    createProfileObservationRecordedEvent({
      identity,
      idempotencyKey: 'persist-observation',
      observation: createAvailableObservation({
        id: 'observation-persist',
        profileId: profile.id,
      }),
    }),
    createReviewDecisionRecordedEvent({
      identity,
      idempotencyKey: 'persist-review',
      decision: createDecision({
        id: 'decision-persist',
        profileId: profile.id,
        decision: ReviewStatus.Approved,
        reasonCode: ReviewReasonCode.Relevant,
        decidedAt: OCCURRED_AT,
      }),
    }),
    createContactRequestPendingEvent({
      identity,
      idempotencyKey: 'persist-pending',
      interaction: pending,
    }),
    createContactRequestCancelledEvent({
      identity,
      idempotencyKey: 'persist-cancelled',
      interaction: cancelled,
    }),
    createContactConnectionEstablishedEvent({
      identity,
      idempotencyKey: 'persist-connected',
      interaction: connected,
    }),
    createContactConversationStartedEvent({
      identity,
      idempotencyKey: 'persist-conversation',
      interaction: conversation,
    }),
  ] as const;
}

function reverseObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(reverseObjectKeys);
  }

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, nested]) => [key, reverseObjectKeys(nested)]),
    );
  }

  return value;
}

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
             (event_id, profile_id, idempotency_key, event_type, occurred_at, status_after,
              event_schema_version, payload_json,
              event_platform, event_identity_kind, event_identifier)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'typed-event-with-legacy-status',
          result.profileId,
          'typed-event-with-legacy-status',
          'profile.registered',
          '2026-06-03T12:00:00.000Z',
          ProfileStatus.Dismissed,
          EVENT_PAYLOAD_SCHEMA_VERSION,
          '{}',
          legacyEvent.identity.platform.value,
          legacyEvent.identity.kind,
          legacyEvent.identity.identifier,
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

  it('persists the complete payload of every event variant at the current schema version', () => {
    const context = createSqliteTestContext();

    try {
      const store = new SqliteProfileEventStore(context.database);
      const events = createPersistableEvents();

      for (const event of events) {
        store.append(event);
      }

      const readEvent = context.database.prepare<
        [string],
        {
          readonly eventType: string;
          readonly statusAfter: string | null;
          readonly schemaVersion: number;
          readonly payloadJson: string | null;
        }
      >(
        `SELECT
           event_type AS eventType,
           status_after AS statusAfter,
           event_schema_version AS schemaVersion,
           payload_json AS payloadJson
         FROM profile_events
         WHERE idempotency_key = ?`,
      );

      for (const event of events) {
        const row = readEvent.get(event.idempotencyKey);

        expect(row?.eventType).toBe(event.type);
        expect(row?.schemaVersion).toBe(EVENT_PAYLOAD_SCHEMA_VERSION);
        expect(row?.payloadJson).toBe(canonicalJson(event.payload));
        expect(JSON.parse(row?.payloadJson ?? 'null') as unknown).toEqual(event.payload);
        expect(row?.statusAfter).toBe(
          event.type === 'legacy.profile-event' ? (event.statusAfter ?? null) : null,
        );
      }

      const legacyPayload = readEvent.get('persist-legacy')?.payloadJson;
      expect(JSON.parse(legacyPayload ?? 'null') as unknown).toEqual({
        legacyType: 'legacy.profile-scraped',
      });
      expect(store.findByIdentity(events[0].identity)?.status).toBe(ProfileStatus.DoNotContact);
    } finally {
      context.dispose();
    }
  });

  it('compares complete event content semantically for idempotent retries', () => {
    const context = createSqliteTestContext();

    try {
      const store = new SqliteProfileEventStore(context.database);
      const identity = createIdentity('semantic-event-profile');
      const first = createProfileObservationRecordedEvent({
        identity,
        idempotencyKey: 'semantic-event-key',
        observation: createAvailableObservation({
          id: 'semantic-observation',
          profileId: 'semantic-event-profile',
        }),
      });
      expect(
        store.append(
          createProfileRegisteredEvent({
            identity,
            idempotencyKey: 'semantic-event-registration',
            profileId: 'semantic-event-profile',
            occurredAt: OCCURRED_AT,
          }),
        ).inserted,
      ).toBe(true);
      const reordered = {
        ...first,
        payload: reverseObjectKeys(first.payload),
      } as typeof first;

      expect(store.append(first).inserted).toBe(true);
      expect(store.append(reordered).inserted).toBe(false);

      const payloadConflict = createProfileObservationRecordedEvent({
        identity,
        idempotencyKey: first.idempotencyKey,
        observation: createAvailableObservation({
          id: 'different-observation',
          profileId: 'semantic-event-profile',
        }),
      });
      expect(() => store.append(payloadConflict)).toThrow(IdempotencyConflictError);

      const differentLegacyType = createLegacyProfileEvent({
        identity,
        idempotencyKey: 'semantic-legacy-key',
        type: 'profile.discovered',
        occurredAt: OCCURRED_AT,
      });
      store.append(differentLegacyType);
      expect(() =>
        store.append(
          createLegacyProfileEvent({
            identity,
            idempotencyKey: differentLegacyType.idempotencyKey,
            type: 'profile.updated',
            occurredAt: differentLegacyType.occurredAt,
          }),
        ),
      ).toThrow(IdempotencyConflictError);

      const projectedEvent = createLegacyProfileEvent({
        identity,
        idempotencyKey: 'semantic-status-key',
        type: 'review.decision-recorded',
        occurredAt: OCCURRED_AT,
        statusAfter: ProfileStatus.Accepted,
      });
      store.append(projectedEvent);
      expect(() =>
        store.append(
          createLegacyProfileEvent({
            identity,
            idempotencyKey: projectedEvent.idempotencyKey,
            type: 'review.decision-recorded',
            occurredAt: projectedEvent.occurredAt,
            statusAfter: ProfileStatus.Dismissed,
          }),
        ),
      ).toThrow(IdempotencyConflictError);

      const differentTypedEvent = createProfileRegisteredEvent({
        identity,
        idempotencyKey: 'semantic-type-key',
        profileId: 'semantic-event-profile',
        occurredAt: OCCURRED_AT,
      });
      store.append(differentTypedEvent);
      expect(() =>
        store.append(
          createLegacyProfileEvent({
            identity,
            idempotencyKey: differentTypedEvent.idempotencyKey,
            type: 'profile.registered',
            occurredAt: differentTypedEvent.occurredAt,
          }),
        ),
      ).toThrow(IdempotencyConflictError);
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
            type: 'profile.discovered',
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
      type: 'profile.discovered',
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
        type: 'profile.discovered',
        occurredAt: '2026-01-02T12:00:00.000Z',
        statusAfter: ProfileStatus.Accepted,
      });
      const olderEvent = createProfileEvent({
        idempotencyKey: 'ordered-event-older',
        type: 'profile.discovered',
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
