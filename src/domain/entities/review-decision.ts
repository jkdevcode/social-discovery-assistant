import {
  isReviewDecisionProvenance,
  ReviewDecisionProvenance,
} from '../enums/review-decision-provenance.js';
import { isReviewReasonCode, ReviewReasonCode } from '../enums/review-reason-code.js';
import { isReviewStatus, ReviewStatus, type ReviewDecisionType } from '../enums/review-status.js';
import { InvalidReviewDecisionError } from '../errors/invalid-review-decision-error.js';
import { normalizeIsoTimestamp, normalizeRequiredText } from '../validation/domain-validation.js';

export interface ReviewDecisionInput {
  readonly id: string;
  readonly profileId: string;
  readonly decision: ReviewDecisionType;
  readonly reasonCode: ReviewReasonCode;
  readonly note?: string;
  readonly decidedBy: string;
  readonly decidedAt: string;
  readonly provenance?: ReviewDecisionProvenance;
}

const ALLOWED_REASON_CODES: Readonly<Record<ReviewDecisionType, readonly ReviewReasonCode[]>> = {
  [ReviewStatus.PendingReview]: [
    ReviewReasonCode.ReopenForReview,
    ReviewReasonCode.RemoveDoNotContact,
    ReviewReasonCode.Other,
  ],
  [ReviewStatus.Approved]: [ReviewReasonCode.Relevant, ReviewReasonCode.Other],
  [ReviewStatus.Rejected]: [ReviewReasonCode.NotRelevant, ReviewReasonCode.Other],
  [ReviewStatus.DoNotContact]: [ReviewReasonCode.ContactNotDesired, ReviewReasonCode.Other],
};

/**
 * Immutable record of a human review decision.
 * The latest decision is a projection; earlier ReviewDecision records stay in history.
 */
export class ReviewDecision {
  private constructor(
    public readonly id: string,
    public readonly profileId: string,
    public readonly decision: ReviewDecisionType,
    public readonly reasonCode: ReviewReasonCode,
    public readonly note: string | undefined,
    public readonly decidedBy: string,
    public readonly decidedAt: string,
    public readonly provenance: ReviewDecisionProvenance,
  ) {}

  public static create(input: ReviewDecisionInput): ReviewDecision {
    const id = normalizeRequiredText(input.id, 200);
    const profileId = normalizeRequiredText(input.profileId, 200);

    if (id === undefined) {
      throw new InvalidReviewDecisionError(
        'Review decision ID must contain 1 to 200 printable characters.',
      );
    }

    if (profileId === undefined) {
      throw new InvalidReviewDecisionError(
        'Review decision profile ID must contain 1 to 200 printable characters.',
      );
    }

    if (!isReviewStatus(input.decision)) {
      throw new InvalidReviewDecisionError('Review decision status is not supported.');
    }

    if (!isReviewReasonCode(input.reasonCode)) {
      throw new InvalidReviewDecisionError('Review decision reason code is not supported.');
    }

    const note = ReviewDecision.normalizeNote(input.note);
    const decidedBy = normalizeRequiredText(input.decidedBy, 100);
    const decidedAt = normalizeIsoTimestamp(input.decidedAt);
    const provenance = input.provenance ?? ReviewDecisionProvenance.Manual;

    if (decidedBy === undefined) {
      throw new InvalidReviewDecisionError(
        'Review decision author must contain 1 to 100 printable characters.',
      );
    }

    if (decidedAt === undefined) {
      throw new InvalidReviewDecisionError(
        'Review decision decidedAt must be a valid date and time.',
      );
    }

    if (!isReviewDecisionProvenance(provenance)) {
      throw new InvalidReviewDecisionError('Review decision provenance is not supported.');
    }

    if (input.reasonCode === ReviewReasonCode.Other && note === undefined) {
      throw new InvalidReviewDecisionError('Reason "other" requires a non-empty note.');
    }

    if (!ALLOWED_REASON_CODES[input.decision].includes(input.reasonCode)) {
      throw new InvalidReviewDecisionError(
        'Review reason code is not compatible with the requested decision.',
      );
    }

    return Object.freeze(
      new ReviewDecision(
        id,
        profileId,
        input.decision,
        input.reasonCode,
        note,
        decidedBy,
        decidedAt,
        provenance,
      ),
    );
  }

  public equals(other: ReviewDecision): boolean {
    return (
      other instanceof ReviewDecision &&
      this.id === other.id &&
      this.profileId === other.profileId &&
      this.decision === other.decision &&
      this.reasonCode === other.reasonCode &&
      this.note === other.note &&
      this.decidedBy === other.decidedBy &&
      this.decidedAt === other.decidedAt &&
      this.provenance === other.provenance
    );
  }

  private static normalizeNote(value: string | undefined): string | undefined {
    if (value === undefined) {
      return undefined;
    }

    const normalized = normalizeRequiredText(value, 1000);

    if (normalized === undefined) {
      throw new InvalidReviewDecisionError(
        'Review decision note must contain 1 to 1000 printable characters when provided.',
      );
    }

    return normalized;
  }
}
