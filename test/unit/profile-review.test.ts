import { describe, expect, it } from 'vitest';
import { ProfileReview } from '../../src/domain/entities/profile-review.js';
import { ReviewDecision } from '../../src/domain/entities/review-decision.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { InvalidProfileReviewError } from '../../src/domain/errors/invalid-profile-review-error.js';
import { InvalidReviewTransitionError } from '../../src/domain/errors/invalid-review-transition-error.js';
import { createDecision } from '../fixtures/domain-fixtures.js';

function approve(decidedAt = '2026-06-01T12:00:00.000Z', id = 'decision-approve'): ReviewDecision {
  return createDecision({
    id,
    decision: ReviewStatus.Approved,
    reasonCode: ReviewReasonCode.Relevant,
    decidedAt,
  });
}

function reject(decidedAt = '2026-06-01T12:00:00.000Z', id = 'decision-reject'): ReviewDecision {
  return createDecision({
    id,
    decision: ReviewStatus.Rejected,
    reasonCode: ReviewReasonCode.NotRelevant,
    decidedAt,
  });
}

function doNotContact(decidedAt = '2026-06-01T12:00:00.000Z', id = 'decision-dnc'): ReviewDecision {
  return createDecision({
    id,
    decision: ReviewStatus.DoNotContact,
    reasonCode: ReviewReasonCode.ContactNotDesired,
    decidedAt,
  });
}

function reopen(
  decidedAt: string,
  id = 'decision-reopen',
  reasonCode: ReviewReasonCode = ReviewReasonCode.ReopenForReview,
): ReviewDecision {
  return createDecision({
    id,
    decision: ReviewStatus.PendingReview,
    reasonCode,
    decidedAt,
  });
}

describe('ProfileReview', () => {
  it('starts in PendingReview with empty history', () => {
    const review = ProfileReview.start('  profile-01  ');

    expect(review.profileId).toBe('profile-01');
    expect(review.currentStatus).toBe(ReviewStatus.PendingReview);
    expect(review.history).toEqual([]);
    expect(review.isDoNotContact).toBe(false);
  });

  it('rejects an invalid profile ID when starting', () => {
    expect(() => ProfileReview.start(' ')).toThrow(InvalidProfileReviewError);
  });

  it('projects the latest decision while retaining earlier decisions in history', () => {
    const started = ProfileReview.start('profile-01');
    const approved = started.record(approve());
    const rejected = approved.record(reject('2026-06-02T12:00:00.000Z'));
    const blocked = rejected.record(doNotContact('2026-06-03T12:00:00.000Z'));

    expect(started.history).toHaveLength(0);
    expect(approved.currentStatus).toBe(ReviewStatus.Approved);
    expect(approved.history).toHaveLength(1);
    expect(rejected.currentStatus).toBe(ReviewStatus.Rejected);
    expect(rejected.history.map((decision) => decision.id)).toEqual([
      'decision-approve',
      'decision-reject',
    ]);
    expect(blocked.currentStatus).toBe(ReviewStatus.DoNotContact);
    expect(blocked.isDoNotContact).toBe(true);
    expect(blocked.history.map((decision) => decision.decision)).toEqual([
      ReviewStatus.Approved,
      ReviewStatus.Rejected,
      ReviewStatus.DoNotContact,
    ]);
    expect(blocked.history).not.toBe(rejected.history);
  });

  it('prevents external mutation of decisions and the retained history', () => {
    const decision = approve();
    const review = ProfileReview.start('profile-01').record(decision);

    expect(Object.isFrozen(decision)).toBe(true);
    expect(Object.isFrozen(review)).toBe(true);
    expect(Object.isFrozen(review.history)).toBe(true);
    expect(() => (review.history as ReviewDecision[]).push(reject())).toThrow();
    expect(review.history).toHaveLength(1);
    expect(review.currentStatus).toBe(ReviewStatus.Approved);
  });

  it('allows normal review changes between non-DoNotContact statuses', () => {
    const approved = ProfileReview.start('profile-01').record(approve());
    const reopened = approved.record(reopen('2026-06-02T12:00:00.000Z'));
    const rejectedFromReopened = reopened.record(reject('2026-06-03T12:00:00.000Z'));
    const approvedAgain = rejectedFromReopened.record(approve('2026-06-04T12:00:00.000Z'));

    expect(reopened.currentStatus).toBe(ReviewStatus.PendingReview);
    expect(rejectedFromReopened.currentStatus).toBe(ReviewStatus.Rejected);
    expect(approvedAgain.currentStatus).toBe(ReviewStatus.Approved);
    expect(approvedAgain.history).toHaveLength(4);
  });

  it('rejects decisions that do not change the current review status', () => {
    const started = ProfileReview.start('profile-01');
    const approved = started.record(approve());

    expect(() => started.record(reopen('2026-06-02T12:00:00.000Z'))).toThrow(
      InvalidReviewTransitionError,
    );
    expect(() =>
      approved.record(approve('2026-06-02T12:00:00.000Z', 'decision-approve-2')),
    ).toThrow(InvalidReviewTransitionError);
  });

  it('blocks all transitions from DoNotContact except explicit removal to PendingReview', () => {
    const blocked = ProfileReview.start('profile-01').record(doNotContact());

    expect(() => blocked.record(approve('2026-06-02T12:00:00.000Z'))).toThrow(
      InvalidReviewTransitionError,
    );
    expect(() => blocked.record(reject('2026-06-02T12:00:00.000Z'))).toThrow(
      InvalidReviewTransitionError,
    );
    expect(() => blocked.record(reopen('2026-06-02T12:00:00.000Z'))).toThrow(
      InvalidReviewTransitionError,
    );
    expect(() =>
      blocked.record(doNotContact('2026-06-02T12:00:00.000Z', 'decision-dnc-2')),
    ).toThrow(InvalidReviewTransitionError);
    expect(() =>
      blocked.record(
        createDecision({
          id: 'decision-other',
          decision: ReviewStatus.PendingReview,
          reasonCode: ReviewReasonCode.Other,
          note: 'Trying to bypass removal reason',
          decidedAt: '2026-06-02T12:00:00.000Z',
        }),
      ),
    ).toThrow(InvalidReviewTransitionError);
  });

  it('removes DoNotContact only with an explicit RemoveDoNotContact decision and keeps history', () => {
    const blocked = ProfileReview.start('profile-01').record(doNotContact());
    const removal = reopen(
      '2026-06-02T12:00:00.000Z',
      'decision-remove-dnc',
      ReviewReasonCode.RemoveDoNotContact,
    );
    const removed = blocked.record(removal);

    expect(removed.currentStatus).toBe(ReviewStatus.PendingReview);
    expect(removed.isDoNotContact).toBe(false);
    expect(removed.history.map((decision) => decision.decision)).toEqual([
      ReviewStatus.DoNotContact,
      ReviewStatus.PendingReview,
    ]);
    expect(removed.history[0]?.reasonCode).toBe(ReviewReasonCode.ContactNotDesired);
    expect(removed.history[1]?.reasonCode).toBe(ReviewReasonCode.RemoveDoNotContact);
    expect(removed.record(approve('2026-06-03T12:00:00.000Z')).currentStatus).toBe(
      ReviewStatus.Approved,
    );
  });

  it('rejects RemoveDoNotContact when DoNotContact is not active', () => {
    const review = ProfileReview.start('profile-01');
    const removal = reopen(
      '2026-06-01T12:00:00.000Z',
      'decision-remove-dnc',
      ReviewReasonCode.RemoveDoNotContact,
    );

    expect(() => review.record(removal)).toThrow(InvalidReviewTransitionError);

    const approved = review.record(approve());
    expect(() => approved.record(removal)).toThrow(InvalidReviewTransitionError);
  });

  it('requires chronological decisions and matching profile IDs', () => {
    const approved = ProfileReview.start('profile-01').record(approve('2026-06-02T12:00:00.000Z'));

    expect(() => approved.record(reject('2026-06-01T12:00:00.000Z', 'decision-earlier'))).toThrow(
      InvalidReviewTransitionError,
    );
    expect(() =>
      approved.record(
        createDecision({
          id: 'decision-other-profile',
          profileId: 'profile-02',
          decision: ReviewStatus.Rejected,
          reasonCode: ReviewReasonCode.NotRelevant,
          decidedAt: '2026-06-03T12:00:00.000Z',
        }),
      ),
    ).toThrow(InvalidReviewTransitionError);

    const sameTimestamp = approved.record(reject('2026-06-02T12:00:00.000Z'));
    expect(sameTimestamp.currentStatus).toBe(ReviewStatus.Rejected);
  });

  it('rejects non-decision inputs', () => {
    const review = ProfileReview.start('profile-01');

    expect(() => review.record({} as unknown as ReviewDecision)).toThrow(InvalidProfileReviewError);
    expect(() =>
      ProfileReview.fromHistory('profile-01', [{} as unknown as ReviewDecision]),
    ).toThrow(InvalidProfileReviewError);
    expect(() =>
      ProfileReview.fromHistory('profile-01', {} as unknown as readonly ReviewDecision[]),
    ).toThrow(InvalidProfileReviewError);
  });

  it('reconstructs and validates review history', () => {
    const history = [
      approve('2026-06-01T12:00:00.000Z'),
      reject('2026-06-02T12:00:00.000Z'),
      doNotContact('2026-06-03T12:00:00.000Z'),
      reopen(
        '2026-06-04T12:00:00.000Z',
        'decision-remove-dnc',
        ReviewReasonCode.RemoveDoNotContact,
      ),
    ];
    const review = ProfileReview.fromHistory('profile-01', history);

    expect(review.currentStatus).toBe(ReviewStatus.PendingReview);
    expect(review.history).toEqual(history);
    expect(ProfileReview.fromHistory('profile-01', []).currentStatus).toBe(
      ReviewStatus.PendingReview,
    );
    expect(() =>
      ProfileReview.fromHistory('profile-01', [
        doNotContact(),
        approve('2026-06-02T12:00:00.000Z'),
      ]),
    ).toThrow(InvalidReviewTransitionError);
    expect(() =>
      ProfileReview.fromHistory('profile-01', [
        reject('2026-06-02T12:00:00.000Z'),
        approve('2026-06-01T12:00:00.000Z', 'decision-approve-earlier'),
      ]),
    ).toThrow(InvalidReviewTransitionError);
    expect(() => ProfileReview.fromHistory('profile-other', [approve()])).toThrow(
      InvalidReviewTransitionError,
    );
  });
});
