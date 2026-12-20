import { describe, expect, it } from 'vitest';
import { DoNotContactBlockedError } from '../../src/domain/errors/do-not-contact-blocked-error.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { DoNotContactPolicy } from '../../src/domain/services/do-not-contact-policy.js';
import { createDecision } from '../fixtures/domain-fixtures.js';

describe('DoNotContactPolicy', () => {
  it('blocks outbound proposals only for DoNotContact', () => {
    expect(DoNotContactPolicy.blocksOutboundProposal(ReviewStatus.DoNotContact)).toBe(true);
    expect(DoNotContactPolicy.blocksOutboundProposal(ReviewStatus.PendingReview)).toBe(false);
    expect(DoNotContactPolicy.blocksOutboundProposal(ReviewStatus.Approved)).toBe(false);
    expect(DoNotContactPolicy.blocksOutboundProposal(ReviewStatus.Rejected)).toBe(false);
  });

  it('throws DoNotContactBlockedError when asserting an outbound proposal', () => {
    expect(() =>
      DoNotContactPolicy.assertOutboundProposalAllowed(ReviewStatus.DoNotContact),
    ).toThrow(DoNotContactBlockedError);
    expect(() =>
      DoNotContactPolicy.assertOutboundProposalAllowed(ReviewStatus.Approved),
    ).not.toThrow();
    expect(() =>
      DoNotContactPolicy.assertOutboundProposalAllowed(ReviewStatus.PendingReview),
    ).not.toThrow();
    expect(() =>
      DoNotContactPolicy.assertOutboundProposalAllowed(ReviewStatus.Rejected),
    ).not.toThrow();

    try {
      DoNotContactPolicy.assertOutboundProposalAllowed(ReviewStatus.DoNotContact);
      throw new Error('Expected policy to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(DoNotContactBlockedError);
      expect((error as DoNotContactBlockedError).code).toBe('DO_NOT_CONTACT_BLOCKED');
    }
  });

  it('accepts only PendingReview decisions with RemoveDoNotContact as valid removals', () => {
    const validRemoval = createDecision({
      decision: ReviewStatus.PendingReview,
      reasonCode: ReviewReasonCode.RemoveDoNotContact,
    });
    const reopen = createDecision({
      decision: ReviewStatus.PendingReview,
      reasonCode: ReviewReasonCode.ReopenForReview,
    });
    const other = createDecision({
      decision: ReviewStatus.PendingReview,
      reasonCode: ReviewReasonCode.Other,
      note: 'Other reason',
    });
    const approved = createDecision({
      decision: ReviewStatus.Approved,
      reasonCode: ReviewReasonCode.Relevant,
    });

    expect(DoNotContactPolicy.isValidRemovalDecision(validRemoval)).toBe(true);
    expect(DoNotContactPolicy.isValidRemovalDecision(reopen)).toBe(false);
    expect(DoNotContactPolicy.isValidRemovalDecision(other)).toBe(false);
    expect(DoNotContactPolicy.isValidRemovalDecision(approved)).toBe(false);
  });
});
