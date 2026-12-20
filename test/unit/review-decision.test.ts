import { describe, expect, it } from 'vitest';
import { ReviewDecision } from '../../src/domain/entities/review-decision.js';
import { ReviewDecisionProvenance } from '../../src/domain/enums/review-decision-provenance.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { InvalidReviewDecisionError } from '../../src/domain/errors/invalid-review-decision-error.js';

const BASE_INPUT = {
  id: 'decision-01',
  profileId: 'profile-01',
  decision: ReviewStatus.Approved,
  reasonCode: ReviewReasonCode.Relevant,
  decidedBy: 'operator-01',
  decidedAt: '2026-06-01T07:00:00-05:00',
} as const;

describe('ReviewDecision', () => {
  it('creates a normalized manual decision', () => {
    const decision = ReviewDecision.create({
      ...BASE_INPUT,
      id: '  decision-01  ',
      profileId: '  profile-01  ',
      decidedBy: '  operator-01  ',
    });

    expect(decision.id).toBe('decision-01');
    expect(decision.profileId).toBe('profile-01');
    expect(decision.decision).toBe(ReviewStatus.Approved);
    expect(decision.reasonCode).toBe(ReviewReasonCode.Relevant);
    expect(decision.note).toBeUndefined();
    expect(decision.decidedBy).toBe('operator-01');
    expect(decision.decidedAt).toBe('2026-06-01T12:00:00.000Z');
    expect(decision.provenance).toBe(ReviewDecisionProvenance.Manual);
  });

  it('supports a trimmed optional note and requires one for Other', () => {
    const withNote = ReviewDecision.create({
      ...BASE_INPUT,
      decision: ReviewStatus.Rejected,
      reasonCode: ReviewReasonCode.Other,
      note: '  Duplicate of another account  ',
      provenance: ReviewDecisionProvenance.Manual,
    });

    expect(withNote.note).toBe('Duplicate of another account');
    expect(() =>
      ReviewDecision.create({
        ...BASE_INPUT,
        reasonCode: ReviewReasonCode.Other,
      }),
    ).toThrow(InvalidReviewDecisionError);
    expect(() =>
      ReviewDecision.create({
        ...BASE_INPUT,
        reasonCode: ReviewReasonCode.Other,
        note: '   ',
      }),
    ).toThrow(InvalidReviewDecisionError);
  });

  it.each([
    [ReviewStatus.PendingReview, ReviewReasonCode.ReopenForReview, undefined],
    [ReviewStatus.PendingReview, ReviewReasonCode.RemoveDoNotContact, undefined],
    [ReviewStatus.Approved, ReviewReasonCode.Relevant, undefined],
    [ReviewStatus.Rejected, ReviewReasonCode.NotRelevant, undefined],
    [ReviewStatus.DoNotContact, ReviewReasonCode.ContactNotDesired, undefined],
    [ReviewStatus.Approved, ReviewReasonCode.Other, 'Manual override'],
    [ReviewStatus.Rejected, ReviewReasonCode.Other, 'Manual override'],
    [ReviewStatus.DoNotContact, ReviewReasonCode.Other, 'Manual override'],
    [ReviewStatus.PendingReview, ReviewReasonCode.Other, 'Manual override'],
  ] as const)('accepts %s with %s', (decision, reasonCode, note) => {
    const created = ReviewDecision.create({
      ...BASE_INPUT,
      decision,
      reasonCode,
      ...(note === undefined ? {} : { note }),
    });

    expect(created.decision).toBe(decision);
    expect(created.reasonCode).toBe(reasonCode);
  });

  it('rejects reason codes that are incompatible with the decision', () => {
    const cases = [
      { decision: ReviewStatus.Approved, reasonCode: ReviewReasonCode.NotRelevant },
      { decision: ReviewStatus.Approved, reasonCode: ReviewReasonCode.ContactNotDesired },
      { decision: ReviewStatus.Approved, reasonCode: ReviewReasonCode.ReopenForReview },
      { decision: ReviewStatus.Approved, reasonCode: ReviewReasonCode.RemoveDoNotContact },
      { decision: ReviewStatus.Rejected, reasonCode: ReviewReasonCode.Relevant },
      { decision: ReviewStatus.PendingReview, reasonCode: ReviewReasonCode.Relevant },
      { decision: ReviewStatus.DoNotContact, reasonCode: ReviewReasonCode.Relevant },
      { decision: ReviewStatus.DoNotContact, reasonCode: ReviewReasonCode.NotRelevant },
    ];

    for (const testCase of cases) {
      expect(() =>
        ReviewDecision.create({
          ...BASE_INPUT,
          decision: testCase.decision,
          reasonCode: testCase.reasonCode,
        }),
      ).toThrow(InvalidReviewDecisionError);
    }
  });

  it('rejects malformed decision metadata', () => {
    expect(() => ReviewDecision.create({ ...BASE_INPUT, id: ' ' })).toThrow(
      InvalidReviewDecisionError,
    );
    expect(() => ReviewDecision.create({ ...BASE_INPUT, profileId: ' ' })).toThrow(
      InvalidReviewDecisionError,
    );
    expect(() =>
      ReviewDecision.create({ ...BASE_INPUT, decision: 'bogus' as ReviewStatus }),
    ).toThrow(InvalidReviewDecisionError);
    expect(() =>
      ReviewDecision.create({ ...BASE_INPUT, reasonCode: 'bogus' as ReviewReasonCode }),
    ).toThrow(InvalidReviewDecisionError);
    expect(() => ReviewDecision.create({ ...BASE_INPUT, decidedBy: ' ' })).toThrow(
      InvalidReviewDecisionError,
    );
    expect(() => ReviewDecision.create({ ...BASE_INPUT, decidedAt: 'not-a-date' })).toThrow(
      InvalidReviewDecisionError,
    );
    expect(() =>
      ReviewDecision.create({
        ...BASE_INPUT,
        provenance: 'bogus' as ReviewDecisionProvenance,
      }),
    ).toThrow(InvalidReviewDecisionError);
    expect(() => ReviewDecision.create({ ...BASE_INPUT, note: ' ' })).toThrow(
      InvalidReviewDecisionError,
    );
    expect(() => ReviewDecision.create({ ...BASE_INPUT, note: 'bad\u0000note' })).toThrow(
      InvalidReviewDecisionError,
    );
    expect(() => ReviewDecision.create({ ...BASE_INPUT, note: 'a'.repeat(1001) })).toThrow(
      InvalidReviewDecisionError,
    );
  });
});
