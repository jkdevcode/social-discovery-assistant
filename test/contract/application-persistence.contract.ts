import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  ApplicationUnitOfWork,
  ApplicationTransaction,
} from '../../src/application/ports/application-unit-of-work.js';
import type { ProfileSnapshot } from '../../src/application/dto/profile-snapshot.js';
import { ContactInteraction } from '../../src/domain/entities/contact-interaction.js';
import { Profile } from '../../src/domain/entities/profile.js';
import { ProfileEvent } from '../../src/domain/entities/profile-event.js';
import { ProfileReview } from '../../src/domain/entities/profile-review.js';
import { ReviewDecision } from '../../src/domain/entities/review-decision.js';
import { ContactInteractionStatus } from '../../src/domain/enums/contact-interaction-status.js';
import { ContactInteractionType } from '../../src/domain/enums/contact-interaction-type.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { ProfileAlias } from '../../src/domain/value-objects/profile-alias.js';
import { ProfileIdentity } from '../../src/domain/value-objects/profile-identity.js';
import { SocialPlatform } from '../../src/domain/value-objects/social-platform.js';

/**
 * Test-only setup and observation points required by the reusable persistence
 * contracts. `isTransactionActive` must inspect the connection/state that the
 * supplied UoW will use, including at callback entry before its first read.
 */
export interface ApplicationPersistenceContractAdapter {
  readonly unitOfWork: ApplicationUnitOfWork;
  seedProfile(snapshot: ProfileSnapshot): void;
  seedUnrestorableContactInteraction(profileId: string, interactionId: string): void;
  isTransactionActive(): boolean;
  dispose(): void;
}

export function registerApplicationPersistenceContracts(
  createAdapter: () => ApplicationPersistenceContractAdapter,
): void {
  describe('Application persistence contracts', () => {
    let adapter: ApplicationPersistenceContractAdapter | undefined;

    beforeEach(() => {
      adapter = createAdapter();
    });

    afterEach(() => {
      adapter?.dispose();
      adapter = undefined;
    });

    function currentAdapter(): ApplicationPersistenceContractAdapter {
      if (adapter === undefined) {
        throw new Error('Application persistence contract adapter is not initialized.');
      }

      return adapter;
    }

    function execute<T>(work: (transaction: ApplicationTransaction) => T): T {
      const unitOfWork = currentAdapter().unitOfWork;
      const executeSynchronousCallback = unitOfWork.execute as unknown as <R>(
        synchronousWork: (transaction: ApplicationTransaction) => R,
      ) => R;
      return executeSynchronousCallback.call(unitOfWork, work) as T;
    }

    it('opens the outer transaction before the callback can perform its first read', () => {
      const testAdapter = currentAdapter();
      const snapshot = createPendingSnapshot();
      testAdapter.seedProfile(snapshot);

      execute((transaction) => {
        expect(testAdapter.isTransactionActive()).toBe(true);
        expect(transaction.profiles.findById(snapshot.profile.id).kind).toBe('found');
      });

      expect(testAdapter.isTransactionActive()).toBe(false);
    });

    it('keeps complete, incomplete, and projection-restored review provenance distinct', () => {
      const snapshots = createProvenanceSnapshots();
      const testAdapter = currentAdapter();

      for (const snapshot of snapshots) {
        testAdapter.seedProfile(snapshot);
      }

      const results = execute((transaction) =>
        snapshots.map((snapshot) => transaction.profiles.findById(snapshot.profile.id)),
      );

      expect(results.map((result) => result.kind)).toEqual(['found', 'found', 'found']);

      for (const [index, expected] of snapshots.entries()) {
        const result = results[index];
        expect(result?.kind).toBe('found');

        if (result?.kind !== 'found') {
          continue;
        }

        expect(result.snapshot.profile.reviewStatus).toBe(expected.profile.reviewStatus);
        expect(result.snapshot.reviewHistory).toEqual(expected.reviewHistory);
        expect(result.snapshot.profile.review.history).toEqual(expected.profile.review.history);
      }

      const incomplete = results[1];
      const projectionRestored = results[2];
      if (incomplete?.kind === 'found' && projectionRestored?.kind === 'found') {
        expect(incomplete.snapshot.profile.reviewStatus).toBe(ReviewStatus.Approved);
        expect(incomplete.snapshot.reviewHistory.kind).toBe('incomplete');
        expect(incomplete.snapshot.profile.review.history).toHaveLength(0);
        if (incomplete.snapshot.reviewHistory.kind === 'incomplete') {
          const projectedDecisionIds = new Set(
            incomplete.snapshot.profile.review.history.map((decision) => decision.id),
          );
          expect(
            incomplete.snapshot.reviewHistory.availableDecisions.some((decision) =>
              projectedDecisionIds.has(decision.id),
            ),
          ).toBe(false);
        }
        expect(projectionRestored.snapshot.profile.reviewStatus).toBe(ReviewStatus.DoNotContact);
        expect(projectionRestored.snapshot.reviewHistory).toEqual({
          kind: 'projection-restored',
        });
        expect(projectionRestored.snapshot.profile.review.history).toHaveLength(0);
      }
    });

    it('updates review-history provenance when real decisions are recorded', () => {
      const cases = createReviewHistoryTransitionCases();
      const testAdapter = currentAdapter();

      for (const testCase of cases) {
        testAdapter.seedProfile(testCase.snapshot);
        execute((transaction) => {
          const lookup = transaction.profiles.findById(testCase.snapshot.profile.id);
          if (lookup.kind !== 'found') {
            throw new Error('Seeded profile was not found.');
          }
          expect(
            transaction.profileEvents.append(
              ProfileEvent.reviewDecisionRecorded({
                identity: lookup.snapshot.profile.identity,
                idempotencyKey: testCase.decision.id,
                decision: testCase.decision,
              }),
            ).inserted,
          ).toBe(true);
          expect(transaction.reviewDecisions.record(testCase.decision)).toBe('inserted');
          const nextReview = lookup.snapshot.profile.review.record(testCase.decision);
          const nextProfile = lookup.snapshot.profile.applyReview(nextReview);
          expect(transaction.profiles.update(lookup.snapshot, nextProfile)).toBe('updated');
        });

        const restored = execute((transaction) =>
          transaction.profiles.findById(testCase.snapshot.profile.id),
        );
        expect(restored.kind).toBe('found');
        if (restored.kind !== 'found') {
          continue;
        }

        if (testCase.expectedKind === 'incomplete') {
          expect(restored.snapshot.reviewHistory.kind).toBe('incomplete');
          expect(restored.snapshot.reviewHistory.kind).not.toBe('complete');
          expect(restored.snapshot.profile.review.history).toHaveLength(0);
          if (restored.snapshot.reviewHistory.kind === 'incomplete') {
            expect(
              restored.snapshot.reviewHistory.availableDecisions.map((decision) => decision.id),
            ).toContain(testCase.decision.id);
            const reviewHistoryIds = new Set(
              restored.snapshot.profile.review.history.map((decision) => decision.id),
            );
            expect(
              restored.snapshot.reviewHistory.availableDecisions.some((decision) =>
                reviewHistoryIds.has(decision.id),
              ),
            ).toBe(false);
          }
        } else {
          expect(restored.snapshot.reviewHistory).toEqual({ kind: 'complete' });
          expect(restored.snapshot.profile.review.history).toHaveLength(2);
          expect(restored.snapshot.profile.review.history.at(-1)).toEqual(testCase.decision);
        }
      }
    });

    it('finds profiles by ID and identity and only updates the expected profile', () => {
      const snapshot = createPendingSnapshot();
      currentAdapter().seedProfile(snapshot);

      const byId = execute((transaction) => transaction.profiles.findById(snapshot.profile.id));
      const byIdentity = execute((transaction) =>
        transaction.profiles.findByIdentity(snapshot.profile.identity),
      );

      expect(byId.kind).toBe('found');
      expect(byIdentity.kind).toBe('found');
      if (byId.kind !== 'found' || byIdentity.kind !== 'found') {
        return;
      }

      expect(byId.snapshot.profile.id).toBe(snapshot.profile.id);
      expect(byIdentity.snapshot.profile.id).toBe(snapshot.profile.id);

      const identitySwap = Profile.create({
        id: snapshot.profile.id,
        identity: createIdentity('other-contract-account'),
        review: snapshot.profile.review,
        reviewStatus: snapshot.profile.reviewStatus,
        firstSeenAt: snapshot.profile.firstSeenAt,
        lastEventAt: snapshot.profile.lastEventAt,
      });

      const identitySwapResult = execute((transaction) =>
        transaction.profiles.update(byId.snapshot, identitySwap),
      );
      expect(identitySwapResult).toBe('conflict');

      const archived = snapshot.profile.archive();
      const updateResult = execute((transaction) => {
        const current = transaction.profiles.findById(snapshot.profile.id);
        return current.kind === 'found'
          ? transaction.profiles.update(current.snapshot, archived)
          : 'conflict';
      });
      expect(updateResult).toBe('updated');

      const staleResult = execute((transaction) =>
        transaction.profiles.update(byId.snapshot, snapshot.profile.addAlias(createAlias())),
      );
      expect(staleResult).toBe('conflict');
    });

    it('records review decisions idempotently and conflicts on decision ID reuse', () => {
      const approved = createDecision({
        id: 'contract-review-idempotent',
        decision: ReviewStatus.Approved,
        reasonCode: ReviewReasonCode.Relevant,
      });
      const changedContent = createDecision({
        id: approved.id,
        decision: ReviewStatus.Approved,
        reasonCode: ReviewReasonCode.Relevant,
        decidedBy: 'another-operator',
      });
      currentAdapter().seedProfile(createPendingSnapshot(approved.profileId));

      expect(execute((transaction) => transaction.reviewDecisions.record(approved))).toBe(
        'inserted',
      );
      expect(execute((transaction) => transaction.reviewDecisions.record(approved))).toBe(
        'already-present',
      );
      expect(execute((transaction) => transaction.reviewDecisions.record(changedContent))).toBe(
        'conflict',
      );
    });

    it('inserts and transitions contact interactions optimistically', () => {
      const interaction = ContactInteraction.recordManualConnection({
        id: 'contract-contact-01',
        profileId: 'contract-contact-profile',
        initiatedBy: 'contract-operator',
        occurredAt: '2026-06-01T12:00:00.000Z',
      });
      const conflictingInteraction = ContactInteraction.recordManualConnection({
        id: interaction.id,
        profileId: interaction.profileId,
        initiatedBy: 'different-operator',
        occurredAt: '2026-06-02T12:00:00.000Z',
      });
      currentAdapter().seedProfile(createPendingSnapshot(interaction.profileId));

      expect(
        execute((transaction) => transaction.contactInteractions.findById(interaction.id)),
      ).toBe(undefined);
      expect(execute((transaction) => transaction.contactInteractions.insert(interaction))).toBe(
        'inserted',
      );
      expect(execute((transaction) => transaction.contactInteractions.insert(interaction))).toBe(
        'already-present',
      );
      expect(
        execute((transaction) => transaction.contactInteractions.insert(conflictingInteraction)),
      ).toBe('conflict');

      const conversation = interaction.startConversation({
        occurredAt: '2026-06-02T12:00:00.000Z',
      });
      const transitionResult = execute((transaction) =>
        transaction.contactInteractions.saveTransition(interaction, conversation),
      );
      expect(transitionResult).toBe('updated');
      expect(
        execute((transaction) => transaction.contactInteractions.findById(interaction.id)),
      ).toEqual(conversation);
      expect(
        execute((transaction) =>
          transaction.contactInteractions.saveTransition(interaction, conversation),
        ),
      ).toBe('conflict');
      expect(
        execute((transaction) =>
          transaction.contactInteractions.findByProfileId(interaction.profileId),
        ),
      ).toEqual([conversation]);
      expect(conversation.type).toBe(ContactInteractionType.ManualConnection);
      expect(conversation.status).toBe(ContactInteractionStatus.ConversationStarted);
    });

    it('fails explicitly rather than hiding an unrestorable interaction history', () => {
      currentAdapter().seedUnrestorableContactInteraction(
        'contract-corrupt-contact-profile',
        'contract-corrupt-contact-id',
      );

      expect(() =>
        execute((transaction) =>
          transaction.contactInteractions.findById('contract-corrupt-contact-id'),
        ),
      ).toThrow();
      expect(() =>
        execute((transaction) =>
          transaction.contactInteractions.findByProfileId('contract-corrupt-contact-profile'),
        ),
      ).toThrow();
    });

    it('rolls back profile, review, interaction, and event writes as one unit', () => {
      const initial = createPendingSnapshot();
      currentAdapter().seedProfile(initial);

      const decision = createDecision({
        id: 'contract-rollback-review',
        profileId: initial.profile.id,
        decision: ReviewStatus.Approved,
        reasonCode: ReviewReasonCode.Relevant,
      });
      const nextProfile = initial.profile.applyReview(initial.profile.review.record(decision));
      const interaction = ContactInteraction.startOutboundRequest({
        id: 'contract-rollback-contact',
        profileId: initial.profile.id,
        profile: nextProfile,
        initiatedBy: 'contract-operator',
        occurredAt: '2026-06-02T12:00:00.000Z',
      });
      const reviewEvent = ProfileEvent.reviewDecisionRecorded({
        identity: initial.profile.identity,
        idempotencyKey: 'contract-rollback-review-event',
        decision,
      });
      const contactEvent = ProfileEvent.contactRequestPending({
        identity: initial.profile.identity,
        idempotencyKey: 'contract-rollback-contact-event',
        interaction,
      });
      const rollback = new Error('contract rollback');

      expect(() =>
        execute((transaction) => {
          const current = transaction.profiles.findById(initial.profile.id);
          if (current.kind !== 'found') {
            throw new Error('Seeded profile was not found.');
          }

          expect(transaction.profileEvents.append(reviewEvent).inserted).toBe(true);
          expect(transaction.reviewDecisions.record(decision)).toBe('inserted');
          expect(transaction.profiles.update(current.snapshot, nextProfile)).toBe('updated');
          expect(transaction.contactInteractions.insert(interaction)).toBe('inserted');
          expect(transaction.profileEvents.append(contactEvent).inserted).toBe(true);
          throw rollback;
        }),
      ).toThrow(rollback);

      const restored = execute((transaction) => transaction.profiles.findById(initial.profile.id));
      expect(restored.kind).toBe('found');
      if (restored.kind === 'found') {
        expect(restored.snapshot.profile.reviewStatus).toBe(ReviewStatus.PendingReview);
        expect(restored.snapshot.profile.review.history).toHaveLength(0);
      }
      expect(execute((transaction) => transaction.reviewDecisions.record(decision))).toBe(
        'inserted',
      );
      expect(
        execute((transaction) => transaction.contactInteractions.findById(interaction.id)),
      ).toBeUndefined();
      expect(execute((transaction) => transaction.contactInteractions.insert(interaction))).toBe(
        'inserted',
      );
      expect(execute((transaction) => transaction.profileEvents.append(reviewEvent).inserted)).toBe(
        true,
      );
      expect(
        execute((transaction) => transaction.profileEvents.append(contactEvent).inserted),
      ).toBe(true);
    });

    it('rejects a thenable callback without committing its preceding writes', () => {
      const snapshot = createPendingSnapshot();
      currentAdapter().seedProfile(snapshot);
      const decision = createDecision({
        id: 'contract-thenable-review',
        profileId: snapshot.profile.id,
      });

      const unsafeCallback = ((transaction: ApplicationTransaction) => {
        transaction.reviewDecisions.record(decision);
        return Promise.resolve('must not commit');
      }) as never;

      expect(() => currentAdapter().unitOfWork.execute(unsafeCallback)).toThrow();
      expect(execute((transaction) => transaction.reviewDecisions.record(decision))).toBe(
        'inserted',
      );
      expect(currentAdapter().isTransactionActive()).toBe(false);
    });
  });

  describe('ProfileEventStore contract', () => {
    let adapter: ApplicationPersistenceContractAdapter | undefined;

    beforeEach(() => {
      adapter = createAdapter();
    });

    afterEach(() => {
      adapter?.dispose();
      adapter = undefined;
    });

    function execute<T>(work: (transaction: ApplicationTransaction) => T): T {
      if (adapter === undefined) {
        throw new Error('Application persistence contract adapter is not initialized.');
      }

      const executeSynchronousCallback = adapter.unitOfWork.execute as unknown as <R>(
        synchronousWork: (transaction: ApplicationTransaction) => R,
      ) => R;
      return executeSynchronousCallback.call(adapter.unitOfWork, work) as T;
    }

    it('appends exact retries once and conflicts on key reuse with different content or profile', () => {
      const snapshot = createPendingSnapshot();
      const otherSnapshot = createPendingSnapshot(
        'different-contract-profile-id',
        createIdentity('different-contract-profile'),
      );
      adapter?.seedProfile(snapshot);
      adapter?.seedProfile(otherSnapshot);
      const firstDecision = createDecision({
        id: 'contract-event-decision-01',
        profileId: snapshot.profile.id,
      });
      const firstEvent = ProfileEvent.reviewDecisionRecorded({
        identity: snapshot.profile.identity,
        idempotencyKey: 'contract-event-key-01',
        decision: firstDecision,
      });
      const changedDecision = createDecision({
        id: firstDecision.id,
        profileId: firstDecision.profileId,
        decidedBy: 'different-operator',
      });
      const changedEvent = ProfileEvent.reviewDecisionRecorded({
        identity: snapshot.profile.identity,
        idempotencyKey: firstEvent.idempotencyKey,
        decision: changedDecision,
      });
      const otherProfileEvent = ProfileEvent.reviewDecisionRecorded({
        identity: otherSnapshot.profile.identity,
        idempotencyKey: firstEvent.idempotencyKey,
        decision: createDecision({
          id: 'contract-event-decision-for-other-profile',
          profileId: otherSnapshot.profile.id,
        }),
      });

      const first = execute((transaction) => transaction.profileEvents.append(firstEvent));
      const retry = execute((transaction) => transaction.profileEvents.append(firstEvent));

      expect(first.inserted).toBe(true);
      expect(retry.inserted).toBe(false);
      expect(retry.profileId).toBe(first.profileId);
      expect(() =>
        execute((transaction) => transaction.profileEvents.append(changedEvent)),
      ).toThrow();
      expect(() =>
        execute((transaction) => transaction.profileEvents.append(otherProfileEvent)),
      ).toThrow();
    });

    it('registers strictly from payload.profileId and envelope identity, idempotently', () => {
      const identity = createIdentity('registration-contract-identity');
      const event = ProfileEvent.profileRegistered({
        identity,
        idempotencyKey: 'contract-registration-key',
        profileId: 'profile-id-from-registration-payload',
        occurredAt: '2026-06-01T12:00:00.000Z',
      });

      const first = execute((transaction) => transaction.profileEvents.append(event));
      const retry = execute((transaction) => transaction.profileEvents.append(event));
      const foundByEnvelopeIdentity = execute((transaction) =>
        transaction.profiles.findByIdentity(identity),
      );
      const foundByOtherIdentity = execute((transaction) =>
        transaction.profiles.findByIdentity(createIdentity('not-registration-identity')),
      );

      expect(first.inserted).toBe(true);
      expect(first.profileId).toBe('profile-id-from-registration-payload');
      expect(retry.inserted).toBe(false);
      expect(retry.profileId).toBe('profile-id-from-registration-payload');
      expect(foundByEnvelopeIdentity.kind).toBe('found');
      if (foundByEnvelopeIdentity.kind === 'found') {
        expect(foundByEnvelopeIdentity.snapshot.profile.id).toBe(
          'profile-id-from-registration-payload',
        );
        expect(foundByEnvelopeIdentity.snapshot.profile.identity.equals(identity)).toBe(true);
      }
      expect(foundByOtherIdentity.kind).toBe('not-found');

      const conflictingRegistration = ProfileEvent.profileRegistered({
        identity,
        idempotencyKey: 'different-registration-key',
        profileId: 'different-registration-payload-profile-id',
        occurredAt: '2026-06-02T12:00:00.000Z',
      });
      expect(() =>
        execute((transaction) => transaction.profileEvents.append(conflictingRegistration)),
      ).toThrow();
    });

    it('does not create a profile for another typed event with no registered identity', () => {
      const identity = createIdentity('typed-event-must-not-register');
      const event = ProfileEvent.reviewDecisionRecorded({
        identity,
        idempotencyKey: 'typed-event-must-not-register-key',
        decision: createDecision({
          id: 'typed-event-unregistered-decision',
          profileId: 'typed-event-missing-profile-id',
        }),
      });

      expect(() => execute((transaction) => transaction.profileEvents.append(event))).toThrow();
      expect(execute((transaction) => transaction.profiles.findByIdentity(identity)).kind).toBe(
        'not-found',
      );
    });

    it('rejects an event whose payload profileId disagrees with the profile identity', () => {
      const snapshot = createPendingSnapshot();
      const otherSnapshot = createPendingSnapshot(
        'other-profile-id-for-identity-mismatch',
        createIdentity('other-profile-identity-for-mismatch'),
      );
      adapter?.seedProfile(snapshot);
      adapter?.seedProfile(otherSnapshot);
      const mismatchedDecision = createDecision({
        id: 'contract-mismatched-decision',
        profileId: 'not-the-profile-id',
      });
      const mismatchedEvent = ProfileEvent.reviewDecisionRecorded({
        identity: snapshot.profile.identity,
        idempotencyKey: 'contract-mismatched-profile-id',
        decision: mismatchedDecision,
      });

      expect(() =>
        execute((transaction) => transaction.profileEvents.append(mismatchedEvent)),
      ).toThrow();

      const mismatchedIdentityEvent = ProfileEvent.reviewDecisionRecorded({
        identity: otherSnapshot.profile.identity,
        idempotencyKey: 'contract-mismatched-envelope-identity',
        decision: createDecision({
          id: 'contract-mismatched-envelope-decision',
          profileId: snapshot.profile.id,
        }),
      });
      expect(() =>
        execute((transaction) => transaction.profileEvents.append(mismatchedIdentityEvent)),
      ).toThrow();
    });
  });
}

function createPendingSnapshot(
  profileId = 'contract-profile-01',
  identity = createIdentity(profileId),
): ProfileSnapshot {
  const profile = Profile.create({
    id: profileId,
    identity,
    reviewStatus: ReviewStatus.PendingReview,
    firstSeenAt: '2026-01-01T12:00:00.000Z',
    lastEventAt: '2026-01-01T12:00:00.000Z',
  });

  return {
    profile,
    reviewHistory: { kind: 'projection-restored' },
  };
}

function createProvenanceSnapshots(): readonly ProfileSnapshot[] {
  const completeDecision = createDecision({
    id: 'contract-complete-decision',
    profileId: 'contract-complete-profile',
    decision: ReviewStatus.Approved,
    reasonCode: ReviewReasonCode.Relevant,
  });
  const completeReview = ProfileReview.fromHistory(completeDecision.profileId, [completeDecision]);
  const completeProfile = Profile.create({
    id: completeDecision.profileId,
    identity: createIdentity(completeDecision.profileId),
    reviewStatus: ReviewStatus.Approved,
    review: completeReview,
    firstSeenAt: '2026-01-01T12:00:00.000Z',
    lastEventAt: completeDecision.decidedAt,
  });
  const incompleteProfile = Profile.create({
    id: 'contract-incomplete-profile',
    identity: createIdentity('contract-incomplete-profile'),
    reviewStatus: ReviewStatus.Approved,
    review: ProfileReview.restoreProjection('contract-incomplete-profile', ReviewStatus.Approved),
    firstSeenAt: '2026-01-01T12:00:00.000Z',
    lastEventAt: '2026-01-02T12:00:00.000Z',
  });
  const incompleteDecision = createDecision({
    id: 'contract-available-but-incomplete-decision',
    profileId: incompleteProfile.id,
    decision: ReviewStatus.Approved,
    reasonCode: ReviewReasonCode.Relevant,
    decidedAt: '2026-01-02T12:00:00.000Z',
  });
  const restoredDncProfile = Profile.create({
    id: 'contract-projection-restored-dnc',
    identity: createIdentity('contract-projection-restored-dnc'),
    reviewStatus: ReviewStatus.DoNotContact,
    review: ProfileReview.restoreProjection(
      'contract-projection-restored-dnc',
      ReviewStatus.DoNotContact,
    ),
    firstSeenAt: '2026-01-01T12:00:00.000Z',
    lastEventAt: '2026-01-02T12:00:00.000Z',
  });

  return [
    {
      profile: completeProfile,
      reviewHistory: { kind: 'complete' },
    },
    {
      profile: incompleteProfile,
      reviewHistory: { kind: 'incomplete', availableDecisions: [incompleteDecision] },
    },
    {
      profile: restoredDncProfile,
      reviewHistory: { kind: 'projection-restored' },
    },
  ];
}

interface ReviewHistoryTransitionCase {
  readonly snapshot: ProfileSnapshot;
  readonly decision: ReviewDecision;
  readonly expectedKind: 'complete' | 'incomplete';
}

function createReviewHistoryTransitionCases(): readonly ReviewHistoryTransitionCase[] {
  const completePriorDecision = createDecision({
    id: 'contract-transition-complete-prior',
    profileId: 'contract-transition-complete',
    decision: ReviewStatus.Approved,
    reasonCode: ReviewReasonCode.Relevant,
    decidedAt: '2026-06-01T12:00:00.000Z',
  });
  const completeProfile = Profile.create({
    id: completePriorDecision.profileId,
    identity: createIdentity(completePriorDecision.profileId),
    reviewStatus: ReviewStatus.Approved,
    review: ProfileReview.fromHistory(completePriorDecision.profileId, [completePriorDecision]),
    firstSeenAt: '2026-01-01T12:00:00.000Z',
    lastEventAt: completePriorDecision.decidedAt,
  });
  const incompleteProfile = Profile.create({
    id: 'contract-transition-incomplete',
    identity: createIdentity('contract-transition-incomplete'),
    reviewStatus: ReviewStatus.Approved,
    review: ProfileReview.restoreProjection(
      'contract-transition-incomplete',
      ReviewStatus.Approved,
    ),
    firstSeenAt: '2026-01-01T12:00:00.000Z',
    lastEventAt: '2026-01-02T12:00:00.000Z',
  });
  const incompleteAvailableDecision = createDecision({
    id: 'contract-transition-incomplete-available',
    profileId: incompleteProfile.id,
    decision: ReviewStatus.Approved,
    reasonCode: ReviewReasonCode.Relevant,
    decidedAt: '2026-01-02T12:00:00.000Z',
  });
  const projectionRestoredProfile = Profile.create({
    id: 'contract-transition-projection-restored',
    identity: createIdentity('contract-transition-projection-restored'),
    reviewStatus: ReviewStatus.Approved,
    review: ProfileReview.restoreProjection(
      'contract-transition-projection-restored',
      ReviewStatus.Approved,
    ),
    firstSeenAt: '2026-01-01T12:00:00.000Z',
    lastEventAt: '2026-01-02T12:00:00.000Z',
  });

  return [
    {
      snapshot: {
        profile: completeProfile,
        reviewHistory: { kind: 'complete' },
      },
      decision: createDecision({
        id: 'contract-transition-complete-new',
        profileId: completeProfile.id,
        decision: ReviewStatus.Rejected,
        reasonCode: ReviewReasonCode.NotRelevant,
        decidedAt: '2026-06-02T12:00:00.000Z',
      }),
      expectedKind: 'complete',
    },
    {
      snapshot: {
        profile: incompleteProfile,
        reviewHistory: {
          kind: 'incomplete',
          availableDecisions: [incompleteAvailableDecision],
        },
      },
      decision: createDecision({
        id: 'contract-transition-incomplete-new',
        profileId: incompleteProfile.id,
        decision: ReviewStatus.Rejected,
        reasonCode: ReviewReasonCode.NotRelevant,
        decidedAt: '2026-06-02T12:00:00.000Z',
      }),
      expectedKind: 'incomplete',
    },
    {
      snapshot: {
        profile: projectionRestoredProfile,
        reviewHistory: { kind: 'projection-restored' },
      },
      decision: createDecision({
        id: 'contract-transition-projection-restored-new',
        profileId: projectionRestoredProfile.id,
        decision: ReviewStatus.Rejected,
        reasonCode: ReviewReasonCode.NotRelevant,
        decidedAt: '2026-06-02T12:00:00.000Z',
      }),
      expectedKind: 'incomplete',
    },
  ];
}

function createDecision(
  overrides: Partial<Parameters<typeof ReviewDecision.create>[0]> = {},
): ReviewDecision {
  return ReviewDecision.create({
    id: 'contract-decision-01',
    profileId: 'contract-profile-01',
    decision: ReviewStatus.Approved,
    reasonCode: ReviewReasonCode.Relevant,
    decidedBy: 'contract-operator',
    decidedAt: '2026-06-01T12:00:00.000Z',
    ...overrides,
  });
}

function createIdentity(externalId: string): ProfileIdentity {
  return ProfileIdentity.create(SocialPlatform.create('contract-platform'), { externalId });
}

function createAlias() {
  return createProfileAlias();
}

function createProfileAlias() {
  return ProfileAlias.create(SocialPlatform.create('contract-platform'), {
    type: 'username',
    value: 'contract-historical-user',
    source: 'contract-test',
    recordedAt: '2026-06-01T12:00:00.000Z',
  });
}
