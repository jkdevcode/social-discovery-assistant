import { ReviewReasonCode } from '../enums/review-reason-code.js';
import { isReviewStatus, ReviewStatus, type ReviewDecisionType } from '../enums/review-status.js';
import { InvalidProfileReviewError } from '../errors/invalid-profile-review-error.js';
import { InvalidReviewTransitionError } from '../errors/invalid-review-transition-error.js';
import { DoNotContactPolicy } from '../services/do-not-contact-policy.js';
import { normalizeRequiredText } from '../validation/domain-validation.js';
import { ReviewDecision } from './review-decision.js';

/**
 * Review history and its current projection.
 * The most recent ReviewDecision is the projection; all previous decisions remain in history.
 */
export class ProfileReview {
  public readonly profileId: string;
  public readonly currentStatus: ReviewDecisionType;
  public readonly history: readonly ReviewDecision[];

  private constructor(
    profileId: string,
    currentStatus: ReviewDecisionType,
    history: readonly ReviewDecision[],
  ) {
    this.profileId = profileId;
    this.currentStatus = currentStatus;
    this.history = Object.freeze([...history]);
    Object.freeze(this);
  }

  public static start(profileId: string): ProfileReview {
    const normalizedProfileId = normalizeRequiredText(profileId, 200);

    if (normalizedProfileId === undefined) {
      throw new InvalidProfileReviewError(
        'Profile review requires a profile ID with 1 to 200 printable characters.',
      );
    }

    return new ProfileReview(normalizedProfileId, ReviewStatus.PendingReview, []);
  }

  /**
   * Restores a projection whose historical decisions are not available.
   * New transitions still have to be recorded through this review instance.
   */
  public static restoreProjection(
    profileId: string,
    currentStatus: ReviewDecisionType,
  ): ProfileReview {
    const normalizedProfileId = normalizeRequiredText(profileId, 200);

    if (normalizedProfileId === undefined || !isReviewStatus(currentStatus)) {
      throw new InvalidProfileReviewError(
        'Review projection requires a valid profile ID and review status.',
      );
    }

    return new ProfileReview(normalizedProfileId, currentStatus, []);
  }

  public static fromHistory(profileId: string, history: readonly ReviewDecision[]): ProfileReview {
    if (!Array.isArray(history)) {
      throw new InvalidProfileReviewError('Review history must be an array of ReviewDecision.');
    }

    let review = ProfileReview.start(profileId);

    for (const decision of history) {
      if (!(decision instanceof ReviewDecision)) {
        throw new InvalidProfileReviewError('Review history contains an invalid entry.');
      }

      review = review.record(decision);
    }

    return review;
  }

  public get isDoNotContact(): boolean {
    return this.currentStatus === ReviewStatus.DoNotContact;
  }

  public record(decision: ReviewDecision): ProfileReview {
    if (!(decision instanceof ReviewDecision)) {
      throw new InvalidProfileReviewError('Review history entries must be ReviewDecision values.');
    }

    if (decision.profileId !== this.profileId) {
      throw new InvalidReviewTransitionError(
        'Review decision belongs to a different profile than the review history.',
      );
    }

    const previous = this.history.at(-1);

    if (previous !== undefined && Date.parse(decision.decidedAt) < Date.parse(previous.decidedAt)) {
      throw new InvalidReviewTransitionError(
        'Review decisions must be recorded in chronological order.',
      );
    }

    const transitionError = ProfileReview.getTransitionError(this.currentStatus, decision);

    if (transitionError !== undefined) {
      throw new InvalidReviewTransitionError(transitionError);
    }

    return new ProfileReview(this.profileId, decision.decision, [...this.history, decision]);
  }

  public isContinuationOf(previous: ProfileReview): boolean {
    if (
      !(previous instanceof ProfileReview) ||
      previous.profileId !== this.profileId ||
      this.history.length < previous.history.length ||
      (this.history.length === previous.history.length &&
        this.currentStatus !== previous.currentStatus)
    ) {
      return false;
    }

    if (previous.history.length === 0 && this.history.length > 0) {
      const firstDecision = this.history[0];

      if (
        firstDecision === undefined ||
        ProfileReview.getTransitionError(previous.currentStatus, firstDecision) !== undefined
      ) {
        return false;
      }
    }

    return previous.history.every((decision, index) => this.history[index]?.equals(decision));
  }

  private static getTransitionError(
    currentStatus: ReviewDecisionType,
    decision: ReviewDecision,
  ): string | undefined {
    if (currentStatus === ReviewStatus.DoNotContact) {
      if (!DoNotContactPolicy.isValidRemovalDecision(decision)) {
        return 'DoNotContact can only be removed with an explicit PendingReview decision and RemoveDoNotContact reason.';
      }
    } else if (decision.reasonCode === ReviewReasonCode.RemoveDoNotContact) {
      return 'RemoveDoNotContact is only valid when removing an active DoNotContact status.';
    }

    if (decision.decision === currentStatus) {
      return 'A new review decision must change the review status.';
    }

    return undefined;
  }
}
