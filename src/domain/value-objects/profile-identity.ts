import { InvalidProfileIdentityError } from '../errors/invalid-profile-identity-error.js';
import {
  containsControlCharacters,
  normalizeRequiredText,
} from '../validation/domain-validation.js';
import { SocialPlatform } from './social-platform.js';

export type ProfileIdentityKind = 'external-id' | 'canonical-url';

export interface ProfileIdentityInput {
  readonly externalId?: string;
  readonly canonicalUrl?: string;
}

export class ProfileIdentity {
  private constructor(
    public readonly platform: SocialPlatform,
    public readonly kind: ProfileIdentityKind,
    public readonly identifier: string,
  ) {}

  public static create(platform: SocialPlatform, input: ProfileIdentityInput): ProfileIdentity {
    if (!(platform instanceof SocialPlatform)) {
      throw new InvalidProfileIdentityError('A profile identity requires a valid social platform.');
    }

    if (input.externalId !== undefined) {
      const externalId = normalizeRequiredText(input.externalId, 512);

      if (externalId === undefined) {
        throw new InvalidProfileIdentityError(
          'A stable external ID must contain 1 to 512 printable characters.',
        );
      }

      return new ProfileIdentity(platform, 'external-id', externalId);
    }

    if (input.canonicalUrl !== undefined) {
      return new ProfileIdentity(
        platform,
        'canonical-url',
        ProfileIdentity.normalizeCanonicalUrl(input.canonicalUrl),
      );
    }

    throw new InvalidProfileIdentityError(
      'A profile identity requires a stable external ID or a canonical HTTP(S) URL.',
    );
  }

  public get key(): string {
    return `${this.platform.value}\u0000${this.kind}\u0000${this.identifier}`;
  }

  public equals(other: ProfileIdentity): boolean {
    return this.key === other.key;
  }

  private static normalizeCanonicalUrl(value: string): string {
    const candidate = value.trim();

    if (
      candidate.length === 0 ||
      candidate.length > 2048 ||
      /\s/.test(candidate) ||
      containsControlCharacters(candidate)
    ) {
      throw new InvalidProfileIdentityError('Canonical profile URL must be a valid HTTP(S) URL.');
    }

    let url: URL;

    try {
      url = new URL(candidate);
    } catch {
      throw new InvalidProfileIdentityError('Canonical profile URL must be a valid HTTP(S) URL.');
    }

    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username.length > 0 ||
      url.password.length > 0 ||
      url.search.length > 0 ||
      url.hash.length > 0
    ) {
      throw new InvalidProfileIdentityError('Canonical profile URL must be a safe HTTP(S) URL.');
    }

    return url.href;
  }
}
