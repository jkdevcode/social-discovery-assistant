import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { AppendProfileEventResult } from '../../../application/dto/append-profile-event-result.js';
import { IdempotencyConflictError } from '../../../application/errors/idempotency-conflict-error.js';
import type { ProfileEventStore } from '../../../application/ports/profile-event-store.js';
import {
  assertValidProfileEvent,
  type ProfileEvent,
} from '../../../domain/entities/profile-event.js';
import { Profile } from '../../../domain/entities/profile.js';
import { DomainError } from '../../../domain/errors/domain-error.js';
import { isProfileStatus, ProfileStatus } from '../../../domain/enums/profile-status.js';
import {
  ProfileIdentity,
  type ProfileIdentityKind,
} from '../../../domain/value-objects/profile-identity.js';
import { SocialPlatform } from '../../../domain/value-objects/social-platform.js';
import { PersistenceError } from '../../errors/persistence-error.js';

interface ProfileRow {
  readonly profileId: string;
  readonly currentStatus: string;
  readonly firstSeenAt: string;
  readonly lastEventAt: string;
  readonly platform: string;
  readonly identityKind: string;
  readonly identifier: string;
}

interface ProfileIdRow {
  readonly profileId: string;
}

interface ExistingEventRow {
  readonly profileId: string;
  readonly eventType: string;
  readonly occurredAt: string;
  readonly statusAfter: string | null;
  readonly platform: string;
  readonly identityKind: string;
  readonly identifier: string;
}

export class SqliteProfileEventStore implements ProfileEventStore {
  public constructor(private readonly database: Database.Database) {}

  public append(event: ProfileEvent): AppendProfileEventResult {
    assertValidProfileEvent(event);

    try {
      return this.database.transaction(() => this.appendWithinTransaction(event)).immediate();
    } catch (error) {
      if (
        error instanceof PersistenceError ||
        error instanceof DomainError ||
        error instanceof IdempotencyConflictError
      ) {
        throw error;
      }

      throw new PersistenceError('Unable to append the profile event transactionally.', {
        cause: error,
      });
    }
  }

  public findByIdentity(identity: ProfileIdentity): Profile | undefined {
    const profile = this.database
      .prepare<[string, string, string], ProfileIdRow>(
        `SELECT profile_id AS profileId
         FROM profile_identities
         WHERE platform = ? AND identity_kind = ? AND identifier = ? AND is_primary = 1`,
      )
      .get(identity.platform.value, identity.kind, identity.identifier);

    return profile === undefined ? undefined : this.readSnapshot(profile.profileId);
  }

  private appendWithinTransaction(event: ProfileEvent): AppendProfileEventResult {
    const statusAfter = event.type === 'legacy.profile-event' ? (event.statusAfter ?? null) : null;

    const existingEvent = this.database
      .prepare<[string], ExistingEventRow>(
        `SELECT
           event.profile_id AS profileId,
           event.event_type AS eventType,
           event.occurred_at AS occurredAt,
           event.status_after AS statusAfter,
           identity.platform AS platform,
           identity.identity_kind AS identityKind,
           identity.identifier AS identifier
         FROM profile_events AS event
         JOIN profile_identities AS identity
           ON identity.profile_id = event.profile_id AND identity.is_primary = 1
         WHERE event.idempotency_key = ?`,
      )
      .get(event.idempotencyKey);

    if (existingEvent !== undefined) {
      const sameEvent =
        existingEvent.eventType === event.type &&
        existingEvent.occurredAt === event.occurredAt &&
        existingEvent.statusAfter === statusAfter &&
        existingEvent.platform === event.identity.platform.value &&
        existingEvent.identityKind === event.identity.kind &&
        existingEvent.identifier === event.identity.identifier;

      if (!sameEvent) {
        throw new IdempotencyConflictError();
      }

      const snapshot = this.readSnapshot(existingEvent.profileId);
      return {
        inserted: false,
        profileId: snapshot.id,
        currentStatus: snapshot.status,
      };
    }

    const identityRecord = this.database
      .prepare<[string, string, string], ProfileIdRow>(
        `SELECT profile_id AS profileId
         FROM profile_identities
         WHERE platform = ? AND identity_kind = ? AND identifier = ? AND is_primary = 1`,
      )
      .get(event.identity.platform.value, event.identity.kind, event.identity.identifier);
    const profileId = identityRecord?.profileId ?? randomUUID();

    if (identityRecord === undefined) {
      this.database
        .prepare(
          `INSERT INTO profiles
             (profile_id, current_status, first_seen_at, last_event_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(profileId, ProfileStatus.Unreviewed, event.occurredAt, event.occurredAt);
      this.database
        .prepare(
          `INSERT INTO profile_identities
             (profile_id, platform, identity_kind, identifier, is_primary)
           VALUES (?, ?, ?, ?, 1)`,
        )
        .run(
          profileId,
          event.identity.platform.value,
          event.identity.kind,
          event.identity.identifier,
        );
    }

    this.database
      .prepare(
        `INSERT INTO profile_events
           (event_id, profile_id, idempotency_key, event_type, occurred_at, status_after)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        profileId,
        event.idempotencyKey,
        event.type,
        event.occurredAt,
        statusAfter,
      );

    this.database
      .prepare(
        `UPDATE profiles
         SET first_seen_at = MIN(first_seen_at, @occurredAt),
             last_event_at = MAX(last_event_at, @occurredAt),
             current_status = COALESCE(
               (
                  SELECT event.status_after
                  FROM profile_events AS event
                  WHERE event.profile_id = @profileId
                    AND event.event_type = 'legacy.profile-event'
                    AND event.status_after IS NOT NULL
                 ORDER BY event.occurred_at DESC, event.idempotency_key DESC
                 LIMIT 1
               ),
               current_status
             )
         WHERE profile_id = @profileId`,
      )
      .run({
        profileId,
        occurredAt: event.occurredAt,
      });

    const snapshot = this.readSnapshot(profileId);

    return {
      inserted: true,
      profileId: snapshot.id,
      currentStatus: snapshot.status,
    };
  }

  private readSnapshot(profileId: string): Profile {
    const row = this.database
      .prepare<[string], ProfileRow>(
        `SELECT
           profile.profile_id AS profileId,
           profile.current_status AS currentStatus,
           profile.first_seen_at AS firstSeenAt,
           profile.last_event_at AS lastEventAt,
           identity.platform AS platform,
           identity.identity_kind AS identityKind,
           identity.identifier AS identifier
         FROM profiles AS profile
         JOIN profile_identities AS identity
           ON identity.profile_id = profile.profile_id AND identity.is_primary = 1
         WHERE profile.profile_id = ?`,
      )
      .get(profileId);

    if (row === undefined) {
      throw new PersistenceError('Profile projection is missing its primary identity.');
    }

    if (!isProfileStatus(row.currentStatus)) {
      throw new PersistenceError('Profile projection contains an unsupported status.');
    }

    if (row.identityKind !== 'external-id' && row.identityKind !== 'canonical-url') {
      throw new PersistenceError('Profile projection contains an unsupported identity kind.');
    }

    let identity: ProfileIdentity;

    try {
      const identityKind: ProfileIdentityKind = row.identityKind;
      const platform = SocialPlatform.create(row.platform);
      identity = ProfileIdentity.create(
        platform,
        identityKind === 'external-id'
          ? { externalId: row.identifier }
          : { canonicalUrl: row.identifier },
      );
    } catch (error) {
      throw new PersistenceError('Profile projection contains an invalid primary identity.', {
        cause: error,
      });
    }

    try {
      return Profile.create({
        id: row.profileId,
        identity,
        status: row.currentStatus,
        firstSeenAt: row.firstSeenAt,
        lastEventAt: row.lastEventAt,
      });
    } catch (error) {
      throw new PersistenceError('Profile projection contains an invalid state.', {
        cause: error,
      });
    }
  }
}
