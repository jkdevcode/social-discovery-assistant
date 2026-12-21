import {
  ProfileExistenceStatus,
  isProfileExistenceStatus,
} from '../enums/profile-existence-status.js';
import { isProfileStatus, ProfileStatus } from '../enums/profile-status.js';
import { isReviewStatus, ReviewStatus, type ReviewDecisionType } from '../enums/review-status.js';
import { DuplicateProfileAliasError } from '../errors/duplicate-profile-alias-error.js';
import { InvalidProfileStateError } from '../errors/invalid-profile-state-error.js';
import { normalizeIsoTimestamp, normalizeRequiredText } from '../validation/domain-validation.js';
import { ProfileAlias } from '../value-objects/profile-alias.js';
import { ProfileIdentity } from '../value-objects/profile-identity.js';
import type { SocialPlatform } from '../value-objects/social-platform.js';
import { ProfileReview } from './profile-review.js';

export interface ProfileStateInput {
  readonly id: string;
  readonly identity: ProfileIdentity;
  readonly firstSeenAt: string;
  readonly lastEventAt: string;
  /** Legacy projection status. New domain flows should use reviewStatus instead. */
  readonly status?: ProfileStatus;
  readonly reviewStatus?: ReviewDecisionType;
  readonly review?: ProfileReview;
  readonly existenceStatus?: ProfileExistenceStatus;
  readonly aliases?: readonly ProfileAlias[];
}

const REVIEW_TO_LEGACY_STATUS: Readonly<Record<ReviewDecisionType, ProfileStatus>> = {
  [ReviewStatus.PendingReview]: ProfileStatus.Unreviewed,
  [ReviewStatus.Approved]: ProfileStatus.Accepted,
  [ReviewStatus.Rejected]: ProfileStatus.Dismissed,
  [ReviewStatus.DoNotContact]: ProfileStatus.DoNotContact,
};

const LEGACY_TO_REVIEW_STATUS: Readonly<Record<ProfileStatus, ReviewDecisionType>> = {
  [ProfileStatus.Unreviewed]: ReviewStatus.PendingReview,
  [ProfileStatus.Accepted]: ReviewStatus.Approved,
  [ProfileStatus.Dismissed]: ReviewStatus.Rejected,
  [ProfileStatus.Contacted]: ReviewStatus.Approved,
  [ProfileStatus.DoNotContact]: ReviewStatus.DoNotContact,
};

export function reviewStatusToLegacyProfileStatus(status: ReviewDecisionType): ProfileStatus {
  return REVIEW_TO_LEGACY_STATUS[status];
}

export function legacyProfileStatusToReviewStatus(status: ProfileStatus): ReviewDecisionType {
  return LEGACY_TO_REVIEW_STATUS[status];
}

/**
 * A single account on one social platform.
 * Profiles never merge automatically across platforms; explicit associations are separate entities.
 */
export class Profile {
  private constructor(
    public readonly id: string,
    public readonly identity: ProfileIdentity,
    /**
     * @deprecated Legacy SQLite projection value. New domain rules use reviewStatus and
     * ContactInteraction instead of coupling review and contact.
     */
    public readonly status: ProfileStatus,
    public readonly reviewStatus: ReviewDecisionType,
    public readonly review: ProfileReview,
    public readonly existenceStatus: ProfileExistenceStatus,
    public readonly aliases: readonly ProfileAlias[],
    public readonly firstSeenAt: string,
    public readonly lastEventAt: string,
  ) {
    Object.freeze(this.aliases);
    Object.freeze(this);
  }

  public static create(input: ProfileStateInput): Profile {
    const id = normalizeRequiredText(input.id, 200);

    if (id === undefined) {
      throw new InvalidProfileStateError('Profile ID must contain 1 to 200 printable characters.');
    }

    if (!(input.identity instanceof ProfileIdentity)) {
      throw new InvalidProfileStateError('Profile identity is invalid.');
    }

    const firstSeenAt = normalizeIsoTimestamp(input.firstSeenAt);
    const lastEventAt = normalizeIsoTimestamp(input.lastEventAt);

    if (
      firstSeenAt === undefined ||
      lastEventAt === undefined ||
      Date.parse(firstSeenAt) > Date.parse(lastEventAt)
    ) {
      throw new InvalidProfileStateError('Profile event timestamps are invalid or out of order.');
    }

    const status = input.status;

    if (status !== undefined && !isProfileStatus(status)) {
      throw new InvalidProfileStateError('Profile status is not supported.');
    }

    const reviewStatus = input.reviewStatus;

    if (reviewStatus !== undefined && !isReviewStatus(reviewStatus)) {
      throw new InvalidProfileStateError('Profile review status is not supported.');
    }

    if (
      status !== undefined &&
      reviewStatus !== undefined &&
      legacyProfileStatusToReviewStatus(status) !== reviewStatus
    ) {
      throw new InvalidProfileStateError(
        'Legacy profile status and review status are inconsistent.',
      );
    }

    if (input.review !== undefined && !(input.review instanceof ProfileReview)) {
      throw new InvalidProfileStateError('Profile review is invalid.');
    }

    if (input.review !== undefined && input.review.profileId !== id) {
      throw new InvalidProfileStateError('Profile review belongs to a different profile.');
    }

    const projectedReviewStatus =
      reviewStatus ??
      (status === undefined ? undefined : legacyProfileStatusToReviewStatus(status));
    const resolvedReviewStatus =
      input.review?.currentStatus ?? projectedReviewStatus ?? ReviewStatus.PendingReview;

    if (projectedReviewStatus !== undefined && projectedReviewStatus !== resolvedReviewStatus) {
      throw new InvalidProfileStateError(
        'Profile review projection and review history are inconsistent.',
      );
    }

    const resolvedLegacyStatus = status ?? reviewStatusToLegacyProfileStatus(resolvedReviewStatus);
    const review = input.review ?? ProfileReview.restoreProjection(id, resolvedReviewStatus);

    const existenceStatus = input.existenceStatus ?? ProfileExistenceStatus.Active;

    if (!isProfileExistenceStatus(existenceStatus)) {
      throw new InvalidProfileStateError('Profile existence status is not supported.');
    }

    const aliases = Profile.normalizeAliases(input.aliases, input.identity);

    return new Profile(
      id,
      input.identity,
      resolvedLegacyStatus,
      resolvedReviewStatus,
      review,
      existenceStatus,
      aliases,
      firstSeenAt,
      lastEventAt,
    );
  }

  public get platform(): SocialPlatform {
    return this.identity.platform;
  }

  public get isDoNotContact(): boolean {
    return this.reviewStatus === ReviewStatus.DoNotContact;
  }

  public addAlias(alias: ProfileAlias): Profile {
    if (!(alias instanceof ProfileAlias)) {
      throw new InvalidProfileStateError('Profile alias is invalid.');
    }

    if (!alias.platform.equals(this.identity.platform)) {
      throw new InvalidProfileStateError('Profile alias platform must match the profile platform.');
    }

    if (this.aliases.some((existing) => existing.key === alias.key)) {
      throw new DuplicateProfileAliasError();
    }

    return new Profile(
      this.id,
      this.identity,
      this.status,
      this.reviewStatus,
      this.review,
      this.existenceStatus,
      [...this.aliases, alias],
      this.firstSeenAt,
      this.lastEventAt,
    );
  }

  public archive(): Profile {
    if (this.existenceStatus === ProfileExistenceStatus.Archived) {
      return this;
    }

    return new Profile(
      this.id,
      this.identity,
      this.status,
      this.reviewStatus,
      this.review,
      ProfileExistenceStatus.Archived,
      this.aliases,
      this.firstSeenAt,
      this.lastEventAt,
    );
  }

  public applyReview(review: ProfileReview): Profile {
    if (!(review instanceof ProfileReview) || review.profileId !== this.id) {
      throw new InvalidProfileStateError('Profile review belongs to a different profile.');
    }

    if (!review.isContinuationOf(this.review)) {
      throw new InvalidProfileStateError(
        'Profile review must continue the profile’s current review history.',
      );
    }

    if (
      review.history.length === this.review.history.length &&
      review.currentStatus === this.reviewStatus
    ) {
      return this;
    }

    return new Profile(
      this.id,
      this.identity,
      reviewStatusToLegacyProfileStatus(review.currentStatus),
      review.currentStatus,
      review,
      this.existenceStatus,
      this.aliases,
      this.firstSeenAt,
      this.lastEventAt,
    );
  }

  private static normalizeAliases(
    aliases: readonly ProfileAlias[] | undefined,
    identity: ProfileIdentity,
  ): readonly ProfileAlias[] {
    if (aliases === undefined) {
      return [];
    }

    if (!Array.isArray(aliases)) {
      throw new InvalidProfileStateError('Profile aliases must be an array.');
    }

    const normalized: ProfileAlias[] = [];
    const keys = new Set<string>();

    for (const alias of aliases) {
      if (!(alias instanceof ProfileAlias)) {
        throw new InvalidProfileStateError('Profile contains an invalid alias.');
      }

      if (!alias.platform.equals(identity.platform)) {
        throw new InvalidProfileStateError(
          'Profile alias platform must match the profile platform.',
        );
      }

      if (keys.has(alias.key)) {
        throw new DuplicateProfileAliasError();
      }

      keys.add(alias.key);
      normalized.push(alias);
    }

    return normalized;
  }
}
