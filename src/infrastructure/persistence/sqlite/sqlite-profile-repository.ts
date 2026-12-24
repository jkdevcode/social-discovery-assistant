import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type {
  ProfileLookupResult,
  ProfileSnapshot,
  ReviewHistoryProvenance,
} from '../../../application/dto/profile-snapshot.js';
import { ApplicationError } from '../../../application/errors/application-error.js';
import type { ProfileRepository } from '../../../application/ports/profile-repository.js';
import { Profile } from '../../../domain/entities/profile.js';
import { ProfileReview } from '../../../domain/entities/profile-review.js';
import { ReviewDecision } from '../../../domain/entities/review-decision.js';
import { DomainError } from '../../../domain/errors/domain-error.js';
import { DoNotContactPolicy } from '../../../domain/services/do-not-contact-policy.js';
import type { ProfileAliasType } from '../../../domain/enums/profile-alias-type.js';
import type { ProfileExistenceStatus } from '../../../domain/enums/profile-existence-status.js';
import {
  ProfileStatus,
  type ProfileStatus as ProfileStatusValue,
} from '../../../domain/enums/profile-status.js';
import type { ReviewDecisionProvenance } from '../../../domain/enums/review-decision-provenance.js';
import { ReviewReasonCode } from '../../../domain/enums/review-reason-code.js';
import { ReviewStatus, type ReviewDecisionType } from '../../../domain/enums/review-status.js';
import { PersistenceError } from '../../errors/persistence-error.js';
import { ProfileAlias } from '../../../domain/value-objects/profile-alias.js';
import {
  ProfileIdentity,
  type ProfileIdentityKind,
} from '../../../domain/value-objects/profile-identity.js';
import { SocialPlatform } from '../../../domain/value-objects/social-platform.js';
import { normalizeIsoTimestamp } from '../../../domain/validation/domain-validation.js';
import { assertSqliteTransaction, SqliteTransactionScope } from './sqlite-transaction.js';
import {
  restorePersistedLegacyStatusEvent,
  type PersistedLegacyStatusEvent,
  type PersistedStatusEventEnvelope,
} from './persisted-legacy-status-event.js';

interface ProfileProjectionRow {
  readonly profileId: string;
  readonly currentStatus: string;
  readonly reviewStatus: string;
  readonly reviewHistoryState: string;
  readonly existenceStatus: string;
  readonly firstSeenAt: string;
  readonly lastEventAt: string;
  readonly platform: string | null;
  readonly identityKind: string | null;
  readonly identifier: string | null;
}

interface AliasRow {
  readonly aliasId: string;
  readonly aliasPlatform: string | null;
  readonly aliasType: string | null;
  readonly alias: string;
  readonly source: string;
  readonly createdAt: string;
}

interface ReviewDecisionRow {
  readonly decisionId: string;
  readonly profileId: string;
  readonly decision: string;
  readonly reasonCode: string;
  readonly note: string | null;
  readonly decidedBy: string;
  readonly decidedAt: string;
  readonly provenance: string;
  readonly decisionOrder: number;
}

interface ReviewDecisionEventRow {
  readonly eventId: string;
  readonly profileId: string;
  readonly eventType: string;
  readonly occurredAt: string;
  readonly statusAfter: string | null;
  readonly eventSchemaVersion: number;
  readonly payloadJson: string | null;
  readonly eventPlatform: string | null;
  readonly eventIdentityKind: string | null;
  readonly eventIdentifier: string | null;
}

interface StatusAfterEventRow extends PersistedStatusEventEnvelope {
  readonly profileId: string;
}

interface EventSchemaColumn {
  readonly name: string;
}

interface ProfileIdRow {
  readonly profileId: string;
}

interface FoundRow {
  readonly found: number;
}

interface EventTimeRow {
  readonly eventId: string;
  readonly occurredAt: string;
}

interface BaseProfile {
  readonly profile: Profile;
  readonly reviewHistoryState: string;
}

interface PersistedReviewDecisionFact {
  readonly decision: ReviewDecision;
  /** Undefined means the event is the only verified persistence source. */
  readonly tableOrder: number | undefined;
  readonly eventIds: readonly string[];
}

interface ReviewDecisionFacts {
  readonly facts: readonly PersistedReviewDecisionFact[];
  readonly unavailableEventCount: number;
  readonly opaqueEventTimes: readonly (string | undefined)[];
  readonly legacyStatusEvents: readonly PersistedLegacyStatusEvent[];
  readonly latestLegacyStatus: PersistedLegacyStatusEvent | undefined;
}

type ReviewProjectionFact =
  | {
      readonly kind: 'typed';
      readonly occurredAt: string;
      readonly decision: ReviewDecision;
      readonly tableOrder: number | undefined;
    }
  | {
      readonly kind: 'legacy';
      readonly occurredAt: string;
      readonly statusAfter: ProfileStatusValue;
      readonly idempotencyKey: string;
      readonly projectionRank: number;
    };

interface MutableReviewDecisionFact {
  readonly decision: ReviewDecision;
  readonly tableOrder: number | undefined;
  readonly eventIds: string[];
}

class UnrestorableProfileDataError extends Error {}

export class SqliteProfileRepository implements ProfileRepository {
  private readonly eventIdentityColumns: boolean;
  private readonly snapshotsReadHere = new WeakSet<ProfileSnapshot>();
  private readonly eventIdsAtSnapshot = new WeakMap<ProfileSnapshot, ReadonlySet<string>>();
  private readonly reviewFactsAtSnapshot = new WeakMap<
    ProfileSnapshot,
    readonly PersistedReviewDecisionFact[]
  >();
  private readonly unavailableReviewEventsAtSnapshot = new WeakMap<ProfileSnapshot, number>();

  public constructor(
    private readonly database: Database.Database,
    private readonly transactionScope: SqliteTransactionScope,
  ) {
    const columns = this.database
      .prepare<[], EventSchemaColumn>('PRAGMA table_info(profile_events)')
      .all();
    const names = new Set(columns.map((column) => column.name));
    const identityColumnNames = ['event_platform', 'event_identity_kind', 'event_identifier'];
    const hasAnyIdentityColumn = identityColumnNames.some((name) => names.has(name));
    const hasAllIdentityColumns = identityColumnNames.every((name) => names.has(name));

    if (hasAnyIdentityColumn !== hasAllIdentityColumns) {
      throw new PersistenceError('Profile event identity columns are only partially installed.');
    }

    this.eventIdentityColumns = hasAllIdentityColumns;
  }

  public findById(profileId: string): ProfileLookupResult {
    assertSqliteTransaction(this.database, this.transactionScope);

    let row: ProfileProjectionRow | undefined;

    try {
      row = this.readProjectionRow(profileId);
    } catch (error) {
      throw new PersistenceError('Unable to read the profile projection.', { cause: error });
    }

    if (row === undefined) {
      return { kind: 'not-found' };
    }

    let snapshot: ProfileSnapshot | undefined;

    try {
      snapshot = this.restoreSnapshot(row);
    } catch (error) {
      if (
        error instanceof PersistenceError ||
        error instanceof DomainError ||
        error instanceof ApplicationError
      ) {
        throw error;
      }

      throw new PersistenceError('Unable to restore the profile snapshot.', { cause: error });
    }

    if (snapshot === undefined) {
      return { kind: 'state-unavailable' };
    }

    let events: readonly EventTimeRow[];

    try {
      events = this.readEventTimes(profileId);
    } catch (error) {
      throw new PersistenceError('Unable to read profile event timestamps.', { cause: error });
    }

    this.snapshotsReadHere.add(snapshot);
    this.eventIdsAtSnapshot.set(snapshot, new Set(events.map((event) => event.eventId)));
    return { kind: 'found', snapshot };
  }

  public findByIdentity(identity: ProfileIdentity): ProfileLookupResult {
    assertSqliteTransaction(this.database, this.transactionScope);

    if (!(identity instanceof ProfileIdentity)) {
      return { kind: 'state-unavailable' };
    }

    let row: ProfileIdRow | undefined;

    try {
      row = this.database
        .prepare<[string, string, string], ProfileIdRow>(
          `SELECT profile_id AS profileId
           FROM profile_identities
           WHERE platform = ? AND identity_kind = ? AND identifier = ?`,
        )
        .get(identity.platform.value, identity.kind, identity.identifier);
    } catch (error) {
      throw new PersistenceError('Unable to resolve the profile identity.', { cause: error });
    }

    return row === undefined ? { kind: 'not-found' } : this.findById(row.profileId);
  }

  public update(expected: ProfileSnapshot, next: Profile): 'updated' | 'conflict' {
    assertSqliteTransaction(this.database, this.transactionScope);

    try {
      return this.updateWithinTransaction(expected, next);
    } catch (error) {
      if (
        error instanceof PersistenceError ||
        error instanceof DomainError ||
        error instanceof ApplicationError
      ) {
        throw error;
      }

      throw new PersistenceError('Unable to update the profile projection.', { cause: error });
    }
  }

  private updateWithinTransaction(
    expected: ProfileSnapshot,
    next: Profile,
  ): 'updated' | 'conflict' {
    if (
      !(expected instanceof Object) ||
      !this.snapshotsReadHere.has(expected) ||
      !(next instanceof Profile) ||
      next.id !== expected.profile.id ||
      !next.identity.equals(expected.profile.identity)
    ) {
      return 'conflict';
    }

    const current = this.readBaseProfile(expected.profile.id);
    const knownEventIds = this.eventIdsAtSnapshot.get(expected);
    const knownReviewFacts = this.reviewFactsAtSnapshot.get(expected);
    const knownUnavailableReviewEvents = this.unavailableReviewEventsAtSnapshot.get(expected);

    if (
      current === undefined ||
      knownEventIds === undefined ||
      knownReviewFacts === undefined ||
      knownUnavailableReviewEvents === undefined ||
      !sameProfileProjection(current.profile, expected.profile, false) ||
      !this.hasExpectedEventTimes(expected.profile, current.profile, knownEventIds) ||
      !next.review.isContinuationOf(expected.profile.review)
    ) {
      return 'conflict';
    }

    const actualReviewFacts = this.readReviewDecisionFacts(expected.profile.id);
    const appendedDecision = this.getAppendedDecision(expected.profile, next);

    if (appendedDecision === 'invalid') {
      return 'conflict';
    }

    if (
      !sameReviewDecisionFacts(
        knownReviewFacts,
        actualReviewFacts.facts,
        knownUnavailableReviewEvents,
        actualReviewFacts.unavailableEventCount,
        appendedDecision,
      )
    ) {
      return 'conflict';
    }

    if (
      (expected.reviewHistory.kind === 'complete' &&
        !hasContiguousDecisionOrder(
          actualReviewFacts.facts.filter((fact) => fact.tableOrder !== undefined),
        )) ||
      !this.hasExpectedHistoryMarker(expected, current.reviewHistoryState)
    ) {
      return 'conflict';
    }

    const aliasChanges = this.getAliasAdditions(expected.profile, next);

    if (aliasChanges === undefined) {
      return 'conflict';
    }

    if (appendedDecision !== undefined && appendedDecision.decision !== next.reviewStatus) {
      return 'conflict';
    }

    if (
      next.reviewStatus !== next.review.currentStatus ||
      (appendedDecision === undefined && next.reviewStatus !== expected.profile.reviewStatus)
    ) {
      return 'conflict';
    }

    const nextHistoryState =
      expected.reviewHistory.kind === 'projection-restored' && appendedDecision !== undefined
        ? 'incomplete'
        : expected.reviewHistory.kind;
    const update = this.database
      .prepare(
        `UPDATE profiles
         SET current_status = ?,
             review_status = ?,
             review_history_state = ?,
             existence_status = ?,
             first_seen_at = ?,
             last_event_at = ?
         WHERE profile_id = ?
           AND current_status = ?
           AND review_status = ?
           AND review_history_state = ?
           AND existence_status = ?
           AND first_seen_at = ?
           AND last_event_at = ?`,
      )
      .run(
        next.status,
        next.reviewStatus,
        nextHistoryState,
        next.existenceStatus,
        current.profile.firstSeenAt,
        current.profile.lastEventAt,
        next.id,
        expected.profile.status,
        expected.profile.reviewStatus,
        current.reviewHistoryState,
        expected.profile.existenceStatus,
        current.profile.firstSeenAt,
        current.profile.lastEventAt,
      );

    if (update.changes !== 1) {
      return 'conflict';
    }

    for (const alias of aliasChanges) {
      this.database
        .prepare(
          `INSERT INTO profile_aliases
             (alias_id, profile_id, alias_platform, alias_type, alias, source, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomAliasId(),
          next.id,
          alias.platform.value,
          alias.type,
          alias.value,
          alias.source,
          alias.recordedAt,
        );
    }

    return 'updated';
  }

  private readProjectionRow(profileId: string): ProfileProjectionRow | undefined {
    return this.database
      .prepare<[string], ProfileProjectionRow>(
        `SELECT
           profile.profile_id AS profileId,
           profile.current_status AS currentStatus,
           profile.review_status AS reviewStatus,
           profile.review_history_state AS reviewHistoryState,
           profile.existence_status AS existenceStatus,
           profile.first_seen_at AS firstSeenAt,
           profile.last_event_at AS lastEventAt,
           identity.platform AS platform,
           identity.identity_kind AS identityKind,
           identity.identifier AS identifier
         FROM profiles AS profile
         LEFT JOIN profile_identities AS identity
           ON identity.profile_id = profile.profile_id AND identity.is_primary = 1
         WHERE profile.profile_id = ?`,
      )
      .get(profileId);
  }

  private restoreSnapshot(row: ProfileProjectionRow): ProfileSnapshot | undefined {
    try {
      const baseProfile = this.restoreBaseProfile(row);
      const reviewFacts = this.readReviewDecisionFacts(row.profileId);
      const decisions = reviewFacts.facts;

      if (!this.hasVerifiableCurrentReviewProjection(row, reviewFacts)) {
        return undefined;
      }

      let reviewHistory: ReviewHistoryProvenance;
      let review: ProfileReview;

      if (row.reviewHistoryState === 'complete') {
        const tableDecisions = decisions
          .filter((fact) => fact.tableOrder !== undefined)
          .sort((left, right) => (left.tableOrder as number) - (right.tableOrder as number));

        if (
          reviewFacts.unavailableEventCount !== 0 ||
          tableDecisions.length !== decisions.length ||
          !hasContiguousDecisionOrder(tableDecisions) ||
          reviewFacts.legacyStatusEvents.length !== 0
        ) {
          return undefined;
        }

        review = ProfileReview.fromHistory(
          row.profileId,
          tableDecisions.map((fact) => fact.decision),
        );

        if (review.currentStatus !== baseProfile.reviewStatus) {
          return undefined;
        }

        reviewHistory = { kind: 'complete' };
      } else if (row.reviewHistoryState === 'incomplete') {
        review = ProfileReview.restoreProjection(row.profileId, baseProfile.reviewStatus);
        reviewHistory = {
          kind: 'incomplete',
          availableDecisions: Object.freeze(decisions.map((fact) => fact.decision)),
        };
      } else if (row.reviewHistoryState === 'projection-restored') {
        if (
          decisions.length !== 0 ||
          reviewFacts.unavailableEventCount !== 0 ||
          reviewFacts.latestLegacyStatus !== undefined
        ) {
          return undefined;
        }

        review = ProfileReview.restoreProjection(row.profileId, baseProfile.reviewStatus);
        reviewHistory = { kind: 'projection-restored' };
      } else {
        return undefined;
      }

      const profile = Profile.create({
        id: row.profileId,
        identity: baseProfile.identity,
        status: baseProfile.status,
        reviewStatus: baseProfile.reviewStatus,
        review,
        existenceStatus: baseProfile.existenceStatus,
        aliases: baseProfile.aliases,
        firstSeenAt: row.firstSeenAt,
        lastEventAt: row.lastEventAt,
      });

      const snapshot = Object.freeze({ profile, reviewHistory });
      this.reviewFactsAtSnapshot.set(snapshot, reviewFacts.facts);
      this.unavailableReviewEventsAtSnapshot.set(snapshot, reviewFacts.unavailableEventCount);
      return snapshot;
    } catch (error) {
      if (error instanceof UnrestorableProfileDataError || error instanceof DomainError) {
        return undefined;
      }

      throw error;
    }
  }

  private restoreBaseProfile(row: ProfileProjectionRow): Profile {
    if (
      row.platform === null ||
      row.identityKind === null ||
      row.identifier === null ||
      (row.identityKind !== 'external-id' && row.identityKind !== 'canonical-url')
    ) {
      throw new UnrestorableProfileDataError(
        'Profile projection is missing a valid primary identity.',
      );
    }

    const identityKind: ProfileIdentityKind = row.identityKind;
    const platform = SocialPlatform.create(row.platform);
    const identity = ProfileIdentity.create(
      platform,
      identityKind === 'external-id'
        ? { externalId: row.identifier }
        : { canonicalUrl: row.identifier },
    );
    let aliasRows: readonly AliasRow[];

    try {
      aliasRows = this.database
        .prepare<[string], AliasRow>(
          `SELECT
             alias_id AS aliasId,
             alias_platform AS aliasPlatform,
             alias_type AS aliasType,
             alias,
             source,
             created_at AS createdAt
           FROM profile_aliases
           WHERE profile_id = ?
           ORDER BY created_at, alias_id`,
        )
        .all(row.profileId);
    } catch (error) {
      throw new PersistenceError('Unable to read profile aliases.', { cause: error });
    }

    const aliases = aliasRows.map((aliasRow) => {
      if (aliasRow.aliasPlatform === null || aliasRow.aliasType === null) {
        throw new UnrestorableProfileDataError(
          'A legacy alias has no faithful Domain type or platform.',
        );
      }

      return ProfileAlias.create(SocialPlatform.create(aliasRow.aliasPlatform), {
        type: aliasRow.aliasType as ProfileAliasType,
        value: aliasRow.alias,
        source: aliasRow.source,
        recordedAt: aliasRow.createdAt,
      });
    });
    const review = ProfileReview.restoreProjection(
      row.profileId,
      row.reviewStatus as ReviewDecisionType,
    );

    return Profile.create({
      id: row.profileId,
      identity,
      status: row.currentStatus as ProfileStatusValue,
      reviewStatus: row.reviewStatus as ReviewDecisionType,
      review,
      existenceStatus: row.existenceStatus as ProfileExistenceStatus,
      aliases,
      firstSeenAt: row.firstSeenAt,
      lastEventAt: row.lastEventAt,
    });
  }

  private readBaseProfile(profileId: string): BaseProfile | undefined {
    const row = this.readProjectionRow(profileId);

    if (row === undefined) {
      return undefined;
    }

    try {
      return {
        profile: this.restoreBaseProfile(row),
        reviewHistoryState: row.reviewHistoryState,
      };
    } catch (error) {
      if (error instanceof PersistenceError) {
        throw error;
      }

      throw new PersistenceError('Persisted profile projection cannot be restored.', {
        cause: error,
      });
    }
  }

  private readReviewDecisionFacts(profileId: string): ReviewDecisionFacts {
    let rows: readonly ReviewDecisionRow[];
    let eventRows: readonly ReviewDecisionEventRow[];
    let statusAfterRows: readonly StatusAfterEventRow[];
    const eventIdentitySelection = this.eventIdentityColumns
      ? `event.event_platform AS eventPlatform,
         event.event_identity_kind AS eventIdentityKind,
         event.event_identifier AS eventIdentifier`
      : `NULL AS eventPlatform,
         NULL AS eventIdentityKind,
         NULL AS eventIdentifier`;

    try {
      rows = this.database
        .prepare<[string], ReviewDecisionRow>(
          `SELECT
             decision_id AS decisionId,
             profile_id AS profileId,
             decision,
             reason_code AS reasonCode,
             note,
             decided_by AS decidedBy,
             decided_at AS decidedAt,
             provenance,
             decision_order AS decisionOrder
           FROM review_decisions
           WHERE profile_id = ?
           ORDER BY decision_order`,
        )
        .all(profileId);
      eventRows = this.database
        .prepare<[string], ReviewDecisionEventRow>(
          `SELECT
             event.event_id AS eventId,
             event.profile_id AS profileId,
             event.event_type AS eventType,
             event.occurred_at AS occurredAt,
             event.status_after AS statusAfter,
             event.event_schema_version AS eventSchemaVersion,
             event.payload_json AS payloadJson,
             ${eventIdentitySelection}
           FROM profile_events AS event
           WHERE event.profile_id = ?
             AND event.event_type = 'review.decision-recorded'
           ORDER BY event.occurred_at, event.event_id`,
        )
        .all(profileId);
      statusAfterRows = this.database
        .prepare<[string], StatusAfterEventRow>(
          `SELECT
             event.event_id AS eventId,
             event.idempotency_key AS idempotencyKey,
             event.event_type AS eventType,
             event.occurred_at AS occurredAt,
             event.status_after AS statusAfter,
             event.event_schema_version AS eventSchemaVersion,
             event.payload_json AS payloadJson,
             event.profile_id AS profileId
           FROM profile_events AS event
           WHERE event.profile_id = ?
             AND event.status_after IS NOT NULL
           ORDER BY event.occurred_at DESC, event.idempotency_key DESC`,
        )
        .all(profileId);
    } catch (error) {
      throw new PersistenceError('Unable to read review decision history.', { cause: error });
    }

    const facts = new Map<string, MutableReviewDecisionFact>();

    for (const row of rows) {
      const decision = restoreDecision(row);
      facts.set(decision.id, {
        decision,
        tableOrder: row.decisionOrder,
        eventIds: [],
      });
    }

    const unavailableEventIds = new Set<string>();
    const opaqueEventTimesById = new Map<string, string | undefined>();

    for (const row of eventRows) {
      const decision = this.restoreReviewDecisionEvent(row);

      if (decision === undefined) {
        unavailableEventIds.add(row.eventId);
        opaqueEventTimesById.set(row.eventId, normalizeIsoTimestamp(row.occurredAt));
        continue;
      }

      const existing = facts.get(decision.id);

      if (existing !== undefined) {
        if (!existing.decision.equals(decision)) {
          unavailableEventIds.add(row.eventId);
          opaqueEventTimesById.set(row.eventId, normalizeIsoTimestamp(row.occurredAt));
          continue;
        }

        existing.eventIds.push(row.eventId);
        continue;
      }

      facts.set(decision.id, {
        decision,
        tableOrder: undefined,
        eventIds: [row.eventId],
      });
    }

    const legacyStatusEvents: PersistedLegacyStatusEvent[] = [];

    for (const row of statusAfterRows) {
      const legacyStatusEvent = restorePersistedLegacyStatusEvent(row);

      if (legacyStatusEvent === undefined) {
        unavailableEventIds.add(row.eventId);
        opaqueEventTimesById.set(row.eventId, normalizeIsoTimestamp(row.occurredAt));
        continue;
      }

      legacyStatusEvents.push(legacyStatusEvent);
    }

    return {
      facts: Object.freeze(
        [...facts.values()].map((fact) =>
          Object.freeze({
            decision: fact.decision,
            tableOrder: fact.tableOrder,
            eventIds: Object.freeze([...fact.eventIds]),
          }),
        ),
      ),
      unavailableEventCount: unavailableEventIds.size,
      opaqueEventTimes: Object.freeze([...opaqueEventTimesById.values()]),
      legacyStatusEvents: Object.freeze(legacyStatusEvents),
      latestLegacyStatus: legacyStatusEvents[0],
    };
  }

  private hasVerifiableCurrentReviewProjection(
    row: ProfileProjectionRow,
    reviewFacts: ReviewDecisionFacts,
  ): boolean {
    const tableFacts = reviewFacts.facts
      .filter(
        (fact): fact is PersistedReviewDecisionFact & { readonly tableOrder: number } =>
          fact.tableOrder !== undefined,
      )
      .sort((left, right) => left.tableOrder - right.tableOrder);

    for (let index = 1; index < tableFacts.length; index += 1) {
      const previous = tableFacts[index - 1];
      const current = tableFacts[index];

      if (
        previous === undefined ||
        current === undefined ||
        Date.parse(current.decision.decidedAt) < Date.parse(previous.decision.decidedAt)
      ) {
        return false;
      }
    }

    const projectionFacts: ReviewProjectionFact[] = reviewFacts.facts.map((fact) => ({
      kind: 'typed',
      occurredAt: fact.decision.decidedAt,
      decision: fact.decision,
      tableOrder: fact.tableOrder,
    }));

    for (const [projectionRank, legacyEvent] of reviewFacts.legacyStatusEvents.entries()) {
      const reviewStatus = legacyReviewStatus(legacyEvent.statusAfter);
      const occurredAt = normalizeIsoTimestamp(legacyEvent.occurredAt);

      if (
        reviewStatus === undefined ||
        occurredAt === undefined ||
        occurredAt !== legacyEvent.occurredAt
      ) {
        return false;
      }

      projectionFacts.push({
        kind: 'legacy',
        occurredAt,
        statusAfter: legacyEvent.statusAfter as ProfileStatusValue,
        idempotencyKey: legacyEvent.idempotencyKey,
        projectionRank,
      });
    }

    if (projectionFacts.length === 0) {
      return reviewFacts.opaqueEventTimes.length === 0;
    }

    const maximumTime = Math.max(...projectionFacts.map((fact) => Date.parse(fact.occurredAt)));
    const latestFacts = projectionFacts.filter(
      (fact) => Date.parse(fact.occurredAt) === maximumTime,
    );
    const latestTypedFacts = latestFacts.filter(
      (fact): fact is Extract<ReviewProjectionFact, { readonly kind: 'typed' }> =>
        fact.kind === 'typed',
    );
    const latestLegacyFacts = latestFacts.filter(
      (fact): fact is Extract<ReviewProjectionFact, { readonly kind: 'legacy' }> =>
        fact.kind === 'legacy',
    );

    if (latestTypedFacts.length > 0 && latestLegacyFacts.length > 0) {
      return false;
    }

    let latestFact: ReviewProjectionFact;

    if (latestTypedFacts.length > 1) {
      if (latestTypedFacts.some((fact) => fact.tableOrder === undefined)) {
        return false;
      }

      latestTypedFacts.sort(
        (left, right) => (left.tableOrder as number) - (right.tableOrder as number),
      );
      latestFact = latestTypedFacts.at(-1) as ReviewProjectionFact;
    } else if (latestTypedFacts.length === 1) {
      latestFact = latestTypedFacts[0] as ReviewProjectionFact;
    } else {
      latestLegacyFacts.sort((left, right) => left.projectionRank - right.projectionRank);
      latestFact = latestLegacyFacts[0] as ReviewProjectionFact;
    }

    if (row.reviewStatus !== ReviewStatus.DoNotContact) {
      for (const opaqueOccurredAt of reviewFacts.opaqueEventTimes) {
        if (
          opaqueOccurredAt === undefined ||
          !this.hasUnambiguousRemovalAfter(reviewFacts.facts, opaqueOccurredAt)
        ) {
          return false;
        }
      }
    }

    const dncFacts = projectionFacts.filter(
      (fact) =>
        (fact.kind === 'typed' && fact.decision.decision === ReviewStatus.DoNotContact) ||
        (fact.kind === 'legacy' && fact.statusAfter === 'do-not-contact'),
    );
    const removalFacts = projectionFacts.filter(
      (fact) => fact.kind === 'typed' && DoNotContactPolicy.isValidRemovalDecision(fact.decision),
    );
    const latestDncTime =
      dncFacts.length === 0
        ? undefined
        : Math.max(...dncFacts.map((fact) => Date.parse(fact.occurredAt)));
    const latestRemovalTime =
      removalFacts.length === 0
        ? undefined
        : Math.max(...removalFacts.map((fact) => Date.parse(fact.occurredAt)));
    let dncActive = row.reviewStatus === ReviewStatus.DoNotContact;

    if (latestDncTime !== undefined && latestRemovalTime !== undefined) {
      if (latestDncTime > latestRemovalTime) {
        dncActive = true;
      } else if (latestRemovalTime > latestDncTime) {
        dncActive = false;
      } else {
        const latestDncFacts = dncFacts.filter(
          (fact) => Date.parse(fact.occurredAt) === latestDncTime,
        );
        const latestRemovalFacts = removalFacts.filter(
          (fact) => Date.parse(fact.occurredAt) === latestRemovalTime,
        );

        if (
          latestDncFacts.length === 0 ||
          latestRemovalFacts.length === 0 ||
          latestDncFacts.some((fact) => fact.kind !== 'typed' || fact.tableOrder === undefined) ||
          latestRemovalFacts.some((fact) => fact.kind !== 'typed' || fact.tableOrder === undefined)
        ) {
          return false;
        }

        const greatestDncOrder = Math.max(
          ...latestDncFacts.map((fact) =>
            fact.kind === 'typed' ? (fact.tableOrder as number) : 0,
          ),
        );
        const greatestRemovalOrder = Math.max(
          ...latestRemovalFacts.map((fact) =>
            fact.kind === 'typed' ? (fact.tableOrder as number) : 0,
          ),
        );
        dncActive = greatestDncOrder > greatestRemovalOrder;
      }
    } else if (latestDncTime !== undefined) {
      dncActive = true;
    } else if (latestRemovalTime !== undefined) {
      dncActive = false;
    }

    if (dncActive) {
      if (latestFact.kind === 'typed') {
        const decision = latestFact.decision;

        if (
          decision.decision !== ReviewStatus.DoNotContact &&
          !DoNotContactPolicy.isValidRemovalDecision(decision)
        ) {
          return false;
        }
      }

      return (
        row.reviewStatus === ReviewStatus.DoNotContact &&
        (latestFact.kind !== 'legacy' || row.currentStatus === latestFact.statusAfter)
      );
    }

    if (latestFact.kind === 'typed') {
      return row.reviewStatus === latestFact.decision.decision;
    }

    return (
      row.currentStatus === latestFact.statusAfter &&
      row.reviewStatus === legacyReviewStatus(latestFact.statusAfter)
    );
  }

  private hasUnambiguousRemovalAfter(
    facts: readonly PersistedReviewDecisionFact[],
    occurredAt: string,
  ): boolean {
    const opaqueTime = Date.parse(occurredAt);

    return facts.some((fact) => {
      if (
        !DoNotContactPolicy.isValidRemovalDecision(fact.decision) ||
        Date.parse(fact.decision.decidedAt) <= opaqueTime
      ) {
        return false;
      }

      const sameTimeFacts = facts.filter(
        (other) => Date.parse(other.decision.decidedAt) === Date.parse(fact.decision.decidedAt),
      );

      return (
        sameTimeFacts.length === 1 || sameTimeFacts.every((other) => other.tableOrder !== undefined)
      );
    });
  }

  private restoreReviewDecisionEvent(row: ReviewDecisionEventRow): ReviewDecision | undefined {
    if (
      row.eventType !== 'review.decision-recorded' ||
      row.eventSchemaVersion !== 1 ||
      row.payloadJson === null ||
      row.statusAfter !== null
    ) {
      return undefined;
    }

    let payload: unknown;

    try {
      payload = JSON.parse(row.payloadJson) as unknown;
    } catch {
      return undefined;
    }

    if (
      payload === null ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      (Object.getPrototypeOf(payload) !== Object.prototype &&
        Object.getPrototypeOf(payload) !== null)
    ) {
      return undefined;
    }

    const record = payload as Record<string, unknown>;
    const requiredKeys = [
      'decisionId',
      'profileId',
      'decision',
      'reasonCode',
      'decidedBy',
      'decidedAt',
      'provenance',
    ];
    const allowedKeys = new Set([...requiredKeys, 'note']);
    const ownKeys = Reflect.ownKeys(record);

    if (
      ownKeys.some((key) => typeof key !== 'string' || !allowedKeys.has(key)) ||
      requiredKeys.some((key) => !Object.hasOwn(record, key)) ||
      typeof record.decisionId !== 'string' ||
      typeof record.profileId !== 'string' ||
      typeof record.decidedBy !== 'string' ||
      typeof record.decidedAt !== 'string' ||
      (Object.hasOwn(record, 'note') && typeof record.note !== 'string') ||
      record.profileId !== row.profileId ||
      !this.hasVerifiedReviewEventIdentity(row)
    ) {
      return undefined;
    }

    let decision: ReviewDecision;

    try {
      decision = ReviewDecision.create({
        id: record.decisionId,
        profileId: record.profileId,
        decision: record.decision as ReviewDecisionType,
        reasonCode: record.reasonCode as ReviewReasonCode,
        ...(Object.hasOwn(record, 'note') ? { note: record.note as string } : {}),
        decidedBy: record.decidedBy,
        decidedAt: record.decidedAt,
        provenance: record.provenance as ReviewDecisionProvenance,
      });
    } catch {
      return undefined;
    }

    return normalizeIsoTimestamp(row.occurredAt) === decision.decidedAt ? decision : undefined;
  }

  private hasVerifiedReviewEventIdentity(row: ReviewDecisionEventRow): boolean {
    const identityValues = [row.eventPlatform, row.eventIdentityKind, row.eventIdentifier];
    const hasAnyIdentity = identityValues.some((value) => value !== null);

    if (!hasAnyIdentity) {
      // Pre-003 events have no event identity, and 003 deliberately leaves
      // those historical columns NULL. Their other validated envelope facts
      // remain usable without inventing an identity.
      return true;
    }

    if (identityValues.some((value) => value === null)) {
      return false;
    }

    let identity: ProfileIdentity;

    try {
      const platform = SocialPlatform.create(row.eventPlatform as string);
      const identityKind = row.eventIdentityKind as ProfileIdentityKind;
      identity = ProfileIdentity.create(
        platform,
        identityKind === 'external-id'
          ? { externalId: row.eventIdentifier as string }
          : identityKind === 'canonical-url'
            ? { canonicalUrl: row.eventIdentifier as string }
            : {},
      );
    } catch {
      return false;
    }

    if (
      identity.platform.value !== row.eventPlatform ||
      identity.kind !== row.eventIdentityKind ||
      identity.identifier !== row.eventIdentifier
    ) {
      return false;
    }

    let assigned: FoundRow | undefined;

    try {
      assigned = this.database
        .prepare<[string, string, string, string], FoundRow>(
          `SELECT 1 AS found
           FROM profile_identities
           WHERE profile_id = ?
             AND platform = ?
             AND identity_kind = ?
             AND identifier = ?`,
        )
        .get(row.profileId, identity.platform.value, identity.kind, identity.identifier);
    } catch (error) {
      throw new PersistenceError('Unable to verify review event identity ownership.', {
        cause: error,
      });
    }

    return assigned !== undefined;
  }

  private readEventTimes(profileId: string): readonly EventTimeRow[] {
    try {
      return this.database
        .prepare<[string], EventTimeRow>(
          `SELECT event_id AS eventId, occurred_at AS occurredAt
           FROM profile_events
           WHERE profile_id = ?`,
        )
        .all(profileId);
    } catch (error) {
      throw new PersistenceError('Unable to read profile event timestamps.', { cause: error });
    }
  }

  private hasExpectedEventTimes(
    expected: Profile,
    current: Profile,
    knownEventIds: ReadonlySet<string>,
  ): boolean {
    const allEvents = this.readEventTimes(expected.id);
    let earliest = Date.parse(expected.firstSeenAt);
    let latest = Date.parse(expected.lastEventAt);

    if (!Number.isFinite(earliest) || !Number.isFinite(latest)) {
      return false;
    }

    for (const event of allEvents) {
      if (knownEventIds.has(event.eventId)) {
        continue;
      }

      const occurredAt = Date.parse(event.occurredAt);

      if (!Number.isFinite(occurredAt)) {
        return false;
      }

      earliest = Math.min(earliest, occurredAt);
      latest = Math.max(latest, occurredAt);
    }

    return (
      current.firstSeenAt === new Date(earliest).toISOString() &&
      current.lastEventAt === new Date(latest).toISOString()
    );
  }

  private getAppendedDecision(
    previous: Profile,
    next: Profile,
  ): ReviewDecision | undefined | 'invalid' {
    const previousHistory = previous.review.history;
    const nextHistory = next.review.history;

    if (
      nextHistory.length === previousHistory.length &&
      previousHistory.every((decision, index) =>
        decision.equals(nextHistory[index] as ReviewDecision),
      )
    ) {
      return undefined;
    }

    if (
      nextHistory.length !== previousHistory.length + 1 ||
      !previousHistory.every((decision, index) =>
        decision.equals(nextHistory[index] as ReviewDecision),
      )
    ) {
      return 'invalid';
    }

    const appended = nextHistory.at(-1);
    return appended instanceof ReviewDecision ? appended : 'invalid';
  }

  private hasExpectedHistoryMarker(expected: ProfileSnapshot, currentMarker: string): boolean {
    return currentMarker === expected.reviewHistory.kind;
  }

  private getAliasAdditions(expected: Profile, next: Profile): readonly ProfileAlias[] | undefined {
    const nextByKey = new Map(next.aliases.map((alias) => [alias.key, alias]));

    for (const currentAlias of expected.aliases) {
      const nextAlias = nextByKey.get(currentAlias.key);

      if (nextAlias === undefined || !sameAlias(currentAlias, nextAlias)) {
        return undefined;
      }
    }

    return next.aliases.filter(
      (nextAlias) => !expected.aliases.some((currentAlias) => sameAlias(currentAlias, nextAlias)),
    );
  }
}

function restoreDecision(row: ReviewDecisionRow): ReviewDecision {
  try {
    return ReviewDecision.create({
      id: row.decisionId,
      profileId: row.profileId,
      decision: row.decision as ReviewDecisionType,
      reasonCode: row.reasonCode as ReviewReasonCode,
      ...(row.note === null ? {} : { note: row.note }),
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt,
      provenance: row.provenance as ReviewDecisionProvenance,
    });
  } catch (error) {
    throw new UnrestorableProfileDataError(
      `Persisted review decision cannot be restored: ${String(error)}`,
    );
  }
}

function legacyReviewStatus(status: string): ReviewDecisionType | undefined {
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
    default:
      return undefined;
  }
}

function hasContiguousDecisionOrder(decisions: readonly PersistedReviewDecisionFact[]): boolean {
  return decisions.every((decision, index) => decision.tableOrder === index + 1);
}

function sameReviewDecisionFacts(
  expected: readonly PersistedReviewDecisionFact[],
  actual: readonly PersistedReviewDecisionFact[],
  expectedUnavailableEventCount: number,
  actualUnavailableEventCount: number,
  appendedDecision: ReviewDecision | undefined,
): boolean {
  if (
    expectedUnavailableEventCount !== actualUnavailableEventCount ||
    actual.length !== expected.length + (appendedDecision === undefined ? 0 : 1)
  ) {
    return false;
  }

  const actualById = new Map(actual.map((fact) => [fact.decision.id, fact]));

  for (const expectedFact of expected) {
    const actualFact = actualById.get(expectedFact.decision.id);

    if (actualFact === undefined || !sameReviewDecisionFact(expectedFact, actualFact)) {
      return false;
    }
  }

  if (appendedDecision === undefined) {
    return true;
  }

  const appendedFact = actualById.get(appendedDecision.id);
  const maxOrder = expected.reduce((maximum, fact) => Math.max(maximum, fact.tableOrder ?? 0), 0);

  return (
    appendedFact !== undefined &&
    appendedFact.decision.equals(appendedDecision) &&
    appendedFact.tableOrder === maxOrder + 1 &&
    appendedFact.eventIds.length === 1 &&
    !expected.some((fact) => fact.decision.id === appendedDecision.id)
  );
}

function sameReviewDecisionFact(
  left: PersistedReviewDecisionFact,
  right: PersistedReviewDecisionFact,
): boolean {
  return (
    left.decision.equals(right.decision) &&
    left.tableOrder === right.tableOrder &&
    left.eventIds.length === right.eventIds.length &&
    left.eventIds.every((eventId) => right.eventIds.includes(eventId))
  );
}

function sameProfileProjection(left: Profile, right: Profile, compareEventTimes = true): boolean {
  return (
    left.id === right.id &&
    left.identity.equals(right.identity) &&
    left.status === right.status &&
    left.reviewStatus === right.reviewStatus &&
    left.existenceStatus === right.existenceStatus &&
    (!compareEventTimes ||
      (left.firstSeenAt === right.firstSeenAt && left.lastEventAt === right.lastEventAt)) &&
    sameAliasList(left.aliases, right.aliases)
  );
}

function sameAliasList(left: readonly ProfileAlias[], right: readonly ProfileAlias[]): boolean {
  return (
    left.length === right.length &&
    left.every((alias) => right.some((other) => sameAlias(alias, other)))
  );
}

function sameAlias(left: ProfileAlias, right: ProfileAlias): boolean {
  return (
    left.platform.equals(right.platform) &&
    left.type === right.type &&
    left.value === right.value &&
    left.source === right.source &&
    left.recordedAt === right.recordedAt
  );
}

function randomAliasId(): string {
  return randomUUID();
}
