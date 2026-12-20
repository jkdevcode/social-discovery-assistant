import { ProfileEvent, type ProfileEventInput } from '../../src/domain/entities/profile-event.js';
import type { ProfileStatus } from '../../src/domain/enums/profile-status.js';
import { ProfileIdentity } from '../../src/domain/value-objects/profile-identity.js';
import { SocialPlatform } from '../../src/domain/value-objects/social-platform.js';

export interface ProfileEventFixtureOptions {
  readonly identity?: ProfileIdentity;
  readonly idempotencyKey?: string;
  readonly type?: string;
  readonly occurredAt?: string;
  readonly statusAfter?: ProfileStatus;
}

export function createProfileIdentity(
  externalId = 'fixture-profile-01',
  platformName = 'example-platform',
): ProfileIdentity {
  return ProfileIdentity.create(SocialPlatform.create(platformName), { externalId });
}

export function createProfileEvent(options: ProfileEventFixtureOptions = {}): ProfileEvent {
  const input: ProfileEventInput = {
    identity: options.identity ?? createProfileIdentity(),
    idempotencyKey: options.idempotencyKey ?? 'fixture-event-01',
    type: options.type ?? 'profile.discovered',
    occurredAt: options.occurredAt ?? '2026-01-01T12:00:00.000Z',
    ...(options.statusAfter === undefined ? {} : { statusAfter: options.statusAfter }),
  };

  return ProfileEvent.create(input);
}
