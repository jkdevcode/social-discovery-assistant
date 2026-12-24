import { describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import type { ApplicationTransaction } from '../../src/application/ports/application-unit-of-work.js';
import { PersistenceError } from '../../src/infrastructure/errors/persistence-error.js';
import { RecordManualConnection } from '../../src/application/use-cases/record-manual-connection.js';
import { RecordReviewDecision } from '../../src/application/use-cases/record-review-decision.js';
import { StartOutboundRequest } from '../../src/application/use-cases/start-outbound-request.js';
import {
  ProfileEvent,
  type ProfileEvent as ProfileEventValue,
} from '../../src/domain/entities/profile-event.js';
import { ReviewDecision } from '../../src/domain/entities/review-decision.js';
import { ContactInteraction } from '../../src/domain/entities/contact-interaction.js';
import { ContactInteractionStatus } from '../../src/domain/enums/contact-interaction-status.js';
import { ContactInteractionType } from '../../src/domain/enums/contact-interaction-type.js';
import { ProfileStatus } from '../../src/domain/enums/profile-status.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { DoNotContactBlockedError } from '../../src/domain/errors/do-not-contact-blocked-error.js';
import { canonicalJson } from '../../src/infrastructure/persistence/sqlite/canonical-json.js';
import { SqliteProfileEventStore } from '../../src/infrastructure/persistence/sqlite/sqlite-profile-event-store.js';
import { SqliteUnitOfWork } from '../../src/infrastructure/persistence/sqlite/sqlite-unit-of-work.js';
import { createAvailableObservation, createIdentity } from '../fixtures/domain-fixtures.js';
import { createSqliteTestContext } from '../helpers/sqlite-test-context.js';

const PROFILE_REGISTERED_AT = '2026-06-01T12:00:00.000Z';
const REVIEWED_AT = '2026-06-02T12:00:00.000Z';
const CONTACTED_AT = '2026-06-03T12:00:00.000Z';

function createDecision(
  profileId: string,
  overrides: Partial<Parameters<typeof ReviewDecision.create>[0]> = {},
): ReviewDecision {
  return ReviewDecision.create({
    id: `decision-${profileId}`,
    profileId,
    decision: ReviewStatus.Approved,
    reasonCode: ReviewReasonCode.Relevant,
    decidedBy: 'sqlite-test-operator',
    decidedAt: REVIEWED_AT,
    ...overrides,
  });
}

function registerProfile(
  unitOfWork: SqliteUnitOfWork,
  profileId: string,
  identity = createIdentity(profileId),
): void {
  unitOfWork.execute((transaction) => {
    const result = transaction.profileEvents.append(
      ProfileEvent.profileRegistered({
        identity,
        idempotencyKey: `register-${profileId}`,
        profileId,
        occurredAt: PROFILE_REGISTERED_AT,
      }),
    );
    expect(result.inserted).toBe(true);
    expect(result.profileId).toBe(profileId);
  });
}

function currentProfile(unitOfWork: SqliteUnitOfWork, profileId: string) {
  return unitOfWork.execute((transaction) => transaction.profiles.findById(profileId));
}

function rowCount(
  database: { prepare: (sql: string) => { get: () => unknown } },
  sql: string,
): number {
  const row = database.prepare(sql).get() as { readonly count: number } | undefined;
  return row?.count ?? 0;
}

function setReviewProjection(
  database: Database.Database,
  profileId: string,
  status: ReviewStatus,
  historyState: 'complete' | 'incomplete' | 'projection-restored',
): void {
  const currentStatus =
    status === ReviewStatus.Approved
      ? ProfileStatus.Accepted
      : status === ReviewStatus.Rejected
        ? ProfileStatus.Dismissed
        : status === ReviewStatus.DoNotContact
          ? ProfileStatus.DoNotContact
          : ProfileStatus.Unreviewed;

  database
    .prepare(
      `UPDATE profiles
       SET review_status = ?, current_status = ?, review_history_state = ?
       WHERE profile_id = ?`,
    )
    .run(status, currentStatus, historyState, profileId);
}

function insertOpaqueReviewEvent(
  database: Database.Database,
  profileId: string,
  identity: ReturnType<typeof createIdentity>,
  eventId: string,
  idempotencyKey: string,
  occurredAt: string,
): void {
  database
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
       VALUES (?, ?, ?, 'review.decision-recorded', ?, NULL, 0, NULL, ?, ?, ?)`,
    )
    .run(
      eventId,
      profileId,
      idempotencyKey,
      occurredAt,
      identity.platform.value,
      identity.kind,
      identity.identifier,
    );
  database
    .prepare(
      `UPDATE profiles
       SET first_seen_at = MIN(first_seen_at, ?),
           last_event_at = MAX(last_event_at, ?)
       WHERE profile_id = ?`,
    )
    .run(occurredAt, occurredAt, profileId);
}

function insertRawReviewEvent(
  database: Database.Database,
  event: ProfileEventValue,
  eventId: string,
  profileId: string,
): void {
  database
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
       VALUES (?, ?, ?, ?, ?, NULL, 1, ?, ?, ?, ?)`,
    )
    .run(
      eventId,
      profileId,
      event.idempotencyKey,
      event.type,
      event.occurredAt,
      canonicalJson(event.payload),
      event.identity.platform.value,
      event.identity.kind,
      event.identity.identifier,
    );
  database
    .prepare(
      `UPDATE profiles
       SET first_seen_at = MIN(first_seen_at, ?),
           last_event_at = MAX(last_event_at, ?)
       WHERE profile_id = ?`,
    )
    .run(event.occurredAt, event.occurredAt, profileId);
}

describe('SQLite application persistence integration', () => {
  it('keeps complete and projection-restored review provenance distinct and retries a decision idempotently', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const completeProfileId = 'sqlite-review-complete';
      registerProfile(unitOfWork, completeProfileId);
      const completeDecision = createDecision(completeProfileId);
      const reviewUseCase = new RecordReviewDecision(unitOfWork);

      const completeResult = reviewUseCase.execute(completeDecision);
      expect(completeResult.profile.reviewStatus).toBe(ReviewStatus.Approved);
      expect(completeResult.profile.review.history).toEqual([completeDecision]);
      const completeSnapshot = currentProfile(unitOfWork, completeProfileId);
      expect(completeSnapshot.kind).toBe('found');
      if (completeSnapshot.kind === 'found') {
        expect(completeSnapshot.snapshot.reviewHistory.kind).toBe('complete');
        expect(completeSnapshot.snapshot.profile.review.history).toEqual([completeDecision]);
      }

      const countsBeforeRetry = {
        events: rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM profile_events
           WHERE profile_id = '${completeProfileId}'`,
        ),
        decisions: rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM review_decisions
           WHERE profile_id = '${completeProfileId}'`,
        ),
      };
      const retry = reviewUseCase.execute(completeDecision);
      expect(retry.profile.reviewStatus).toBe(ReviewStatus.Approved);
      expect(retry.profile.review.history).toEqual([completeDecision]);
      expect({
        events: rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM profile_events
           WHERE profile_id = '${completeProfileId}'`,
        ),
        decisions: rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM review_decisions
           WHERE profile_id = '${completeProfileId}'`,
        ),
      }).toEqual(countsBeforeRetry);

      const projectionRestoredProfileId = 'sqlite-review-restored';
      registerProfile(unitOfWork, projectionRestoredProfileId);
      context.database
        .prepare(
          `UPDATE profiles
           SET review_history_state = 'projection-restored'
           WHERE profile_id = ?`,
        )
        .run(projectionRestoredProfileId);
      const restoredDecision = createDecision(projectionRestoredProfileId, {
        id: 'sqlite-restored-review-decision',
      });
      const restoredResult = reviewUseCase.execute(restoredDecision);

      expect(restoredResult.profile.reviewStatus).toBe(ReviewStatus.Approved);
      expect(restoredResult.profile.review.history).toHaveLength(0);
      const afterRestoredDecision = currentProfile(unitOfWork, projectionRestoredProfileId);
      expect(afterRestoredDecision.kind).toBe('found');
      if (afterRestoredDecision.kind === 'found') {
        expect(afterRestoredDecision.snapshot.reviewHistory.kind).toBe('incomplete');
        expect(afterRestoredDecision.snapshot.profile.review.history).toHaveLength(0);
        if (afterRestoredDecision.snapshot.reviewHistory.kind === 'incomplete') {
          expect(afterRestoredDecision.snapshot.reviewHistory.availableDecisions).toEqual([
            restoredDecision,
          ]);
        }
      }
    } finally {
      context.dispose();
    }
  });

  it('restores event-only review facts as incomplete and fails closed on review-order gaps', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const eventOnlyProfileId = 'sqlite-review-event-only';
      const eventOnlyIdentity = createIdentity(eventOnlyProfileId);
      registerProfile(unitOfWork, eventOnlyProfileId, eventOnlyIdentity);
      const eventOnlyDecision = createDecision(eventOnlyProfileId, {
        id: 'sqlite-event-only-review-decision',
      });
      unitOfWork.execute((transaction) => {
        expect(
          transaction.profileEvents.append(
            ProfileEvent.reviewDecisionRecorded({
              identity: eventOnlyIdentity,
              idempotencyKey: eventOnlyDecision.id,
              decision: eventOnlyDecision,
            }),
          ).inserted,
        ).toBe(true);
      });
      setReviewProjection(
        context.database,
        eventOnlyProfileId,
        ReviewStatus.Approved,
        'incomplete',
      );

      const eventOnly = currentProfile(unitOfWork, eventOnlyProfileId);
      expect(eventOnly.kind).toBe('found');
      if (eventOnly.kind === 'found') {
        expect(eventOnly.snapshot.profile.review.history).toHaveLength(0);
        expect(eventOnly.snapshot.reviewHistory.kind).toBe('incomplete');
        if (eventOnly.snapshot.reviewHistory.kind === 'incomplete') {
          expect(eventOnly.snapshot.reviewHistory.availableDecisions).toEqual([eventOnlyDecision]);
        }
      }
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM review_decisions
           WHERE profile_id = '${eventOnlyProfileId}'`,
        ),
      ).toBe(0);

      const gapProfileId = 'sqlite-review-order-gap';
      registerProfile(unitOfWork, gapProfileId);
      const approved = createDecision(gapProfileId, {
        id: 'sqlite-gap-approved',
      });
      const dnc = createDecision(gapProfileId, {
        id: 'sqlite-gap-dnc',
        decision: ReviewStatus.DoNotContact,
        reasonCode: ReviewReasonCode.ContactNotDesired,
        decidedAt: '2026-06-03T12:00:00.000Z',
      });
      const recordReview = new RecordReviewDecision(unitOfWork);
      recordReview.execute(approved);
      recordReview.execute(dnc);
      context.database.exec('DROP TRIGGER review_decisions_are_append_only_update');
      context.database
        .prepare('UPDATE review_decisions SET decision_order = 3 WHERE decision_id = ?')
        .run(dnc.id);

      expect(currentProfile(unitOfWork, gapProfileId).kind).toBe('state-unavailable');
    } finally {
      context.dispose();
    }
  });

  it('blocks new outbound IDs under DNC but permits only an exact persisted retry', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const blockedProfileId = 'sqlite-new-contact-blocked';
      registerProfile(unitOfWork, blockedProfileId);
      new RecordReviewDecision(unitOfWork).execute(
        createDecision(blockedProfileId, {
          id: 'sqlite-blocking-dnc-decision',
          decision: ReviewStatus.DoNotContact,
          reasonCode: ReviewReasonCode.ContactNotDesired,
        }),
      );
      const eventsBeforeBlockedProposal = rowCount(
        context.database,
        `SELECT COUNT(*) AS count FROM profile_events
         WHERE profile_id = '${blockedProfileId}'`,
      );
      const outbound = new StartOutboundRequest(unitOfWork);

      expect(() =>
        outbound.execute({
          profileId: blockedProfileId,
          interactionId: 'sqlite-new-outbound-under-dnc',
          initiatedBy: 'sqlite-test-operator',
          occurredAt: CONTACTED_AT,
        }),
      ).toThrow(DoNotContactBlockedError);
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM profile_events
           WHERE profile_id = '${blockedProfileId}'`,
        ),
      ).toBe(eventsBeforeBlockedProposal);
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM contact_interactions
           WHERE profile_id = '${blockedProfileId}'`,
        ),
      ).toBe(0);

      const retryProfileId = 'sqlite-contact-exact-retry';
      registerProfile(unitOfWork, retryProfileId);
      new RecordReviewDecision(unitOfWork).execute(
        createDecision(retryProfileId, {
          id: 'sqlite-retry-approved-decision',
        }),
      );
      const command = {
        profileId: retryProfileId,
        interactionId: 'sqlite-existing-request',
        initiatedBy: 'sqlite-test-operator',
        occurredAt: CONTACTED_AT,
      };
      const original = outbound.execute(command);
      const countsBeforeRetry = {
        contactRows: rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM contact_interactions
           WHERE profile_id = '${retryProfileId}'`,
        ),
        historyRows: rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM contact_interaction_history
           WHERE interaction_id = '${command.interactionId}'`,
        ),
        pendingEvents: rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM profile_events
           WHERE idempotency_key = '${command.interactionId}'`,
        ),
      };
      new RecordReviewDecision(unitOfWork).execute(
        createDecision(retryProfileId, {
          id: 'sqlite-retry-dnc-decision',
          decision: ReviewStatus.DoNotContact,
          reasonCode: ReviewReasonCode.ContactNotDesired,
          decidedAt: '2026-06-04T12:00:00.000Z',
        }),
      );

      const retry = outbound.execute(command);
      expect(retry).toEqual(original);
      expect({
        contactRows: rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM contact_interactions
           WHERE profile_id = '${retryProfileId}'`,
        ),
        historyRows: rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM contact_interaction_history
           WHERE interaction_id = '${command.interactionId}'`,
        ),
        pendingEvents: rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM profile_events
           WHERE idempotency_key = '${command.interactionId}'`,
        ),
      }).toEqual(countsBeforeRetry);
    } finally {
      context.dispose();
    }
  });

  it('restores event-only contact history, then materializes and transitions it transactionally', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-contact-event-only';
      const identity = createIdentity(profileId);
      registerProfile(unitOfWork, profileId, identity);
      new RecordReviewDecision(unitOfWork).execute(
        createDecision(profileId, { id: 'sqlite-event-only-approved-decision' }),
      );
      const profileLookup = currentProfile(unitOfWork, profileId);
      expect(profileLookup.kind).toBe('found');
      if (profileLookup.kind !== 'found') {
        return;
      }

      const pending = ContactInteraction.startOutboundRequest({
        id: 'sqlite-event-only-request',
        profileId,
        profile: profileLookup.snapshot.profile,
        initiatedBy: 'sqlite-test-operator',
        occurredAt: CONTACTED_AT,
      });
      const connected = pending.establishConnection({
        occurredAt: '2026-06-04T12:00:00.000Z',
      });
      const conversation = connected.startConversation({
        occurredAt: '2026-06-05T12:00:00.000Z',
      });

      unitOfWork.execute((transaction) => {
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactRequestPending({
              identity,
              idempotencyKey: 'sqlite-event-only-pending-event',
              interaction: pending,
            }),
          ).inserted,
        ).toBe(true);
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactConnectionEstablished({
              identity,
              idempotencyKey: 'sqlite-event-only-connected-event',
              interaction: connected,
            }),
          ).inserted,
        ).toBe(true);
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactConversationStarted({
              identity,
              idempotencyKey: 'sqlite-event-only-conversation-event',
              interaction: conversation,
            }),
          ).inserted,
        ).toBe(true);
      });

      const restored = unitOfWork.execute((transaction) =>
        transaction.contactInteractions.findById(pending.id),
      );
      expect(restored).toEqual(conversation);
      expect(restored?.history.map((change) => change.status)).toEqual([
        ContactInteractionStatus.RequestPending,
        ContactInteractionStatus.ConnectionEstablished,
        ContactInteractionStatus.ConversationStarted,
      ]);
      expect(
        unitOfWork.execute((transaction) =>
          transaction.contactInteractions.findByProfileId(profileId),
        ),
      ).toEqual([conversation]);
    } finally {
      context.dispose();
    }
  });

  it('applies saveTransition to event-only streams at both expected and already-appended next states', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const expectedProfileId = 'sqlite-event-only-expected-transition';
      const expectedIdentity = createIdentity(expectedProfileId);
      registerProfile(unitOfWork, expectedProfileId, expectedIdentity);
      const expectedInteraction = ContactInteraction.restore({
        id: 'sqlite-event-only-expected-request',
        profileId: expectedProfileId,
        type: ContactInteractionType.OutboundRequest,
        initiatedBy: 'sqlite-test-operator',
        history: [
          {
            status: ContactInteractionStatus.RequestPending,
            occurredAt: CONTACTED_AT,
            recordedBy: 'sqlite-test-operator',
          },
        ],
      });
      const expectedNext = expectedInteraction.establishConnection({
        occurredAt: '2026-06-04T12:00:00.000Z',
      });
      const expectedStateResult = unitOfWork.execute((transaction) => {
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactRequestPending({
              identity: expectedIdentity,
              idempotencyKey: 'sqlite-event-only-expected-pending-event',
              interaction: expectedInteraction,
            }),
          ).inserted,
        ).toBe(true);
        return transaction.contactInteractions.saveTransition(expectedInteraction, expectedNext);
      });

      expect(expectedStateResult).toBe('updated');
      expect(
        unitOfWork.execute((transaction) =>
          transaction.contactInteractions.findById(expectedInteraction.id),
        ),
      ).toEqual(expectedNext);

      const appendedNextProfileId = 'sqlite-event-only-next-transition';
      const appendedNextIdentity = createIdentity(appendedNextProfileId);
      registerProfile(unitOfWork, appendedNextProfileId, appendedNextIdentity);
      const appendedNextInteraction = ContactInteraction.restore({
        id: 'sqlite-event-only-appended-next-request',
        profileId: appendedNextProfileId,
        type: ContactInteractionType.OutboundRequest,
        initiatedBy: 'sqlite-test-operator',
        history: [
          {
            status: ContactInteractionStatus.RequestPending,
            occurredAt: CONTACTED_AT,
            recordedBy: 'sqlite-test-operator',
          },
        ],
      });
      const appendedNext = appendedNextInteraction.establishConnection({
        occurredAt: '2026-06-04T12:00:00.000Z',
      });
      unitOfWork.execute((transaction) => {
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactRequestPending({
              identity: appendedNextIdentity,
              idempotencyKey: 'sqlite-event-only-appended-pending-event',
              interaction: appendedNextInteraction,
            }),
          ).inserted,
        ).toBe(true);
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactConnectionEstablished({
              identity: appendedNextIdentity,
              idempotencyKey: 'sqlite-event-only-appended-connected-event',
              interaction: appendedNext,
            }),
          ).inserted,
        ).toBe(true);
      });

      const alreadyAppendedResult = unitOfWork.execute((transaction) =>
        transaction.contactInteractions.saveTransition(appendedNextInteraction, appendedNext),
      );
      expect(alreadyAppendedResult).toBe('updated');
      expect(
        unitOfWork.execute((transaction) =>
          transaction.contactInteractions.findById(appendedNextInteraction.id),
        ),
      ).toEqual(appendedNext);
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM contact_interaction_history
           WHERE interaction_id IN (
             '${expectedInteraction.id}',
             '${appendedNextInteraction.id}'
           )`,
        ),
      ).toBe(4);
    } finally {
      context.dispose();
    }
  });

  it('restores event-only cancelled requests and manual connection-established events', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-event-only-cancelled-and-manual';
      const identity = createIdentity(profileId);
      registerProfile(unitOfWork, profileId, identity);
      const pending = ContactInteraction.restore({
        id: 'sqlite-event-only-cancelled-request',
        profileId,
        type: ContactInteractionType.OutboundRequest,
        initiatedBy: 'sqlite-test-operator',
        history: [
          {
            status: ContactInteractionStatus.RequestPending,
            occurredAt: CONTACTED_AT,
            recordedBy: 'sqlite-test-operator',
          },
        ],
      });
      const cancelled = pending.cancelRequest({
        occurredAt: '2026-06-04T12:00:00.000Z',
      });
      const manual = ContactInteraction.restore({
        id: 'sqlite-event-only-manual-connection',
        profileId,
        type: ContactInteractionType.ManualConnection,
        initiatedBy: 'sqlite-test-operator',
        history: [
          {
            status: ContactInteractionStatus.ConnectionEstablished,
            occurredAt: '2026-06-05T12:00:00.000Z',
            recordedBy: 'sqlite-test-operator',
          },
        ],
      });

      unitOfWork.execute((transaction) => {
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactRequestPending({
              identity,
              idempotencyKey: 'sqlite-event-only-cancel-pending-event',
              interaction: pending,
            }),
          ).inserted,
        ).toBe(true);
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactRequestCancelled({
              identity,
              idempotencyKey: 'sqlite-event-only-cancelled-event',
              interaction: cancelled,
            }),
          ).inserted,
        ).toBe(true);
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactConnectionEstablished({
              identity,
              idempotencyKey: 'sqlite-event-only-manual-connected-event',
              interaction: manual,
            }),
          ).inserted,
        ).toBe(true);
      });

      expect(
        unitOfWork.execute((transaction) => transaction.contactInteractions.findById(cancelled.id)),
      ).toEqual(cancelled);
      expect(
        unitOfWork.execute((transaction) => transaction.contactInteractions.findById(manual.id)),
      ).toEqual(manual);
      expect(
        unitOfWork.execute((transaction) =>
          transaction.contactInteractions.findByProfileId(profileId),
        ),
      ).toEqual([cancelled, manual]);
    } finally {
      context.dispose();
    }
  });

  it('fails explicitly on incomplete or invalid event-only contact transition streams', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-invalid-event-only-contact-streams';
      const identity = createIdentity(profileId);
      registerProfile(unitOfWork, profileId, identity);
      const missingStart = ContactInteraction.restore({
        id: 'sqlite-event-only-missing-start',
        profileId,
        type: ContactInteractionType.OutboundRequest,
        initiatedBy: 'sqlite-test-operator',
        history: [
          {
            status: ContactInteractionStatus.RequestPending,
            occurredAt: CONTACTED_AT,
            recordedBy: 'sqlite-test-operator',
          },
        ],
      });
      const connectedWithoutStart = missingStart.establishConnection({
        occurredAt: '2026-06-04T12:00:00.000Z',
      });
      const invalidTransition = ContactInteraction.restore({
        id: 'sqlite-event-only-skipped-transition',
        profileId,
        type: ContactInteractionType.OutboundRequest,
        initiatedBy: 'sqlite-test-operator',
        history: [
          {
            status: ContactInteractionStatus.RequestPending,
            occurredAt: CONTACTED_AT,
            recordedBy: 'sqlite-test-operator',
          },
        ],
      });
      const skippedConnection = invalidTransition.establishConnection({
        occurredAt: '2026-06-04T12:00:00.000Z',
      });
      const conversation = skippedConnection.startConversation({
        occurredAt: '2026-06-05T12:00:00.000Z',
      });

      unitOfWork.execute((transaction) => {
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactConnectionEstablished({
              identity,
              idempotencyKey: 'sqlite-event-only-missing-start-connected',
              interaction: connectedWithoutStart,
            }),
          ).inserted,
        ).toBe(true);
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactRequestPending({
              identity,
              idempotencyKey: 'sqlite-event-only-skipped-pending',
              interaction: invalidTransition,
            }),
          ).inserted,
        ).toBe(true);
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactConversationStarted({
              identity,
              idempotencyKey: 'sqlite-event-only-skipped-conversation',
              interaction: conversation,
            }),
          ).inserted,
        ).toBe(true);
      });

      expect(() =>
        unitOfWork.execute((transaction) =>
          transaction.contactInteractions.findById(connectedWithoutStart.id),
        ),
      ).toThrow(PersistenceError);
      expect(() =>
        unitOfWork.execute((transaction) =>
          transaction.contactInteractions.findById(conversation.id),
        ),
      ).toThrow(PersistenceError);
    } finally {
      context.dispose();
    }
  });

  it('materializes an appended contact event and applies a repository transition', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-contact-materialize';
      const identity = createIdentity(profileId);
      registerProfile(unitOfWork, profileId, identity);
      new RecordReviewDecision(unitOfWork).execute(
        createDecision(profileId, { id: 'sqlite-materialize-approved-decision' }),
      );
      const profileLookup = currentProfile(unitOfWork, profileId);
      expect(profileLookup.kind).toBe('found');
      if (profileLookup.kind !== 'found') {
        return;
      }
      const pending = ContactInteraction.startOutboundRequest({
        id: 'sqlite-append-then-materialize',
        profileId,
        profile: profileLookup.snapshot.profile,
        initiatedBy: 'sqlite-test-operator',
        occurredAt: CONTACTED_AT,
      });
      const event = ProfileEvent.contactRequestPending({
        identity,
        idempotencyKey: pending.id,
        interaction: pending,
      });
      const connected = pending.establishConnection({
        occurredAt: '2026-06-04T12:00:00.000Z',
      });

      const transitionResult = unitOfWork.execute((transaction) => {
        expect(transaction.profileEvents.append(event).inserted).toBe(true);
        expect(transaction.contactInteractions.findById(pending.id)).toEqual(pending);
        expect(transaction.contactInteractions.insert(pending)).toBe('inserted');
        expect(transaction.contactInteractions.saveTransition(pending, connected)).toBe('updated');
        return transaction.contactInteractions.findById(pending.id);
      });
      expect(transitionResult).toEqual(connected);
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM contact_interaction_history
           WHERE interaction_id = '${pending.id}'`,
        ),
      ).toBe(2);
    } finally {
      context.dispose();
    }
  });

  it('rejects a stale profile snapshot passed from outside its owning UoW', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-stale-profile-snapshot';
      registerProfile(unitOfWork, profileId);
      const stale = currentProfile(unitOfWork, profileId);
      expect(stale.kind).toBe('found');
      if (stale.kind !== 'found') {
        return;
      }

      const freshUpdate = unitOfWork.execute((transaction) => {
        const fresh = transaction.profiles.findById(profileId);
        if (fresh.kind !== 'found') {
          throw new Error('The profile fixture was not found in the fresh UoW.');
        }

        return transaction.profiles.update(fresh.snapshot, fresh.snapshot.profile.archive());
      });
      expect(freshUpdate).toBe('updated');

      const staleUpdate = unitOfWork.execute((transaction) =>
        transaction.profiles.update(stale.snapshot, stale.snapshot.profile.archive()),
      );
      expect(staleUpdate).toBe('conflict');

      const current = currentProfile(unitOfWork, profileId);
      expect(current.kind).toBe('found');
      if (current.kind === 'found') {
        expect(current.snapshot.profile.existenceStatus).toBe('archived');
      }
    } finally {
      context.dispose();
    }
  });

  it('rejects every transaction-scoped repository after its UoW scope expires', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-expired-transaction-scope';
      const identity = createIdentity(profileId);
      registerProfile(unitOfWork, profileId, identity);
      const profileLookup = currentProfile(unitOfWork, profileId);
      expect(profileLookup.kind).toBe('found');
      if (profileLookup.kind !== 'found') {
        return;
      }

      let expiredScope: ApplicationTransaction | undefined;
      unitOfWork.execute((transaction) => {
        expiredScope = transaction;
      });
      const capturedScope = expiredScope;
      if (capturedScope === undefined) {
        throw new Error('The transaction scope was not captured.');
      }

      const decision = createDecision(profileId, {
        id: 'sqlite-expired-scope-decision',
      });
      const interaction = ContactInteraction.recordManualConnection({
        id: 'sqlite-expired-scope-interaction',
        profileId,
        initiatedBy: 'sqlite-test-operator',
        occurredAt: CONTACTED_AT,
      });
      const event = ProfileEvent.reviewDecisionRecorded({
        identity,
        idempotencyKey: 'sqlite-expired-scope-event',
        decision,
      });

      expect(() => capturedScope.profiles.findById(profileId)).toThrow(PersistenceError);
      expect(() =>
        capturedScope.profiles.update(
          profileLookup.snapshot,
          profileLookup.snapshot.profile.archive(),
        ),
      ).toThrow(PersistenceError);
      expect(() => capturedScope.reviewDecisions.record(decision)).toThrow(PersistenceError);
      expect(() => capturedScope.contactInteractions.findById(interaction.id)).toThrow(
        PersistenceError,
      );
      expect(() => capturedScope.contactInteractions.insert(interaction)).toThrow(PersistenceError);
      expect(() => capturedScope.profileEvents.append(event)).toThrow(PersistenceError);
      expect(() => capturedScope.profileEvents.findByIdentity(identity)).toThrow(PersistenceError);
    } finally {
      context.dispose();
    }
  });

  it('fails on a mismatch between materialized contact state and typed event history', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-contact-event-mismatch';
      const identity = createIdentity(profileId);
      registerProfile(unitOfWork, profileId, identity);
      new RecordReviewDecision(unitOfWork).execute(
        createDecision(profileId, { id: 'sqlite-mismatch-approved-decision' }),
      );
      const profileLookup = currentProfile(unitOfWork, profileId);
      expect(profileLookup.kind).toBe('found');
      if (profileLookup.kind !== 'found') {
        return;
      }

      const materialized = ContactInteraction.startOutboundRequest({
        id: 'sqlite-mismatched-contact-event',
        profileId,
        profile: profileLookup.snapshot.profile,
        initiatedBy: 'materialized-operator',
        occurredAt: CONTACTED_AT,
      });
      unitOfWork.execute((transaction) => {
        expect(transaction.contactInteractions.insert(materialized)).toBe('inserted');
        const eventOnlyVersion = ContactInteraction.startOutboundRequest({
          id: materialized.id,
          profileId,
          profile: profileLookup.snapshot.profile,
          initiatedBy: 'different-event-operator',
          occurredAt: CONTACTED_AT,
        });
        expect(
          transaction.profileEvents.append(
            ProfileEvent.contactRequestPending({
              identity,
              idempotencyKey: 'sqlite-mismatched-contact-event-key',
              interaction: eventOnlyVersion,
            }),
          ).inserted,
        ).toBe(true);
      });

      expect(() =>
        unitOfWork.execute((transaction) =>
          transaction.contactInteractions.findById(materialized.id),
        ),
      ).toThrow(PersistenceError);
    } finally {
      context.dispose();
    }
  });

  it('rolls back review event, decision, projection, and timestamps after a profile write failure', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-review-atomic-rollback';
      registerProfile(unitOfWork, profileId);
      const initial = currentProfile(unitOfWork, profileId);
      expect(initial.kind).toBe('found');
      if (initial.kind !== 'found') {
        return;
      }
      const decision = createDecision(profileId, {
        id: 'sqlite-rollback-decision',
      });
      const initialFirstSeen = initial.snapshot.profile.firstSeenAt;
      const initialLastEvent = initial.snapshot.profile.lastEventAt;
      context.database.exec(`
        CREATE TRIGGER fail_sqlite_review_projection_update
        BEFORE UPDATE OF review_status ON profiles
        WHEN NEW.profile_id = '${profileId}'
          AND NEW.review_status <> OLD.review_status
        BEGIN
          SELECT RAISE(ABORT, 'forced review projection failure');
        END;
      `);

      expect(() => new RecordReviewDecision(unitOfWork).execute(decision)).toThrow(
        PersistenceError,
      );
      context.database.exec('DROP TRIGGER fail_sqlite_review_projection_update');

      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM review_decisions
           WHERE decision_id = '${decision.id}'`,
        ),
      ).toBe(0);
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM profile_events
           WHERE idempotency_key = '${decision.id}'`,
        ),
      ).toBe(0);
      const afterRollback = currentProfile(unitOfWork, profileId);
      expect(afterRollback.kind).toBe('found');
      if (afterRollback.kind === 'found') {
        expect(afterRollback.snapshot.profile.reviewStatus).toBe(ReviewStatus.PendingReview);
        expect(afterRollback.snapshot.profile.firstSeenAt).toBe(initialFirstSeen);
        expect(afterRollback.snapshot.profile.lastEventAt).toBe(initialLastEvent);
      }
    } finally {
      context.dispose();
    }
  });

  it('rolls back a typed contact event when materialization fails after append', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-contact-atomic-rollback';
      registerProfile(unitOfWork, profileId);
      new RecordReviewDecision(unitOfWork).execute(
        createDecision(profileId, { id: 'sqlite-contact-rollback-approval' }),
      );
      const interactionId = 'sqlite-contact-rollback-interaction';
      context.database.exec(`
        CREATE TRIGGER fail_sqlite_contact_history_insert
        BEFORE INSERT ON contact_interaction_history
        WHEN NEW.interaction_id = '${interactionId}'
        BEGIN
          SELECT RAISE(ABORT, 'forced contact materialization failure');
        END;
      `);

      expect(() =>
        new StartOutboundRequest(unitOfWork).execute({
          profileId,
          interactionId,
          initiatedBy: 'sqlite-test-operator',
          occurredAt: CONTACTED_AT,
        }),
      ).toThrow(PersistenceError);
      context.database.exec('DROP TRIGGER fail_sqlite_contact_history_insert');

      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM profile_events
           WHERE idempotency_key = '${interactionId}'`,
        ),
      ).toBe(0);
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM contact_interactions
           WHERE interaction_id = '${interactionId}'`,
        ),
      ).toBe(0);
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM contact_interaction_history
           WHERE interaction_id = '${interactionId}'`,
        ),
      ).toBe(0);
    } finally {
      context.dispose();
    }
  });

  it('keeps a DNC projection through manual contact and typed contact/observation events', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-manual-contact-dnc-projection';
      const identity = createIdentity(profileId);
      context.database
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
           VALUES (?, ?, ?, ?, ?, 'incomplete', 'active')`,
        )
        .run(
          profileId,
          ProfileStatus.Accepted,
          PROFILE_REGISTERED_AT,
          PROFILE_REGISTERED_AT,
          ReviewStatus.Approved,
        );
      context.database
        .prepare(
          `INSERT INTO profile_identities
             (profile_id, platform, identity_kind, identifier, is_primary)
           VALUES (?, ?, ?, ?, 1)`,
        )
        .run(profileId, identity.platform.value, identity.kind, identity.identifier);
      const legacyEvent = ProfileEvent.create({
        identity,
        idempotencyKey: 'sqlite-legacy-accepted-profile',
        type: 'profile.discovered',
        occurredAt: PROFILE_REGISTERED_AT,
        statusAfter: ProfileStatus.Accepted,
      });
      const legacyResult = new SqliteProfileEventStore(context.database).append(legacyEvent);
      expect(legacyResult.profileId).toBe(profileId);
      const dncDecision = createDecision(profileId, {
        id: 'sqlite-manual-contact-dnc-decision',
        decision: ReviewStatus.DoNotContact,
        reasonCode: ReviewReasonCode.ContactNotDesired,
      });
      new RecordReviewDecision(unitOfWork).execute(dncDecision);

      const manualInteraction = new RecordManualConnection(unitOfWork).execute({
        profileId,
        interactionId: 'sqlite-manual-connection-under-dnc',
        initiatedBy: 'sqlite-test-operator',
        occurredAt: CONTACTED_AT,
      });
      expect(manualInteraction.type).toBe(ContactInteractionType.ManualConnection);

      const observation = createAvailableObservation({
        id: 'sqlite-observation-after-dnc',
        profileId,
        observedAt: '2026-06-04T12:00:00.000Z',
      });
      unitOfWork.execute((transaction) => {
        expect(
          transaction.profileEvents.append(
            ProfileEvent.profileObservationRecorded({
              identity,
              idempotencyKey: 'sqlite-observation-event-after-dnc',
              observation,
            }),
          ).inserted,
        ).toBe(true);
      });

      const profileAfterTypedEvents = currentProfile(unitOfWork, profileId);
      expect(profileAfterTypedEvents.kind).toBe('found');
      if (profileAfterTypedEvents.kind === 'found') {
        expect(profileAfterTypedEvents.snapshot.profile.reviewStatus).toBe(
          ReviewStatus.DoNotContact,
        );
        expect(profileAfterTypedEvents.snapshot.profile.isDoNotContact).toBe(true);
      }

      const laterLegacyAcceptedEvent = ProfileEvent.create({
        identity,
        idempotencyKey: 'sqlite-later-legacy-accepted-event',
        type: 'profile.legacy-status-refreshed',
        occurredAt: '2026-06-05T12:00:00.000Z',
        statusAfter: ProfileStatus.Accepted,
      });
      try {
        expect(
          new SqliteProfileEventStore(context.database).append(laterLegacyAcceptedEvent).inserted,
        ).toBe(true);
      } catch (error) {
        expect(error).toBeInstanceOf(PersistenceError);
      }

      let afterLegacyAccepted: ReturnType<typeof currentProfile> | undefined;
      let lookupFailed = false;
      try {
        afterLegacyAccepted = currentProfile(unitOfWork, profileId);
      } catch (error) {
        lookupFailed = true;
        expect(error).toBeInstanceOf(Error);
      }
      if (!lookupFailed) {
        expect(['found', 'state-unavailable']).toContain(afterLegacyAccepted?.kind);
        if (afterLegacyAccepted?.kind === 'found') {
          expect(afterLegacyAccepted.snapshot.profile.reviewStatus).toBe(ReviewStatus.DoNotContact);
        }
      }

      const eventCountBeforeNewProposal = rowCount(
        context.database,
        `SELECT COUNT(*) AS count FROM profile_events WHERE profile_id = '${profileId}'`,
      );
      expect(() =>
        new StartOutboundRequest(unitOfWork).execute({
          profileId,
          interactionId: 'sqlite-new-outbound-after-manual-dnc',
          initiatedBy: 'sqlite-test-operator',
          occurredAt: '2026-06-06T12:00:00.000Z',
        }),
      ).toThrow();
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM profile_events WHERE profile_id = '${profileId}'`,
        ),
      ).toBe(eventCountBeforeNewProposal);
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM contact_interactions
           WHERE interaction_id = 'sqlite-new-outbound-after-manual-dnc'`,
        ),
      ).toBe(0);
    } finally {
      context.dispose();
    }
  });

  it('fails closed for opaque, mismatched, tied, and projection-conflicting review events', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const opaqueProfileId = 'sqlite-review-opaque-latest';
      const opaqueIdentity = createIdentity(opaqueProfileId);
      registerProfile(unitOfWork, opaqueProfileId, opaqueIdentity);
      setReviewProjection(context.database, opaqueProfileId, ReviewStatus.Approved, 'incomplete');
      insertOpaqueReviewEvent(
        context.database,
        opaqueProfileId,
        opaqueIdentity,
        'opaque-latest-event',
        'opaque-latest-key',
        '2026-06-03T12:00:00.000Z',
      );

      const mismatchProfileId = 'sqlite-review-payload-mismatch';
      const mismatchIdentity = createIdentity(mismatchProfileId);
      registerProfile(unitOfWork, mismatchProfileId, mismatchIdentity);
      setReviewProjection(context.database, mismatchProfileId, ReviewStatus.Approved, 'incomplete');
      const mismatchedEvent = ProfileEvent.reviewDecisionRecorded({
        identity: mismatchIdentity,
        idempotencyKey: 'mismatched-review-event-key',
        decision: createDecision('some-other-profile', {
          id: 'mismatched-review-decision-id',
        }),
      });
      insertRawReviewEvent(
        context.database,
        mismatchedEvent,
        'mismatched-review-event-row',
        mismatchProfileId,
      );

      const tieProfileId = 'sqlite-review-opaque-tie';
      const tieIdentity = createIdentity(tieProfileId);
      registerProfile(unitOfWork, tieProfileId, tieIdentity);
      const tieTime = '2026-06-03T12:00:00.000Z';
      const verifiedTieDecision = createDecision(tieProfileId, {
        id: 'verified-decision-tied-with-opaque',
        decidedAt: tieTime,
      });
      unitOfWork.execute((transaction) => {
        transaction.profileEvents.append(
          ProfileEvent.reviewDecisionRecorded({
            identity: tieIdentity,
            idempotencyKey: verifiedTieDecision.id,
            decision: verifiedTieDecision,
          }),
        );
      });
      setReviewProjection(context.database, tieProfileId, ReviewStatus.Approved, 'incomplete');
      insertOpaqueReviewEvent(
        context.database,
        tieProfileId,
        tieIdentity,
        'opaque-tied-review-event',
        'opaque-tied-review-key',
        tieTime,
      );

      const projectionMismatchProfileId = 'sqlite-review-projection-mismatch';
      const projectionMismatchIdentity = createIdentity(projectionMismatchProfileId);
      registerProfile(unitOfWork, projectionMismatchProfileId, projectionMismatchIdentity);
      const verifiedDnc = createDecision(projectionMismatchProfileId, {
        id: 'verified-dnc-projection-mismatch',
        decision: ReviewStatus.DoNotContact,
        reasonCode: ReviewReasonCode.ContactNotDesired,
        decidedAt: '2026-06-03T12:00:00.000Z',
      });
      unitOfWork.execute((transaction) => {
        transaction.profileEvents.append(
          ProfileEvent.reviewDecisionRecorded({
            identity: projectionMismatchIdentity,
            idempotencyKey: verifiedDnc.id,
            decision: verifiedDnc,
          }),
        );
      });
      setReviewProjection(
        context.database,
        projectionMismatchProfileId,
        ReviewStatus.Approved,
        'incomplete',
      );

      const conflictProfileId = 'sqlite-review-fact-conflict';
      const conflictIdentity = createIdentity(conflictProfileId);
      registerProfile(unitOfWork, conflictProfileId, conflictIdentity);
      const tableDecision = createDecision(conflictProfileId, {
        id: 'same-review-fact-id',
      });
      unitOfWork.execute((transaction) => {
        expect(transaction.reviewDecisions.record(tableDecision)).toBe('inserted');
      });
      const conflictingEventDecision = createDecision(conflictProfileId, {
        id: tableDecision.id,
        decidedBy: 'different-event-author',
      });
      const conflictingEvent = ProfileEvent.reviewDecisionRecorded({
        identity: conflictIdentity,
        idempotencyKey: tableDecision.id,
        decision: conflictingEventDecision,
      });
      insertRawReviewEvent(
        context.database,
        conflictingEvent,
        'conflicting-review-fact-event',
        conflictProfileId,
      );
      setReviewProjection(context.database, conflictProfileId, ReviewStatus.Approved, 'incomplete');

      for (const profileId of [
        opaqueProfileId,
        mismatchProfileId,
        tieProfileId,
        projectionMismatchProfileId,
        conflictProfileId,
      ]) {
        expect(currentProfile(unitOfWork, profileId).kind, profileId).toBe('state-unavailable');
      }
    } finally {
      context.dispose();
    }
  });

  it('blocks outbound when a typed event carries a non-null DNC legacy statusAfter', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-typed-event-dnc-status-after';
      const identity = createIdentity(profileId);
      registerProfile(unitOfWork, profileId, identity);
      const observation = createAvailableObservation({
        id: 'sqlite-typed-event-dnc-observation',
        profileId,
        observedAt: '2026-06-02T12:00:00.000Z',
      });
      const event = ProfileEvent.profileObservationRecorded({
        identity,
        idempotencyKey: 'sqlite-typed-event-dnc-status-after-key',
        observation,
      });
      context.database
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
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        )
        .run(
          'sqlite-typed-event-dnc-status-after-row',
          profileId,
          event.idempotencyKey,
          event.type,
          event.occurredAt,
          ProfileStatus.DoNotContact,
          canonicalJson(event.payload),
          identity.platform.value,
          identity.kind,
          identity.identifier,
        );
      context.database
        .prepare(
          `UPDATE profiles
           SET first_seen_at = MIN(first_seen_at, ?),
               last_event_at = MAX(last_event_at, ?)
           WHERE profile_id = ?`,
        )
        .run(event.occurredAt, event.occurredAt, profileId);
      setReviewProjection(context.database, profileId, ReviewStatus.Approved, 'incomplete');

      try {
        expect(currentProfile(unitOfWork, profileId).kind).toBe('state-unavailable');
      } catch (error) {
        expect(error).toBeInstanceOf(PersistenceError);
      }

      const eventCountBeforeOutbound = rowCount(
        context.database,
        `SELECT COUNT(*) AS count FROM profile_events WHERE profile_id = '${profileId}'`,
      );
      expect(() =>
        new StartOutboundRequest(unitOfWork).execute({
          profileId,
          interactionId: 'sqlite-typed-event-dnc-new-outbound',
          initiatedBy: 'sqlite-test-operator',
          occurredAt: '2026-06-03T12:00:00.000Z',
        }),
      ).toThrow();
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM profile_events WHERE profile_id = '${profileId}'`,
        ),
      ).toBe(eventCountBeforeOutbound);
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM contact_interactions
           WHERE interaction_id = 'sqlite-typed-event-dnc-new-outbound'`,
        ),
      ).toBe(0);
    } finally {
      context.dispose();
    }
  });

  it('does not let a later generic approval clear an opaque review event that may be DNC', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-opaque-review-not-cleared-by-approval';
      const identity = createIdentity(profileId);
      registerProfile(unitOfWork, profileId, identity);
      setReviewProjection(context.database, profileId, ReviewStatus.DoNotContact, 'incomplete');
      insertOpaqueReviewEvent(
        context.database,
        profileId,
        identity,
        'sqlite-opaque-review-before-approval',
        'sqlite-opaque-review-before-approval-key',
        '2026-06-02T12:00:00.000Z',
      );

      const laterApproval = createDecision(profileId, {
        id: 'sqlite-later-generic-approval',
        decision: ReviewStatus.Approved,
        reasonCode: ReviewReasonCode.Relevant,
        decidedAt: '2026-06-03T12:00:00.000Z',
      });
      unitOfWork.execute((transaction) => {
        expect(transaction.reviewDecisions.record(laterApproval)).toBe('inserted');
      });
      const approvalEvent = ProfileEvent.reviewDecisionRecorded({
        identity,
        idempotencyKey: laterApproval.id,
        decision: laterApproval,
      });
      insertRawReviewEvent(
        context.database,
        approvalEvent,
        'sqlite-later-generic-approval-event',
        profileId,
      );
      setReviewProjection(context.database, profileId, ReviewStatus.Approved, 'incomplete');

      try {
        expect(currentProfile(unitOfWork, profileId).kind).toBe('state-unavailable');
      } catch (error) {
        expect(error).toBeInstanceOf(PersistenceError);
      }

      const eventCountBeforeOutbound = rowCount(
        context.database,
        `SELECT COUNT(*) AS count FROM profile_events WHERE profile_id = '${profileId}'`,
      );
      expect(() =>
        new StartOutboundRequest(unitOfWork).execute({
          profileId,
          interactionId: 'sqlite-no-outbound-after-generic-approval',
          initiatedBy: 'sqlite-test-operator',
          occurredAt: '2026-06-04T12:00:00.000Z',
        }),
      ).toThrow();
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM profile_events WHERE profile_id = '${profileId}'`,
        ),
      ).toBe(eventCountBeforeOutbound);
      expect(
        rowCount(
          context.database,
          `SELECT COUNT(*) AS count FROM contact_interactions
           WHERE interaction_id = 'sqlite-no-outbound-after-generic-approval'`,
        ),
      ).toBe(0);
    } finally {
      context.dispose();
    }
  });

  it('allows an opaque review event only when strictly superseded by a verified explicit DNC removal', () => {
    const context = createSqliteTestContext();
    const unitOfWork = new SqliteUnitOfWork(context.database);

    try {
      const profileId = 'sqlite-review-opaque-superseded';
      const identity = createIdentity(profileId);
      registerProfile(unitOfWork, profileId, identity);
      setReviewProjection(context.database, profileId, ReviewStatus.DoNotContact, 'incomplete');
      insertOpaqueReviewEvent(
        context.database,
        profileId,
        identity,
        'opaque-superseded-review-event',
        'opaque-superseded-review-key',
        '2026-06-02T12:00:00.000Z',
      );
      const removal = createDecision(profileId, {
        id: 'verified-explicit-dnc-removal',
        decision: ReviewStatus.PendingReview,
        reasonCode: ReviewReasonCode.RemoveDoNotContact,
        decidedAt: '2026-06-03T12:00:00.000Z',
      });
      unitOfWork.execute((transaction) => {
        expect(
          transaction.profileEvents.append(
            ProfileEvent.reviewDecisionRecorded({
              identity,
              idempotencyKey: removal.id,
              decision: removal,
            }),
          ).inserted,
        ).toBe(true);
      });
      setReviewProjection(context.database, profileId, ReviewStatus.PendingReview, 'incomplete');

      const restored = currentProfile(unitOfWork, profileId);
      expect(restored.kind).toBe('found');
      if (restored.kind === 'found') {
        expect(restored.snapshot.profile.reviewStatus).toBe(ReviewStatus.PendingReview);
        expect(restored.snapshot.reviewHistory.kind).toBe('incomplete');
        if (restored.snapshot.reviewHistory.kind === 'incomplete') {
          expect(restored.snapshot.reviewHistory.availableDecisions).toEqual([removal]);
        }
      }
    } finally {
      context.dispose();
    }
  });
});
