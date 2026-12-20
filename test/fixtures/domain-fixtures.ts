import {
  availableField,
  ProfileObservation,
  type ProfileObservationInput,
} from '../../src/domain/entities/profile-observation.js';
import {
  ReviewDecision,
  type ReviewDecisionInput,
} from '../../src/domain/entities/review-decision.js';
import { AccountType, ObservationProvenance } from '../../src/domain/enums/observation.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { ProfileAlias } from '../../src/domain/value-objects/profile-alias.js';
import { ProfileIdentity } from '../../src/domain/value-objects/profile-identity.js';
import { SocialPlatform } from '../../src/domain/value-objects/social-platform.js';

export const EXAMPLE_PLATFORM = SocialPlatform.create('example-network');
export const OTHER_PLATFORM = SocialPlatform.create('other-network');
export const THIRD_PLATFORM = SocialPlatform.create('third-network');

export function createIdentity(
  externalId = 'profile-01',
  platform = EXAMPLE_PLATFORM,
): ProfileIdentity {
  return ProfileIdentity.create(platform, { externalId });
}

export function createAlias(
  value = 'historical-user',
  options: {
    readonly platform?: SocialPlatform;
    readonly type?: 'username' | 'legacy-username' | 'other-identifier';
    readonly source?: string;
    readonly recordedAt?: string;
  } = {},
): ProfileAlias {
  return ProfileAlias.create(options.platform ?? EXAMPLE_PLATFORM, {
    type: options.type ?? 'username',
    value,
    source: options.source ?? 'manual-entry',
    recordedAt: options.recordedAt ?? '2026-06-01T12:00:00.000Z',
  });
}

export function createAvailableObservation(
  overrides: Partial<ProfileObservationInput> = {},
): ProfileObservation {
  const input: ProfileObservationInput = {
    id: 'observation-01',
    profileId: 'profile-01',
    platform: EXAMPLE_PLATFORM,
    observedAt: '2026-06-01T12:00:00.000Z',
    source: 'public-profile',
    provenance: ObservationProvenance.PublicDeclared,
    location: availableField('Madrid, España'),
    followersCount: availableField(1500),
    accountType: availableField(AccountType.Creator),
    categories: availableField(['Technology', 'Design']),
    languages: availableField(['es', 'en-US']),
    ...overrides,
  };

  return ProfileObservation.create(input);
}

export function createDecision(overrides: Partial<ReviewDecisionInput> = {}): ReviewDecision {
  return ReviewDecision.create({
    id: 'decision-01',
    profileId: 'profile-01',
    decision: ReviewStatus.Approved,
    reasonCode: ReviewReasonCode.Relevant,
    decidedBy: 'operator-01',
    decidedAt: '2026-06-01T12:00:00.000Z',
    ...overrides,
  });
}
