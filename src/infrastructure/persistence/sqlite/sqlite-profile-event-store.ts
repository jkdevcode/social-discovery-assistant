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
import { ReviewStatus, type ReviewDecisionType } from '../../../domain/enums/review-status.js';
import {
  ProfileIdentity,
  type ProfileIdentityKind,
} from '../../../domain/value-objects/profile-identity.js';
import { SocialPlatform } from '../../../domain/value-objects/social-platform.js';
import { normalizeIsoTimestamp } from '../../../domain/validation/domain-validation.js';
import { PersistenceError } from '../../errors/persistence-error.js';
import { canonicalJson } from './canonical-json.js';
import {
  assertSqliteTransaction,
  runSqliteTransaction,
  SqliteTransactionScope,
} from './sqlite-transaction.js';
import {
  restorePersistedLegacyStatusEvent,
  type PersistedStatusEventEnvelope,
} from './persisted-legacy-status-event.js';

const CURRENT_EVENT_PAYLOAD_SCHEMA_VERSION = 1;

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
  readonly eventSchemaVersion: number;
  readonly payloadJson: string | null;
  readonly storedEventPlatform: string | null;
  readonly storedEventIdentityKind: string | null;
  readonly storedEventIdentifier: string | null;
  readonly primaryPlatform: string | null;
  readonly primaryIdentityKind: string | null;
  readonly primaryIdentifier: string | null;
}

interface SchemaColumn {
  readonly name: string;
}

interface ReviewTimestampRow {
  readonly occurredAt: string;
}

export class SqliteProfileEventStore implements ProfileEventStore {
  private eventIdentityColumns = false;
  private profileReviewColumns = false;

  public constructor(
    private readonly database: Database.Database,
    private readonly transactionScope?: SqliteTransactionScope,
  ) {
    this.refreshSchema();
  }

  public append(event: ProfileEvent): AppendProfileEventResult {
    assertValidProfileEvent(event);
    const payloadJson = canonicalJson(event.payload);

    try {
      this.refreshSchema();
      if (this.transactionScope !== undefined) {
        assertSqliteTransaction(this.database, this.transactionScope);

        return this.appendWithinTransaction(event, payloadJson);
      }

      return runSqliteTransaction(this.database, () =>
        this.appendWithinTransaction(event, payloadJson),
      );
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
    try {
      this.refreshSchema();
      if (this.transactionScope !== undefined) {
        assertSqliteTransaction(this.database, this.transactionScope);
      }

      const profile = this.database
        .prepare<[string, string, string], ProfileIdRow>(
          `SELECT profile_id AS profileId
           FROM profile_identities
           WHERE platform = ? AND identity_kind = ? AND identifier = ? AND is_primary = 1`,
        )
        .get(identity.platform.value, identity.kind, identity.identifier);

      return profile === undefined ? undefined : this.readSnapshot(profile.profileId);
    } catch (error) {
      if (error instanceof PersistenceError || error instanceof DomainError) {
        throw error;
      }

      throw new PersistenceError('Unable to read the profile by identity.', { cause: error });
    }
  }

  private refreshSchema(): void {
    const eventColumns = this.readTableColumns('profile_events');
    const profileColumns = this.readTableColumns('profiles');
    const eventIdentityColumnNames = ['event_platform', 'event_identity_kind', 'event_identifier'];
    const profileReviewColumnNames = ['review_status', 'review_history_state', 'existence_status'];
    const hasAnyEventIdentityColumn = eventIdentityColumnNames.some((column) =>
      eventColumns.has(column),
    );
    const hasAllEventIdentityColumns = eventIdentityColumnNames.every((column) =>
      eventColumns.has(column),
    );
    const hasAnyProfileReviewColumn = profileReviewColumnNames.some((column) =>
      profileColumns.has(column),
    );
    const hasAllProfileReviewColumns = profileReviewColumnNames.every((column) =>
      profileColumns.has(column),
    );

    if (hasAnyEventIdentityColumn !== hasAllEventIdentityColumns) {
      throw new PersistenceError('Profile event identity columns are only partially installed.');
    }

    if (hasAnyProfileReviewColumn !== hasAllProfileReviewColumns) {
      throw new PersistenceError('Profile Domain projection columns are only partially installed.');
    }

    this.eventIdentityColumns = hasAllEventIdentityColumns;
    this.profileReviewColumns = hasAllProfileReviewColumns;
  }

  private appendWithinTransaction(
    event: ProfileEvent,
    payloadJson: string,
  ): AppendProfileEventResult {
    if (this.transactionScope !== undefined) {
      assertSqliteTransaction(this.database, this.transactionScope);
    }
    const statusAfter = event.type === 'legacy.profile-event' ? (event.statusAfter ?? null) : null;
    const eventIdentitySelection = this.eventIdentityColumns
      ? `event.event_platform AS storedEventPlatform,
         event.event_identity_kind AS storedEventIdentityKind,
         event.event_identifier AS storedEventIdentifier`
      : `NULL AS storedEventPlatform,
         NULL AS storedEventIdentityKind,
         NULL AS storedEventIdentifier`;

    const existingEvent = this.database
      .prepare<[string], ExistingEventRow>(
        `SELECT
            event.profile_id AS profileId,
            event.event_type AS eventType,
            event.occurred_at AS occurredAt,
            event.status_after AS statusAfter,
            event.event_schema_version AS eventSchemaVersion,
            event.payload_json AS payloadJson,
            ${eventIdentitySelection},
            identity.platform AS primaryPlatform,
            identity.identity_kind AS primaryIdentityKind,
            identity.identifier AS primaryIdentifier
          FROM profile_events AS event
          LEFT JOIN profile_identities AS identity
            ON identity.profile_id = event.profile_id AND identity.is_primary = 1
          WHERE event.idempotency_key = ?`,
      )
      .get(event.idempotencyKey);

    if (existingEvent !== undefined) {
      if (existingEvent.eventSchemaVersion === 0 && existingEvent.payloadJson === null) {
        const historicalEnvelopeMatches =
          this.matchesEventType(existingEvent.eventType, event) &&
          existingEvent.occurredAt === event.occurredAt &&
          existingEvent.statusAfter === statusAfter &&
          this.matchesStoredOrPrimaryIdentity(existingEvent, event);

        if (historicalEnvelopeMatches) {
          throw new IdempotencyConflictError('historical-payload-unavailable');
        }

        throw new IdempotencyConflictError();
      }

      if (
        existingEvent.eventSchemaVersion !== CURRENT_EVENT_PAYLOAD_SCHEMA_VERSION ||
        existingEvent.payloadJson === null
      ) {
        throw new PersistenceError('Persisted event uses an unsupported payload schema version.');
      }

      const typedEventRequiresStoredIdentity = event.type !== 'legacy.profile-event';
      const hasStoredIdentity =
        existingEvent.storedEventPlatform !== null &&
        existingEvent.storedEventIdentityKind !== null &&
        existingEvent.storedEventIdentifier !== null;

      if (typedEventRequiresStoredIdentity && !hasStoredIdentity) {
        throw new IdempotencyConflictError();
      }

      const identityMatches = hasStoredIdentity
        ? this.matchesStoredEventIdentity(existingEvent, event)
        : this.matchesPrimaryIdentity(existingEvent, event);
      const payloadProfileId = this.eventPayloadProfileId(event);
      const sameKnownEnvelope =
        this.matchesEventType(existingEvent.eventType, event) &&
        existingEvent.occurredAt === event.occurredAt &&
        existingEvent.statusAfter === statusAfter &&
        identityMatches &&
        (payloadProfileId === undefined || payloadProfileId === existingEvent.profileId);

      if (!sameKnownEnvelope) {
        throw new IdempotencyConflictError();
      }

      let existingCanonicalPayload: string;

      try {
        existingCanonicalPayload = canonicalJson(JSON.parse(existingEvent.payloadJson) as unknown);
      } catch (error) {
        throw new PersistenceError('Persisted event payload is not valid canonical JSON.', {
          cause: error,
        });
      }

      const sameEvent = sameKnownEnvelope && existingCanonicalPayload === payloadJson;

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

    if (!this.eventIdentityColumns && event.type !== 'legacy.profile-event') {
      throw new PersistenceError(
        'Typed profile events require the persisted event-identity schema migration.',
      );
    }

    const profileId = this.resolveTargetProfileId(event);
    this.insertEvent(event, profileId, statusAfter, payloadJson);
    this.updateLegacyProjection(profileId, event);

    const snapshot = this.readSnapshot(profileId);

    return {
      inserted: true,
      profileId: snapshot.id,
      currentStatus: snapshot.status,
    };
  }

  private resolveTargetProfileId(event: ProfileEvent): string {
    const typedProfileId = this.eventPayloadProfileId(event);

    if (event.type === 'legacy.profile-event') {
      const primaryIdentityProfileId = this.findIdentityProfileId(event, true);
      const profileId = primaryIdentityProfileId ?? randomUUID();

      if (primaryIdentityProfileId === undefined) {
        this.insertProfile(profileId, event.occurredAt, 'projection-restored');
        this.insertPrimaryIdentity(profileId, event);
      }

      return profileId;
    }

    if (typedProfileId === undefined) {
      throw new PersistenceError('Typed profile event is missing its profile ID.');
    }

    const identityProfileId = this.findIdentityProfileId(event, false);

    if (event.type === 'profile.registered') {
      if (identityProfileId !== undefined) {
        if (identityProfileId !== typedProfileId) {
          throw new PersistenceError(
            'Profile registration payload ID does not match its persisted identity.',
          );
        }

        return typedProfileId;
      }

      const existingProfile = this.database
        .prepare<[string], ProfileIdRow>(
          'SELECT profile_id AS profileId FROM profiles WHERE profile_id = ?',
        )
        .get(typedProfileId);

      if (existingProfile !== undefined) {
        throw new PersistenceError(
          'Profile registration ID already exists without the event identity.',
        );
      }

      this.insertProfile(typedProfileId, event.occurredAt, 'complete');
      this.insertPrimaryIdentity(typedProfileId, event);
      return typedProfileId;
    }

    if (identityProfileId === undefined) {
      throw new PersistenceError(
        'A typed profile event cannot create a profile without a registered identity.',
      );
    }

    if (identityProfileId !== typedProfileId) {
      throw new PersistenceError(
        'Profile event payload ID does not match its event identity profile.',
      );
    }

    return identityProfileId;
  }

  private eventPayloadProfileId(event: ProfileEvent): string | undefined {
    switch (event.type) {
      case 'profile.registered':
      case 'profile.alias-recorded':
      case 'profile.observation-recorded':
      case 'review.decision-recorded':
      case 'contact.request-pending':
      case 'contact.request-cancelled':
      case 'contact.connection-established':
      case 'contact.conversation-started':
        return event.payload.profileId;
      case 'profile.association-confirmed':
        return event.payload.sourceProfileId;
      case 'legacy.profile-event':
        return undefined;
    }
  }

  private matchesEventType(storedType: string, event: ProfileEvent): boolean {
    return (
      storedType === event.type ||
      (event.type === 'legacy.profile-event' && storedType === event.payload.legacyType)
    );
  }

  private matchesStoredOrPrimaryIdentity(row: ExistingEventRow, event: ProfileEvent): boolean {
    const storedValues = [
      row.storedEventPlatform,
      row.storedEventIdentityKind,
      row.storedEventIdentifier,
    ];
    const hasAnyStoredIdentity = storedValues.some((value) => value !== null);
    const hasCompleteStoredIdentity = storedValues.every((value) => value !== null);

    if (hasAnyStoredIdentity && !hasCompleteStoredIdentity) {
      return false;
    }

    return hasCompleteStoredIdentity
      ? this.matchesStoredEventIdentity(row, event)
      : this.matchesPrimaryIdentity(row, event);
  }

  private matchesStoredEventIdentity(row: ExistingEventRow, event: ProfileEvent): boolean {
    return (
      row.storedEventPlatform === event.identity.platform.value &&
      row.storedEventIdentityKind === event.identity.kind &&
      row.storedEventIdentifier === event.identity.identifier
    );
  }

  /**
   * Compatibility fallback only for rows whose event identity was not stored.
   * It compares against the current primary identity; it does not backfill or
   * claim that the primary identity is the historical event identity.
   */
  private matchesPrimaryIdentity(row: ExistingEventRow, event: ProfileEvent): boolean {
    return (
      row.primaryPlatform === event.identity.platform.value &&
      row.primaryIdentityKind === event.identity.kind &&
      row.primaryIdentifier === event.identity.identifier
    );
  }

  private findIdentityProfileId(event: ProfileEvent, primaryOnly: boolean): string | undefined {
    const primaryClause = primaryOnly ? ' AND is_primary = 1' : '';
    const row = this.database
      .prepare<[string, string, string], ProfileIdRow>(
        `SELECT profile_id AS profileId
         FROM profile_identities
         WHERE platform = ? AND identity_kind = ? AND identifier = ?${primaryClause}`,
      )
      .get(event.identity.platform.value, event.identity.kind, event.identity.identifier);

    return row?.profileId;
  }

  private insertProfile(
    profileId: string,
    occurredAt: string,
    historyState: 'complete' | 'incomplete' | 'projection-restored',
  ): void {
    if (this.profileReviewColumns) {
      this.database
        .prepare(
          `INSERT INTO profiles
             (
               profile_id,
               current_status,
               first_seen_at,
               last_event_at,
               review_status,
               review_history_state,
               existence_status
             )
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          profileId,
          ProfileStatus.Unreviewed,
          occurredAt,
          occurredAt,
          'pending-review',
          historyState,
          'active',
        );
      return;
    }

    this.database
      .prepare(
        `INSERT INTO profiles
           (profile_id, current_status, first_seen_at, last_event_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(profileId, ProfileStatus.Unreviewed, occurredAt, occurredAt);
  }

  private insertPrimaryIdentity(profileId: string, event: ProfileEvent): void {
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

  private insertEvent(
    event: ProfileEvent,
    profileId: string,
    statusAfter: ProfileStatus | null,
    payloadJson: string,
  ): void {
    const eventId = randomUUID();

    if (this.eventIdentityColumns) {
      this.database
        .prepare(
          `INSERT INTO profile_events
             (
               event_id,
               profile_id,
               idempotency_key,
               event_type,
               occurred_at,
               status_after,
               event_schema_version,
               payload_json,
               event_platform,
               event_identity_kind,
               event_identifier
             )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          eventId,
          profileId,
          event.idempotencyKey,
          event.type,
          event.occurredAt,
          statusAfter,
          CURRENT_EVENT_PAYLOAD_SCHEMA_VERSION,
          payloadJson,
          event.identity.platform.value,
          event.identity.kind,
          event.identity.identifier,
        );
      return;
    }

    this.database
      .prepare(
        `INSERT INTO profile_events
           (
             event_id,
             profile_id,
             idempotency_key,
             event_type,
             occurred_at,
             status_after,
             event_schema_version,
             payload_json
           )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        eventId,
        profileId,
        event.idempotencyKey,
        event.type,
        event.occurredAt,
        statusAfter,
        CURRENT_EVENT_PAYLOAD_SCHEMA_VERSION,
        payloadJson,
      );
  }

  private updateLegacyProjection(profileId: string, event: ProfileEvent): void {
    if (
      event.type !== 'legacy.profile-event' ||
      event.statusAfter === undefined ||
      !this.isAuthoritativeLegacyStatus(profileId, event)
    ) {
      this.updateEventBounds(profileId, event.occurredAt);
      return;
    }

    const reviewStatus = legacyReviewStatus(event.statusAfter);
    const reviewProjection = this.profileReviewColumns
      ? `,
             review_status = CASE
               WHEN review_status = @doNotContact
                 AND @reviewStatus <> @doNotContact
               THEN review_status
               ELSE @reviewStatus
             END,
             review_history_state = 'incomplete'`
      : '';

    const parameters = this.profileReviewColumns
      ? {
          profileId,
          occurredAt: event.occurredAt,
          statusAfter: event.statusAfter,
          reviewStatus,
          doNotContact: ReviewStatus.DoNotContact,
        }
      : {
          profileId,
          occurredAt: event.occurredAt,
          statusAfter: event.statusAfter,
        };

    this.database
      .prepare(
        `UPDATE profiles
         SET first_seen_at = MIN(first_seen_at, @occurredAt),
             last_event_at = MAX(last_event_at, @occurredAt),
             current_status = @statusAfter
             ${reviewProjection}
         WHERE profile_id = @profileId`,
      )
      .run(parameters);
  }

  private updateEventBounds(profileId: string, occurredAt: string): void {
    this.database
      .prepare(
        `UPDATE profiles
         SET first_seen_at = MIN(first_seen_at, @occurredAt),
             last_event_at = MAX(last_event_at, @occurredAt)
         WHERE profile_id = @profileId`,
      )
      .run({ profileId, occurredAt });
  }

  /**
   * Legacy status is only applied when this event is the latest status-bearing
   * legacy event and is strictly newer than every persisted typed review fact.
   * A tie, malformed historical timestamp, or opaque review event leaves the
   * status projection untouched; the repository will then fail closed if it
   * cannot establish the current review authority.
   */
  private isAuthoritativeLegacyStatus(
    profileId: string,
    event: Extract<ProfileEvent, { readonly type: 'legacy.profile-event' }>,
  ): boolean {
    const statusRows = this.database
      .prepare<[string], PersistedStatusEventEnvelope>(
        `SELECT
           event_id AS eventId,
           idempotency_key AS idempotencyKey,
           event_type AS eventType,
           occurred_at AS occurredAt,
           status_after AS statusAfter,
           event_schema_version AS eventSchemaVersion,
           payload_json AS payloadJson
         FROM profile_events
         WHERE profile_id = ?
           AND status_after IS NOT NULL
         ORDER BY occurred_at DESC, idempotency_key DESC`,
      )
      .all(profileId);
    const latestStatus = statusRows[0];
    const legacyRows = statusRows.map(restorePersistedLegacyStatusEvent);

    if (
      latestStatus === undefined ||
      latestStatus.idempotencyKey !== event.idempotencyKey ||
      legacyRows.some((row) => row === undefined)
    ) {
      return false;
    }

    const latestLegacy = legacyRows[0];

    if (
      latestLegacy === undefined ||
      latestLegacy.occurredAt !== event.occurredAt ||
      latestLegacy.statusAfter !== event.statusAfter
    ) {
      return false;
    }

    if (!this.profileReviewColumns) {
      return true;
    }

    const tableReviewTimes = this.database
      .prepare<[string], ReviewTimestampRow>(
        `SELECT decided_at AS occurredAt
         FROM review_decisions
         WHERE profile_id = ?`,
      )
      .all(profileId);
    const eventReviewTimes = this.database
      .prepare<[string], ReviewTimestampRow>(
        `SELECT occurred_at AS occurredAt
         FROM profile_events
         WHERE profile_id = ?
           AND event_type = 'review.decision-recorded'`,
      )
      .all(profileId);
    const reviewTimes = [...tableReviewTimes, ...eventReviewTimes];

    if (reviewTimes.some((row) => normalizeIsoTimestamp(row.occurredAt) !== row.occurredAt)) {
      return false;
    }

    return reviewTimes.every((row) => event.occurredAt > row.occurredAt);
  }

  private readTableColumns(table: 'profile_events' | 'profiles'): ReadonlySet<string> {
    const columns = this.database.prepare<[], SchemaColumn>(`PRAGMA table_info(${table})`).all();
    return new Set(columns.map((column) => column.name));
  }

  private readSnapshot(profileId: string): Profile {
    const reviewStatusSelection = this.profileReviewColumns
      ? 'profile.review_status AS reviewStatus'
      : 'NULL AS reviewStatus';
    const row = this.database
      .prepare<[string], ProfileRow>(
        `SELECT
           profile.profile_id AS profileId,
           profile.current_status AS currentStatus,
           profile.first_seen_at AS firstSeenAt,
            profile.last_event_at AS lastEventAt,
            identity.platform AS platform,
            identity.identity_kind AS identityKind,
            identity.identifier AS identifier,
            ${reviewStatusSelection}
          FROM profiles AS profile
         JOIN profile_identities AS identity
           ON identity.profile_id = profile.profile_id AND identity.is_primary = 1
          WHERE profile.profile_id = ?`,
      )
      .get(profileId) as (ProfileRow & { readonly reviewStatus: string | null }) | undefined;

    if (row === undefined) {
      throw new PersistenceError('Profile projection is missing its primary identity.');
    }

    if (!isProfileStatus(row.currentStatus)) {
      throw new PersistenceError('Profile projection contains an unsupported status.');
    }

    if (
      row.reviewStatus !== null &&
      row.reviewStatus !== 'pending-review' &&
      row.reviewStatus !== 'approved' &&
      row.reviewStatus !== 'rejected' &&
      row.reviewStatus !== 'do-not-contact'
    ) {
      throw new PersistenceError('Profile projection contains an unsupported review status.');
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
        ...(row.reviewStatus === null ? {} : { reviewStatus: row.reviewStatus }),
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

function legacyReviewStatus(status: ProfileStatus): ReviewDecisionType {
  switch (status) {
    case ProfileStatus.Unreviewed:
      return ReviewStatus.PendingReview;
    case ProfileStatus.Accepted:
    case ProfileStatus.Contacted:
      return ReviewStatus.Approved;
    case ProfileStatus.Dismissed:
      return ReviewStatus.Rejected;
    case ProfileStatus.DoNotContact:
      return ReviewStatus.DoNotContact;
  }
}
