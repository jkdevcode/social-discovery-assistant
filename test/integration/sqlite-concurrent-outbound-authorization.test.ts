import { describe, expect, it } from 'vitest';
import { RecordReviewDecision } from '../../src/application/use-cases/record-review-decision.js';
import { StartOutboundRequest } from '../../src/application/use-cases/start-outbound-request.js';
import { ProfileEvent } from '../../src/domain/entities/profile-event.js';
import { ReviewDecision } from '../../src/domain/entities/review-decision.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { DoNotContactBlockedError } from '../../src/domain/errors/do-not-contact-blocked-error.js';
import { PersistenceError } from '../../src/infrastructure/errors/persistence-error.js';
import { openSqliteDatabase } from '../../src/infrastructure/persistence/sqlite/database.js';
import { SqliteUnitOfWork } from '../../src/infrastructure/persistence/sqlite/sqlite-unit-of-work.js';
import { createIdentity } from '../fixtures/domain-fixtures.js';
import { createSqliteTestContext } from '../helpers/sqlite-test-context.js';

describe('SQLite concurrent outbound authorization', () => {
  it('serializes independent connections and rejects outbound using a stale approved snapshot after DNC', () => {
    const context = createSqliteTestContext();
    const secondDatabase = openSqliteDatabase(context.databasePath);
    // Make contention fail promptly; after the first transaction commits, the
    // second connection must be able to retry and record its decision.
    secondDatabase.pragma('busy_timeout = 0');
    const firstUnitOfWork = new SqliteUnitOfWork(context.database);
    const secondUnitOfWork = new SqliteUnitOfWork(secondDatabase);
    const profileId = 'sqlite-concurrent-dnc-profile';
    const identity = createIdentity(profileId);

    try {
      firstUnitOfWork.execute((transaction) => {
        expect(
          transaction.profileEvents.append(
            ProfileEvent.profileRegistered({
              identity,
              idempotencyKey: `register-${profileId}`,
              profileId,
              occurredAt: '2026-06-01T12:00:00.000Z',
            }),
          ).inserted,
        ).toBe(true);
      });

      const recordReviewFromFirst = new RecordReviewDecision(firstUnitOfWork);
      const recordReviewFromSecond = new RecordReviewDecision(secondUnitOfWork);
      recordReviewFromFirst.execute(
        createDecision(profileId, 'concurrent-approval', ReviewStatus.Approved),
      );

      const staleLookup = firstUnitOfWork.execute((transaction) =>
        transaction.profiles.findById(profileId),
      );
      expect(staleLookup.kind).toBe('found');
      if (staleLookup.kind !== 'found') {
        throw new Error('The approved profile was not found.');
      }
      const staleApprovedProfile = staleLookup.snapshot.profile;
      expect(staleApprovedProfile.reviewStatus).toBe(ReviewStatus.Approved);

      const doNotContactDecision = createDecision(
        profileId,
        'concurrent-dnc',
        ReviewStatus.DoNotContact,
      );
      let competingWrite: unknown;

      firstUnitOfWork.execute(() => {
        expect(context.database.inTransaction).toBe(true);
        expect(secondDatabase.inTransaction).toBe(false);

        try {
          recordReviewFromSecond.execute(doNotContactDecision);
        } catch (error) {
          competingWrite = error;
        }

        expect(competingWrite).toBeInstanceOf(PersistenceError);
        expect(context.database.inTransaction).toBe(true);
        expect(secondDatabase.inTransaction).toBe(false);
      });

      // The competing write failed while the first connection held its
      // BEGIN IMMEDIATE lock, but succeeds once that transaction is committed.
      expect(competingWrite).toBeInstanceOf(PersistenceError);
      expect(() => recordReviewFromSecond.execute(doNotContactDecision)).not.toThrow();

      const currentLookup = firstUnitOfWork.execute((transaction) =>
        transaction.profiles.findById(profileId),
      );
      expect(currentLookup.kind).toBe('found');
      if (currentLookup.kind !== 'found') {
        throw new Error('The profile updated by the second connection was not found.');
      }
      expect(currentLookup.snapshot.profile.reviewStatus).toBe(ReviewStatus.DoNotContact);
      expect(staleApprovedProfile.reviewStatus).toBe(ReviewStatus.Approved);

      const outbound = new StartOutboundRequest(firstUnitOfWork);
      expect(() =>
        outbound.execute({
          profileId,
          interactionId: 'outbound-after-concurrent-dnc',
          initiatedBy: 'sqlite-concurrency-operator',
          occurredAt: '2026-06-04T12:00:00.000Z',
        }),
      ).toThrow(DoNotContactBlockedError);

      const contactCount = context.database
        .prepare<[string], { readonly count: number }>(
          'SELECT COUNT(*) AS count FROM contact_interactions WHERE profile_id = ?',
        )
        .get(profileId);
      const outboundEventCount = context.database
        .prepare<[string], { readonly count: number }>(
          `SELECT COUNT(*) AS count
           FROM profile_events
           WHERE profile_id = ? AND event_type = 'contact.request-pending'`,
        )
        .get(profileId);
      expect(contactCount?.count).toBe(0);
      expect(outboundEventCount?.count).toBe(0);
    } finally {
      if (secondDatabase.open) {
        secondDatabase.close();
      }
      context.dispose();
    }
  });
});

function createDecision(profileId: string, id: string, decision: ReviewStatus): ReviewDecision {
  return ReviewDecision.create({
    id,
    profileId,
    decision,
    reasonCode:
      decision === ReviewStatus.DoNotContact
        ? ReviewReasonCode.ContactNotDesired
        : ReviewReasonCode.Relevant,
    decidedBy: 'sqlite-concurrency-reviewer',
    decidedAt:
      decision === ReviewStatus.DoNotContact
        ? '2026-06-03T12:00:00.000Z'
        : '2026-06-02T12:00:00.000Z',
  });
}
