import type { ReviewDecision } from '../entities/review-decision.js';
import { ReviewReasonCode } from '../enums/review-reason-code.js';
import { ReviewStatus, type ReviewDecisionType } from '../enums/review-status.js';
import { DoNotContactBlockedError } from '../errors/do-not-contact-blocked-error.js';

/**
 * Pure policy for DoNotContact:
 * - blocks new outbound proposals;
 * - only an explicit PendingReview decision with RemoveDoNotContact removes it.
 */
export class DoNotContactPolicy {
  public static blocksOutboundProposal(reviewStatus: ReviewDecisionType): boolean {
    return reviewStatus === ReviewStatus.DoNotContact;
  }

  public static assertOutboundProposalAllowed(reviewStatus: ReviewDecisionType): void {
    if (DoNotContactPolicy.blocksOutboundProposal(reviewStatus)) {
      throw new DoNotContactBlockedError();
    }
  }

  public static isValidRemovalDecision(decision: ReviewDecision): boolean {
    return (
      decision.decision === ReviewStatus.PendingReview &&
      decision.reasonCode === ReviewReasonCode.RemoveDoNotContact
    );
  }
}
