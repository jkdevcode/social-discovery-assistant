import { describe, expect, it } from 'vitest';
import { InvalidProfileIdentityError } from '../../src/domain/errors/invalid-profile-identity-error.js';
import { InvalidSocialPlatformError } from '../../src/domain/errors/invalid-social-platform-error.js';
import { ProfileIdentity } from '../../src/domain/value-objects/profile-identity.js';
import { SocialPlatform } from '../../src/domain/value-objects/social-platform.js';

describe('ProfileIdentity', () => {
  const platform = SocialPlatform.create('Example-Network');

  it('prefers a stable external ID over a supplied URL', () => {
    const identity = ProfileIdentity.create(platform, {
      externalId: '  stable-42  ',
      canonicalUrl: 'https://example.test/profiles/42',
    });

    expect(identity.kind).toBe('external-id');
    expect(identity.identifier).toBe('stable-42');
    expect(identity.platform.value).toBe('example-network');
  });

  it('normalizes a canonical URL when no stable external ID exists', () => {
    const identity = ProfileIdentity.create(platform, {
      canonicalUrl: '  HTTPS://Example.Test:443/profile/A  ',
    });

    expect(identity.kind).toBe('canonical-url');
    expect(identity.identifier).toBe('https://example.test/profile/A');
  });

  it('builds deterministic keys and compares identities by platform, kind, and identifier', () => {
    const first = ProfileIdentity.create(platform, { externalId: 'stable-42' });
    const same = ProfileIdentity.create(SocialPlatform.create('example-network'), {
      externalId: 'stable-42',
    });
    const otherPlatform = ProfileIdentity.create(SocialPlatform.create('other-network'), {
      externalId: 'stable-42',
    });
    const urlIdentity = ProfileIdentity.create(platform, {
      canonicalUrl: 'https://example.test/profiles/42',
    });

    expect(first.key).toBe('example-network\u0000external-id\u0000stable-42');
    expect(first.equals(same)).toBe(true);
    expect(first.equals(otherPlatform)).toBe(false);
    expect(first.equals(urlIdentity)).toBe(false);
  });

  it('rejects empty or unsafe identity inputs', () => {
    expect(() => ProfileIdentity.create(platform, {})).toThrow(InvalidProfileIdentityError);
    expect(() =>
      ProfileIdentity.create(platform, { externalId: ' ', canonicalUrl: 'https://example.test/' }),
    ).toThrow(InvalidProfileIdentityError);
    expect(() => ProfileIdentity.create(platform, { externalId: 'a'.repeat(513) })).toThrow(
      InvalidProfileIdentityError,
    );
    expect(() => ProfileIdentity.create(platform, { externalId: 'bad\u0000id' })).toThrow(
      InvalidProfileIdentityError,
    );
    expect(() =>
      ProfileIdentity.create(platform, { canonicalUrl: 'https://user:pass@example.test/profile' }),
    ).toThrow(InvalidProfileIdentityError);
    expect(() =>
      ProfileIdentity.create(platform, { canonicalUrl: 'file:///private/profile' }),
    ).toThrow(InvalidProfileIdentityError);
    expect(() =>
      ProfileIdentity.create(platform, {
        canonicalUrl: 'https://example.test/profile?access_token=secret',
      }),
    ).toThrow(InvalidProfileIdentityError);
    expect(() =>
      ProfileIdentity.create(platform, { canonicalUrl: 'https://example.test/profile#fragment' }),
    ).toThrow(InvalidProfileIdentityError);
    expect(() => ProfileIdentity.create(platform, { canonicalUrl: 'not a url' })).toThrow(
      InvalidProfileIdentityError,
    );
    expect(() =>
      ProfileIdentity.create(platform, { canonicalUrl: 'https://example.test/a b' }),
    ).toThrow(InvalidProfileIdentityError);
    expect(() =>
      ProfileIdentity.create(platform, { canonicalUrl: 'https://example.test/\u0000' }),
    ).toThrow(InvalidProfileIdentityError);
    expect(() =>
      ProfileIdentity.create(platform, {
        canonicalUrl: `https://example.test/${'a'.repeat(2050)}`,
      }),
    ).toThrow(InvalidProfileIdentityError);
    expect(() =>
      ProfileIdentity.create({} as unknown as SocialPlatform, { externalId: 'stable-42' }),
    ).toThrow(InvalidProfileIdentityError);
  });

  it('rejects a malformed platform slug', () => {
    expect(() => SocialPlatform.create('not a platform')).toThrow(InvalidSocialPlatformError);
  });
});
