import { describe, expect, it } from 'vitest';
import {
  Profile,
  legacyProfileStatusToReviewStatus,
  reviewStatusToLegacyProfileStatus,
} from '../../src/domain/entities/profile.js';
import { ProfileReview } from '../../src/domain/entities/profile-review.js';
import { DuplicateProfileAliasError } from '../../src/domain/errors/duplicate-profile-alias-error.js';
import { InvalidProfileStateError } from '../../src/domain/errors/invalid-profile-state-error.js';
import { ProfileExistenceStatus } from '../../src/domain/enums/profile-existence-status.js';
import { ProfileStatus } from '../../src/domain/enums/profile-status.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import {
  createAlias,
  createDecision,
  createIdentity,
  OTHER_PLATFORM,
} from '../fixtures/domain-fixtures.js';

const BASE_PROFILE_INPUT = {
  id: 'profile-01',
  identity: createIdentity('profile-01'),
  firstSeenAt: '2026-01-01T12:00:00.000Z',
  lastEventAt: '2026-01-02T12:00:00.000Z',
} as const;

describe('Profile', () => {
  it('creates a consistent legacy projection state', () => {
    const profile = Profile.create({
      ...BASE_PROFILE_INPUT,
      status: ProfileStatus.Unreviewed,
    });

    expect(profile.status).toBe(ProfileStatus.Unreviewed);
    expect(profile.reviewStatus).toBe(ReviewStatus.PendingReview);
    expect(profile.existenceStatus).toBe(ProfileExistenceStatus.Active);
    expect(profile.aliases).toEqual([]);
    expect(profile.lastEventAt).toBe('2026-01-02T12:00:00.000Z');
    expect(profile.platform.value).toBe('example-network');
    expect(profile.isDoNotContact).toBe(false);
  });

  it('defaults to PendingReview and normalizes timestamps to UTC ISO', () => {
    const profile = Profile.create({
      ...BASE_PROFILE_INPUT,
      firstSeenAt: '2026-01-01T07:00:00-05:00',
      lastEventAt: '2026-01-02T07:00:00-05:00',
    });

    expect(profile.reviewStatus).toBe(ReviewStatus.PendingReview);
    expect(profile.status).toBe(ProfileStatus.Unreviewed);
    expect(profile.firstSeenAt).toBe('2026-01-01T12:00:00.000Z');
    expect(profile.lastEventAt).toBe('2026-01-02T12:00:00.000Z');
  });

  it.each([
    [ReviewStatus.PendingReview, ProfileStatus.Unreviewed],
    [ReviewStatus.Approved, ProfileStatus.Accepted],
    [ReviewStatus.Rejected, ProfileStatus.Dismissed],
    [ReviewStatus.DoNotContact, ProfileStatus.DoNotContact],
  ])('derives legacy status from review status %s', (reviewStatus, expectedStatus) => {
    const profile = Profile.create({ ...BASE_PROFILE_INPUT, reviewStatus });

    expect(profile.reviewStatus).toBe(reviewStatus);
    expect(profile.status).toBe(expectedStatus);
  });

  it('maps legacy review statuses, including contacted as Approved', () => {
    expect(legacyProfileStatusToReviewStatus(ProfileStatus.Unreviewed)).toBe(
      ReviewStatus.PendingReview,
    );
    expect(legacyProfileStatusToReviewStatus(ProfileStatus.Accepted)).toBe(ReviewStatus.Approved);
    expect(legacyProfileStatusToReviewStatus(ProfileStatus.Dismissed)).toBe(ReviewStatus.Rejected);
    expect(legacyProfileStatusToReviewStatus(ProfileStatus.Contacted)).toBe(ReviewStatus.Approved);
    expect(legacyProfileStatusToReviewStatus(ProfileStatus.DoNotContact)).toBe(
      ReviewStatus.DoNotContact,
    );
    expect(reviewStatusToLegacyProfileStatus(ReviewStatus.DoNotContact)).toBe(
      ProfileStatus.DoNotContact,
    );

    const contacted = Profile.create({ ...BASE_PROFILE_INPUT, status: ProfileStatus.Contacted });
    expect(contacted.status).toBe(ProfileStatus.Contacted);
    expect(contacted.reviewStatus).toBe(ReviewStatus.Approved);
  });

  it('accepts matching legacy and review statuses and rejects inconsistent pairs', () => {
    const matching = Profile.create({
      ...BASE_PROFILE_INPUT,
      status: ProfileStatus.Accepted,
      reviewStatus: ReviewStatus.Approved,
    });

    expect(matching.reviewStatus).toBe(ReviewStatus.Approved);
    expect(() =>
      Profile.create({
        ...BASE_PROFILE_INPUT,
        status: ProfileStatus.Dismissed,
        reviewStatus: ReviewStatus.Approved,
      }),
    ).toThrow(InvalidProfileStateError);
  });

  it('rejects empty IDs, invalid inputs, and inconsistent event time ranges', () => {
    const invalidId = { ...BASE_PROFILE_INPUT, id: ' ', status: ProfileStatus.Unreviewed };
    const invalidRange = {
      ...BASE_PROFILE_INPUT,
      status: ProfileStatus.Unreviewed,
      firstSeenAt: '2026-01-03T12:00:00.000Z',
      lastEventAt: '2026-01-02T12:00:00.000Z',
    };

    expect(() => Profile.create(invalidId)).toThrow(InvalidProfileStateError);
    expect(() => Profile.create(invalidRange)).toThrow(InvalidProfileStateError);
    expect(() => Profile.create({ ...BASE_PROFILE_INPUT, firstSeenAt: 'not-a-date' })).toThrow(
      InvalidProfileStateError,
    );
    expect(() =>
      Profile.create({
        ...BASE_PROFILE_INPUT,
        status: 'bogus' as ProfileStatus,
      }),
    ).toThrow(InvalidProfileStateError);
    expect(() =>
      Profile.create({
        ...BASE_PROFILE_INPUT,
        reviewStatus: 'bogus' as ReviewStatus,
      }),
    ).toThrow(InvalidProfileStateError);
    expect(() =>
      Profile.create({
        ...BASE_PROFILE_INPUT,
        existenceStatus: 'bogus' as ProfileExistenceStatus,
      }),
    ).toThrow(InvalidProfileStateError);
    expect(() =>
      Profile.create({
        ...BASE_PROFILE_INPUT,
        identity: {} as typeof BASE_PROFILE_INPUT.identity,
      }),
    ).toThrow(InvalidProfileStateError);
  });

  it('adds aliases immutably and rejects duplicates or foreign aliases', () => {
    const firstAlias = createAlias('first-user');
    const secondAlias = createAlias('second-user', { type: 'legacy-username' });
    const profile = Profile.create({ ...BASE_PROFILE_INPUT, aliases: [firstAlias] });
    const updated = profile.addAlias(secondAlias);

    expect(profile.aliases).toHaveLength(1);
    expect(updated.aliases.map((alias) => alias.value)).toEqual(['first-user', 'second-user']);
    expect(() => updated.addAlias(createAlias('first-user'))).toThrow(DuplicateProfileAliasError);
    expect(() =>
      updated.addAlias(createAlias('foreign-user', { platform: OTHER_PLATFORM })),
    ).toThrow(InvalidProfileStateError);
    expect(() => updated.addAlias({} as typeof firstAlias)).toThrow(InvalidProfileStateError);
    expect(() =>
      Profile.create({ ...BASE_PROFILE_INPUT, aliases: [firstAlias, firstAlias] }),
    ).toThrow(DuplicateProfileAliasError);
    expect(() =>
      Profile.create({
        ...BASE_PROFILE_INPUT,
        aliases: [createAlias('foreign-user', { platform: OTHER_PLATFORM })],
      }),
    ).toThrow(InvalidProfileStateError);
    expect(() =>
      Profile.create({
        ...BASE_PROFILE_INPUT,
        aliases: {} as unknown as readonly (typeof firstAlias)[],
      }),
    ).toThrow(InvalidProfileStateError);
    expect(() =>
      Profile.create({
        ...BASE_PROFILE_INPUT,
        aliases: [{} as typeof firstAlias],
      }),
    ).toThrow(InvalidProfileStateError);
  });

  it('archives idempotently', () => {
    const profile = Profile.create(BASE_PROFILE_INPUT);
    const archived = profile.archive();

    expect(archived.existenceStatus).toBe(ProfileExistenceStatus.Archived);
    expect(archived.archive()).toBe(archived);
    expect(profile.existenceStatus).toBe(ProfileExistenceStatus.Active);
  });

  it('applies a review projection independently from contact interactions', () => {
    const profile = Profile.create(BASE_PROFILE_INPUT);
    const review = ProfileReview.start(profile.id);
    const approved = review.record(
      createDecision({
        id: 'decision-approve',
        decision: ReviewStatus.Approved,
        reasonCode: ReviewReasonCode.Relevant,
      }),
    );
    const approvedProfile = profile.applyReview(approved);

    expect(approvedProfile.reviewStatus).toBe(ReviewStatus.Approved);
    expect(approvedProfile.status).toBe(ProfileStatus.Accepted);
    expect(approvedProfile.review.history.map((decision) => decision.id)).toEqual([
      'decision-approve',
    ]);
    expect(approvedProfile.isDoNotContact).toBe(false);

    const doNotContact = approved.record(
      createDecision({
        id: 'decision-dnc',
        decision: ReviewStatus.DoNotContact,
        reasonCode: ReviewReasonCode.ContactNotDesired,
        decidedAt: '2026-06-02T12:00:00.000Z',
      }),
    );
    const blockedProfile = approvedProfile.applyReview(doNotContact);

    expect(blockedProfile.reviewStatus).toBe(ReviewStatus.DoNotContact);
    expect(blockedProfile.status).toBe(ProfileStatus.DoNotContact);
    expect(blockedProfile.isDoNotContact).toBe(true);
    expect(blockedProfile.review.history.map((decision) => decision.id)).toEqual([
      'decision-approve',
      'decision-dnc',
    ]);
    expect(approvedProfile.isDoNotContact).toBe(false);
  });

  it('does not allow a fresh review to replace a DoNotContact profile review', () => {
    const profile = Profile.create({
      ...BASE_PROFILE_INPUT,
      reviewStatus: ReviewStatus.DoNotContact,
    });
    const freshReview = ProfileReview.start(profile.id);

    expect(() => profile.applyReview(freshReview)).toThrow(InvalidProfileStateError);
    expect(profile.reviewStatus).toBe(ReviewStatus.DoNotContact);
    expect(profile.review.currentStatus).toBe(ReviewStatus.DoNotContact);
    expect(profile.review.history).toEqual([]);
  });

  it('does not allow approval to bypass a restored DoNotContact projection with empty history', () => {
    const profile = Profile.create({
      ...BASE_PROFILE_INPUT,
      status: ProfileStatus.DoNotContact,
    });
    const restartedReview = ProfileReview.start(profile.id).record(
      createDecision({
        id: 'decision-bypass-dnc',
        decision: ReviewStatus.Approved,
        reasonCode: ReviewReasonCode.Relevant,
      }),
    );

    expect(profile.review.history).toEqual([]);
    expect(() => profile.applyReview(restartedReview)).toThrow(InvalidProfileStateError);
    expect(profile.reviewStatus).toBe(ReviewStatus.DoNotContact);
    expect(profile.status).toBe(ProfileStatus.DoNotContact);
  });

  it('allows explicit DoNotContact removal from a restored projection without inventing history', () => {
    const profile = Profile.create({
      ...BASE_PROFILE_INPUT,
      reviewStatus: ReviewStatus.DoNotContact,
    });
    const removal = profile.review.record(
      createDecision({
        id: 'decision-remove-restored-dnc',
        decision: ReviewStatus.PendingReview,
        reasonCode: ReviewReasonCode.RemoveDoNotContact,
      }),
    );
    const reopened = profile.applyReview(removal);

    expect(profile.review.history).toEqual([]);
    expect(reopened.reviewStatus).toBe(ReviewStatus.PendingReview);
    expect(reopened.review.history).toEqual([removal.history[0]]);
    expect(reopened.review.history.map((decision) => decision.id)).toEqual([
      'decision-remove-restored-dnc',
    ]);
  });

  it('continues available review history and rejects a restarted replacement', () => {
    const profile = Profile.create(BASE_PROFILE_INPUT);
    const approved = profile.applyReview(
      ProfileReview.start(profile.id).record(
        createDecision({
          id: 'decision-history-approve',
          decision: ReviewStatus.Approved,
          reasonCode: ReviewReasonCode.Relevant,
        }),
      ),
    );
    const rejected = approved.applyReview(
      approved.review.record(
        createDecision({
          id: 'decision-history-reject',
          decision: ReviewStatus.Rejected,
          reasonCode: ReviewReasonCode.NotRelevant,
          decidedAt: '2026-06-02T12:00:00.000Z',
        }),
      ),
    );
    const restartedReplacement = ProfileReview.start(profile.id).record(
      createDecision({
        id: 'decision-history-restarted',
        decision: ReviewStatus.Approved,
        reasonCode: ReviewReasonCode.Relevant,
      }),
    );

    expect(rejected.reviewStatus).toBe(ReviewStatus.Rejected);
    expect(rejected.review.history.map((decision) => decision.id)).toEqual([
      'decision-history-approve',
      'decision-history-reject',
    ]);
    expect(() => rejected.applyReview(restartedReplacement)).toThrow(InvalidProfileStateError);
    expect(rejected.review.history.map((decision) => decision.id)).toEqual([
      'decision-history-approve',
      'decision-history-reject',
    ]);
  });

  it('allows explicit DoNotContact removal from the profile review and preserves history', () => {
    const profile = Profile.create(BASE_PROFILE_INPUT);
    const approved = profile.applyReview(
      ProfileReview.start(profile.id).record(
        createDecision({
          id: 'decision-approve',
          decision: ReviewStatus.Approved,
          reasonCode: ReviewReasonCode.Relevant,
        }),
      ),
    );
    const blocked = approved.applyReview(
      approved.review.record(
        createDecision({
          id: 'decision-dnc',
          decision: ReviewStatus.DoNotContact,
          reasonCode: ReviewReasonCode.ContactNotDesired,
          decidedAt: '2026-06-02T12:00:00.000Z',
        }),
      ),
    );
    const removal = blocked.review.record(
      createDecision({
        id: 'decision-remove-dnc',
        decision: ReviewStatus.PendingReview,
        reasonCode: ReviewReasonCode.RemoveDoNotContact,
        decidedAt: '2026-06-03T12:00:00.000Z',
      }),
    );
    const reopened = blocked.applyReview(removal);

    expect(reopened.reviewStatus).toBe(ReviewStatus.PendingReview);
    expect(reopened.review.history.map((decision) => decision.id)).toEqual([
      'decision-approve',
      'decision-dnc',
      'decision-remove-dnc',
    ]);
    expect(reopened.review.history.at(-1)?.reasonCode).toBe(ReviewReasonCode.RemoveDoNotContact);
  });

  it('does not allow a restarted review to replace an existing review history', () => {
    const profile = Profile.create(BASE_PROFILE_INPUT);
    const approved = profile.applyReview(
      ProfileReview.start(profile.id).record(
        createDecision({
          id: 'decision-approve',
          decision: ReviewStatus.Approved,
          reasonCode: ReviewReasonCode.Relevant,
        }),
      ),
    );
    const replacement = ProfileReview.start(approved.id).record(
      createDecision({
        id: 'decision-replacement',
        decision: ReviewStatus.Rejected,
        reasonCode: ReviewReasonCode.NotRelevant,
      }),
    );

    expect(() => approved.applyReview(replacement)).toThrow(InvalidProfileStateError);
    expect(approved.review.history.map((decision) => decision.id)).toEqual(['decision-approve']);
  });

  it('rejects reviews from another profile or invalid review objects', () => {
    const profile = Profile.create(BASE_PROFILE_INPUT);
    const otherReview = ProfileReview.start('profile-other');

    expect(() => profile.applyReview(otherReview)).toThrow(InvalidProfileStateError);
    expect(() => profile.applyReview({} as unknown as ProfileReview)).toThrow(
      InvalidProfileStateError,
    );
  });
});
