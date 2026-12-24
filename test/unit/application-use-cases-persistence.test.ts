import { describe, expect, it } from 'vitest';
import { ApplicationError } from '../../src/application/errors/application-error.js';
import { IdempotencyConflictError } from '../../src/application/errors/idempotency-conflict-error.js';
import { RecordManualConnection } from '../../src/application/use-cases/record-manual-connection.js';
import { RecordReviewDecision } from '../../src/application/use-cases/record-review-decision.js';
import { StartOutboundRequest } from '../../src/application/use-cases/start-outbound-request.js';
import { Profile } from '../../src/domain/entities/profile.js';
import { ProfileReview } from '../../src/domain/entities/profile-review.js';
import { ReviewDecision } from '../../src/domain/entities/review-decision.js';
import { ContactInteractionStatus } from '../../src/domain/enums/contact-interaction-status.js';
import { ContactInteractionType } from '../../src/domain/enums/contact-interaction-type.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { DoNotContactBlockedError } from '../../src/domain/errors/do-not-contact-blocked-error.js';
import { InvalidContactInteractionTransitionError } from '../../src/domain/errors/invalid-contact-interaction-transition-error.js';
import { ProfileIdentity } from '../../src/domain/value-objects/profile-identity.js';
import { SocialPlatform } from '../../src/domain/value-objects/social-platform.js';
import { B4ApplicationPersistenceFake } from '../helpers/b4-application-persistence-fake.js';

const FIRST_TIME = '2026-06-01T12:00:00.000Z';
const SECOND_TIME = '2026-06-02T12:00:00.000Z';

describe('application use cases with a transaction-aware persistence fake', () => {
  it('begins the UoW before authorization reads and allows a reliable non-DNC projection with incomplete history', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const snapshot = createSnapshot('profile-incomplete-approved', ReviewStatus.Approved, {
      kind: 'incomplete',
      availableDecisions: [
        createDecision({
          id: 'partial-dnc-decision',
          profileId: 'profile-incomplete-approved',
          decision: ReviewStatus.DoNotContact,
          reasonCode: ReviewReasonCode.ContactNotDesired,
        }),
      ],
    });
    persistence.seedProfile(snapshot);

    const interaction = new StartOutboundRequest(persistence).execute({
      profileId: snapshot.profile.id,
      interactionId: 'contact-from-incomplete-history',
      initiatedBy: 'operator-01',
      occurredAt: FIRST_TIME,
    });

    expect(persistence.getLifecycle().slice(0, 2)).toEqual(['uow.begin', 'profiles.findById']);
    expect(interaction.type).toBe(ContactInteractionType.OutboundRequest);
    expect(interaction.status).toBe(ContactInteractionStatus.RequestPending);
    expect(persistence.committedContactInteractions()).toEqual([interaction]);
    expect(persistence.committedEventTypes()).toEqual(['contact.request-pending']);
  });

  it('uses only the current review projection and does not invent missing decisions', () => {
    const cases = [
      {
        label: 'complete',
        profileId: 'profile-complete-review',
        provenance: { kind: 'complete' } as const,
        priorDecision: createDecision({
          id: 'complete-prior-approved',
          profileId: 'profile-complete-review',
          decision: ReviewStatus.Approved,
          reasonCode: ReviewReasonCode.Relevant,
          decidedAt: FIRST_TIME,
        }),
        expectedHistoryLength: 2,
      },
      {
        label: 'incomplete',
        profileId: 'profile-incomplete-review',
        provenance: {
          kind: 'incomplete',
          availableDecisions: [
            createDecision({
              id: 'incomplete-available-dnc',
              profileId: 'profile-incomplete-review',
              decision: ReviewStatus.DoNotContact,
              reasonCode: ReviewReasonCode.ContactNotDesired,
              decidedAt: FIRST_TIME,
            }),
          ],
        } as const,
        expectedHistoryLength: 0,
      },
      {
        label: 'projection-restored',
        profileId: 'profile-projection-restored-review',
        provenance: { kind: 'projection-restored' } as const,
        expectedHistoryLength: 0,
      },
    ];

    for (const testCase of cases) {
      const persistence = new B4ApplicationPersistenceFake();
      const review = testCase.priorDecision
        ? ProfileReview.fromHistory(testCase.profileId, [testCase.priorDecision])
        : ProfileReview.restoreProjection(testCase.profileId, ReviewStatus.Approved);
      const profile = createProfile(testCase.profileId, ReviewStatus.Approved, review);
      persistence.seedProfile({ profile, reviewHistory: testCase.provenance });
      const decision = createDecision({
        id: `new-${testCase.label}-decision`,
        profileId: testCase.profileId,
        decision: ReviewStatus.Rejected,
        reasonCode: ReviewReasonCode.NotRelevant,
        decidedAt: SECOND_TIME,
      });

      const updated = new RecordReviewDecision(persistence).execute(decision);

      expect(updated.profile.reviewStatus, testCase.label).toBe(ReviewStatus.Rejected);
      expect(updated.profile.review.history, testCase.label).toHaveLength(
        testCase.expectedHistoryLength,
      );
      if (testCase.label === 'complete') {
        expect(updated.reviewHistory).toEqual({ kind: 'complete' });
        expect(updated.profile.review.history.at(-1)).toEqual(decision);
        continue;
      }

      expect(updated.reviewHistory.kind, testCase.label).toBe('incomplete');
      if (updated.reviewHistory.kind === 'incomplete') {
        expect(
          updated.reviewHistory.availableDecisions.map((available) => available.id),
          testCase.label,
        ).toContain(decision.id);
      }

      const restored = persistence.execute((transaction) =>
        transaction.profiles.findById(testCase.profileId),
      );
      expect(restored.kind, testCase.label).toBe('found');
      if (restored.kind === 'found') {
        expect(restored.snapshot.reviewHistory.kind, testCase.label).toBe('incomplete');
        expect(restored.snapshot.profile.review.history, testCase.label).toHaveLength(0);
        if (restored.snapshot.reviewHistory.kind === 'incomplete') {
          expect(
            restored.snapshot.reviewHistory.availableDecisions.map((available) => available.id),
            testCase.label,
          ).toContain(decision.id);
          const representedDecisionIds = new Set(
            restored.snapshot.profile.review.history.map((known) => known.id),
          );
          expect(
            restored.snapshot.reviewHistory.availableDecisions.some((available) =>
              representedDecisionIds.has(available.id),
            ),
            testCase.label,
          ).toBe(false);
        }
      }
    }
  });

  it('blocks a new outbound request from the current DNC projection', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const profile = createSnapshot('profile-dnc-new-request', ReviewStatus.DoNotContact);
    persistence.seedProfile(profile);

    expect(() =>
      new StartOutboundRequest(persistence).execute({
        profileId: profile.profile.id,
        interactionId: 'new-request-after-dnc',
        initiatedBy: 'operator-01',
        occurredAt: FIRST_TIME,
      }),
    ).toThrow(DoNotContactBlockedError);
    expect(persistence.committedContactInteractions()).toHaveLength(0);
    expect(persistence.committedEventTypes()).toHaveLength(0);
  });

  it.each(['outbound', 'manual', 'review'] as const)(
    'fails safely for %s when the current profile state is unavailable',
    (operation) => {
      const persistence = new B4ApplicationPersistenceFake();
      persistence.markStateUnavailable('profile-state-unavailable');

      let thrown: unknown;
      try {
        if (operation === 'outbound') {
          new StartOutboundRequest(persistence).execute({
            profileId: 'profile-state-unavailable',
            interactionId: 'unavailable-outbound',
            initiatedBy: 'operator-01',
            occurredAt: FIRST_TIME,
          });
        } else if (operation === 'manual') {
          new RecordManualConnection(persistence).execute({
            profileId: 'profile-state-unavailable',
            interactionId: 'unavailable-manual',
            initiatedBy: 'operator-01',
            occurredAt: FIRST_TIME,
          });
        } else {
          new RecordReviewDecision(persistence).execute(
            createDecision({
              id: 'unavailable-review',
              profileId: 'profile-state-unavailable',
            }),
          );
        }
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(ApplicationError);
      expect((thrown as ApplicationError).code).toBe('PROFILE_STATE_UNAVAILABLE');
      expect(persistence.committedEventTypes()).toHaveLength(0);
      expect(persistence.committedContactInteractions()).toHaveLength(0);
      expect(persistence.committedReviewDecisions()).toHaveLength(0);
    },
  );

  it('allows only an exact retry of a persisted pending request while DNC is active', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const approved = createSnapshot('profile-retry-became-dnc', ReviewStatus.Approved);
    persistence.seedProfile(approved);
    const command = {
      profileId: approved.profile.id,
      interactionId: 'contact-retry-after-dnc',
      initiatedBy: 'operator-01',
      occurredAt: FIRST_TIME,
    };
    const original = new StartOutboundRequest(persistence).execute(command);
    const writesAfterFirstCall = { ...persistence.writes };

    persistence.seedProfile(createSnapshot(approved.profile.id, ReviewStatus.DoNotContact));
    const retry = new StartOutboundRequest(persistence).execute({
      profileId: ` ${command.profileId} `,
      interactionId: ` ${command.interactionId} `,
      initiatedBy: ` ${command.initiatedBy} `,
      occurredAt: '2026-06-01T07:00:00-05:00',
    });

    expect(retry).toEqual(original);
    expect(persistence.writes).toEqual(writesAfterFirstCall);
    expect(persistence.committedContactInteractions()).toEqual([original]);
    expect(persistence.committedEventTypes()).toEqual(['contact.request-pending']);
  });

  it('allows an exact historical retry after the persisted outbound interaction advanced under DNC', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const approved = createSnapshot('profile-advanced-retry-became-dnc', ReviewStatus.Approved);
    persistence.seedProfile(approved);
    const command = {
      profileId: approved.profile.id,
      interactionId: 'advanced-contact-retry-after-dnc',
      initiatedBy: 'operator-01',
      occurredAt: FIRST_TIME,
    };
    const initial = new StartOutboundRequest(persistence).execute(command);
    const advanced = initial.establishConnection({ occurredAt: SECOND_TIME });
    persistence.execute((transaction) => {
      expect(transaction.contactInteractions.saveTransition(initial, advanced)).toBe('updated');
    });
    persistence.seedProfile(createSnapshot(approved.profile.id, ReviewStatus.DoNotContact));
    const writesBeforeRetry = { ...persistence.writes };

    const retry = new StartOutboundRequest(persistence).execute(command);

    expect(retry).toEqual(advanced);
    expect(persistence.writes).toEqual(writesBeforeRetry);
    expect(persistence.committedContactInteractions()).toEqual([advanced]);
    expect(persistence.committedEventTypes()).toEqual(['contact.request-pending']);
  });

  it('conflicts when an interaction ID is reused with different content or another profile', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const firstProfile = createSnapshot('profile-idempotency-first', ReviewStatus.Approved);
    const secondProfile = createSnapshot('profile-idempotency-second', ReviewStatus.Approved);
    persistence.seedProfile(firstProfile);
    persistence.seedProfile(secondProfile);
    const originalCommand = {
      profileId: firstProfile.profile.id,
      interactionId: 'shared-contact-id',
      initiatedBy: 'operator-01',
      occurredAt: FIRST_TIME,
    };
    new StartOutboundRequest(persistence).execute(originalCommand);
    const writesAfterFirstCall = { ...persistence.writes };

    expect(() =>
      new StartOutboundRequest(persistence).execute({
        ...originalCommand,
        initiatedBy: 'operator-02',
      }),
    ).toThrow(IdempotencyConflictError);
    expect(() =>
      new StartOutboundRequest(persistence).execute({
        ...originalCommand,
        profileId: secondProfile.profile.id,
      }),
    ).toThrow(IdempotencyConflictError);
    expect(persistence.writes).toEqual(writesAfterFirstCall);
  });

  it('does not repeat review writes when the exact decision event is retried', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const profile = createSnapshot('profile-review-retry', ReviewStatus.PendingReview);
    persistence.seedProfile(profile);
    const decision = createDecision({
      id: 'idempotent-review-decision',
      profileId: profile.profile.id,
      decision: ReviewStatus.Approved,
      reasonCode: ReviewReasonCode.Relevant,
    });

    const first = new RecordReviewDecision(persistence).execute(decision);
    const writesAfterFirstCall = { ...persistence.writes };
    const retry = new RecordReviewDecision(persistence).execute(decision);

    expect(retry).toEqual(first);
    expect(retry.profile.reviewStatus).toBe(first.profile.reviewStatus);
    expect(retry.profile.review.history).toHaveLength(0);
    expect(retry.reviewHistory).toEqual(first.reviewHistory);
    expect(persistence.writes).toEqual(writesAfterFirstCall);
    expect(persistence.committedReviewDecisions()).toEqual([decision]);
    expect(persistence.committedEventTypes()).toEqual(['review.decision-recorded']);

    const reread = persistence.execute((transaction) =>
      transaction.profiles.findById(profile.profile.id),
    );
    expect(reread.kind).toBe('found');
    if (reread.kind === 'found') {
      expect(reread.snapshot.reviewHistory.kind).toBe('incomplete');
      expect(reread.snapshot.profile.review.history).toHaveLength(0);
      if (reread.snapshot.reviewHistory.kind === 'incomplete') {
        expect(reread.snapshot.reviewHistory.availableDecisions).toEqual([decision]);
      }
    }
  });

  it('keeps review event, history, and projection atomic when a later write fails', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const profile = createSnapshot('profile-review-rollback', ReviewStatus.PendingReview);
    persistence.seedProfile(profile);
    const decision = createDecision({
      id: 'review-rollback-decision',
      profileId: profile.profile.id,
      decision: ReviewStatus.Approved,
      reasonCode: ReviewReasonCode.Relevant,
    });
    persistence.failNextAt('profiles.update');

    expect(() => new RecordReviewDecision(persistence).execute(decision)).toThrow(
      'Injected failure at profiles.update.',
    );

    const restored = persistence.execute((transaction) =>
      transaction.profiles.findById(profile.profile.id),
    );
    expect(restored.kind).toBe('found');
    if (restored.kind === 'found') {
      expect(restored.snapshot.profile.reviewStatus).toBe(ReviewStatus.PendingReview);
      expect(restored.snapshot.profile.review.history).toHaveLength(0);
    }
    expect(persistence.committedReviewDecisions()).toHaveLength(0);
    expect(persistence.committedEventTypes()).toHaveLength(0);
  });

  it('records manual connection as an established manual fact, not outbound contact', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const profile = createSnapshot('profile-manual-dnc', ReviewStatus.DoNotContact);
    persistence.seedProfile(profile);

    const manual = new RecordManualConnection(persistence).execute({
      profileId: profile.profile.id,
      interactionId: 'manual-connection-on-dnc-profile',
      initiatedBy: 'operator-01',
      occurredAt: FIRST_TIME,
    });

    expect(manual.type).toBe(ContactInteractionType.ManualConnection);
    expect(manual.status).toBe(ContactInteractionStatus.ConnectionEstablished);
    expect(manual.history).toHaveLength(1);
    expect(persistence.committedEventTypes()).toEqual(['contact.connection-established']);
    expect(() => manual.cancelRequest({ occurredAt: SECOND_TIME })).toThrow(
      InvalidContactInteractionTransitionError,
    );
    expect(persistence.committedEventTypes()).not.toContain('contact.request-cancelled');
  });

  it('retries the exact manual connection event without repeating writes under DNC', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const profile = createSnapshot('profile-manual-retry-dnc', ReviewStatus.DoNotContact);
    persistence.seedProfile(profile);
    const command = {
      profileId: profile.profile.id,
      interactionId: 'manual-retry-under-dnc',
      initiatedBy: 'operator-01',
      occurredAt: FIRST_TIME,
    };
    const original = new RecordManualConnection(persistence).execute(command);
    const writesAfterFirstCall = { ...persistence.writes };

    const retry = new RecordManualConnection(persistence).execute(command);

    expect(retry).toEqual(original);
    expect(persistence.writes).toEqual(writesAfterFirstCall);
    expect(persistence.committedEventTypes()).toEqual(['contact.connection-established']);
  });

  it('retries a manual connection after it advanced to conversation under DNC', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const profile = createSnapshot('profile-manual-conversation-retry', ReviewStatus.DoNotContact);
    persistence.seedProfile(profile);
    const command = {
      profileId: profile.profile.id,
      interactionId: 'manual-conversation-retry-under-dnc',
      initiatedBy: 'operator-01',
      occurredAt: FIRST_TIME,
    };
    const initial = new RecordManualConnection(persistence).execute(command);
    const conversation = initial.startConversation({ occurredAt: SECOND_TIME });
    persistence.execute((transaction) => {
      expect(transaction.contactInteractions.saveTransition(initial, conversation)).toBe('updated');
    });
    const writesBeforeRetry = { ...persistence.writes };

    const retry = new RecordManualConnection(persistence).execute(command);

    expect(retry).toEqual(conversation);
    expect(persistence.writes).toEqual(writesBeforeRetry);
    expect(persistence.committedContactInteractions()).toEqual([conversation]);
    expect(persistence.committedEventTypes()).toEqual(['contact.connection-established']);
  });

  it('does not authorize using a stale externally-held profile when current state is DNC', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const staleApprovedSnapshot = createSnapshot(
      'profile-stale-external-state',
      ReviewStatus.Approved,
    );
    persistence.seedProfile(
      createSnapshot(staleApprovedSnapshot.profile.id, ReviewStatus.DoNotContact),
    );

    // The use-case command contains only profileId; authorization is read in the UoW.
    expect(() =>
      new StartOutboundRequest(persistence).execute({
        profileId: staleApprovedSnapshot.profile.id,
        interactionId: 'request-from-stale-profile',
        initiatedBy: 'operator-01',
        occurredAt: FIRST_TIME,
      }),
    ).toThrow(DoNotContactBlockedError);
    expect(persistence.committedContactInteractions()).toHaveLength(0);
  });
});

function createSnapshot(
  profileId: string,
  reviewStatus: ReviewStatus,
  reviewHistory: ProfileSnapshotProvenance = { kind: 'projection-restored' },
) {
  const profile = createProfile(
    profileId,
    reviewStatus,
    ProfileReview.restoreProjection(profileId, reviewStatus),
  );

  return { profile, reviewHistory };
}

type ProfileSnapshotProvenance =
  | { readonly kind: 'complete' }
  | {
      readonly kind: 'incomplete';
      readonly availableDecisions: readonly ReviewDecision[];
    }
  | { readonly kind: 'projection-restored' };

function createProfile(
  profileId: string,
  reviewStatus: ReviewStatus,
  review = ProfileReview.restoreProjection(profileId, reviewStatus),
): Profile {
  return Profile.create({
    id: profileId,
    identity: createIdentity(profileId),
    reviewStatus,
    review,
    firstSeenAt: '2026-01-01T12:00:00.000Z',
    lastEventAt: '2026-01-02T12:00:00.000Z',
  });
}

function createDecision(
  overrides: Partial<Parameters<typeof ReviewDecision.create>[0]> = {},
): ReviewDecision {
  return ReviewDecision.create({
    id: 'application-decision-01',
    profileId: 'application-profile-01',
    decision: ReviewStatus.Approved,
    reasonCode: ReviewReasonCode.Relevant,
    decidedBy: 'operator-01',
    decidedAt: FIRST_TIME,
    ...overrides,
  });
}

function createIdentity(externalId: string): ProfileIdentity {
  return ProfileIdentity.create(SocialPlatform.create('application-test-platform'), {
    externalId,
  });
}
