import { isProfileAliasType, type ProfileAliasType } from '../enums/profile-alias-type.js';
import { InvalidProfileAliasError } from '../errors/invalid-profile-alias-error.js';
import {
  containsControlCharacters,
  normalizeIsoTimestamp,
  normalizeRequiredText,
} from '../validation/domain-validation.js';
import { SocialPlatform } from './social-platform.js';

export interface ProfileAliasInput {
  readonly type: ProfileAliasType;
  readonly value: string;
  readonly source: string;
  readonly recordedAt: string;
}

/**
 * A historical, non-canonical identifier for a profile account.
 * Usernames are always aliases; they never replace the stable canonical identity.
 */
export class ProfileAlias {
  private constructor(
    public readonly platform: SocialPlatform,
    public readonly type: ProfileAliasType,
    public readonly value: string,
    public readonly source: string,
    public readonly recordedAt: string,
  ) {}

  public static create(platform: SocialPlatform, input: ProfileAliasInput): ProfileAlias {
    if (!(platform instanceof SocialPlatform)) {
      throw new InvalidProfileAliasError('A profile alias requires a valid social platform.');
    }

    if (!isProfileAliasType(input.type)) {
      throw new InvalidProfileAliasError('Profile alias type is not supported.');
    }

    const value = ProfileAlias.normalizeAliasValue(input.type, input.value);
    const source = normalizeRequiredText(input.source, 100);

    if (source === undefined) {
      throw new InvalidProfileAliasError(
        'Profile alias source must contain 1 to 100 printable characters.',
      );
    }

    const recordedAt = normalizeIsoTimestamp(input.recordedAt);

    if (recordedAt === undefined) {
      throw new InvalidProfileAliasError('Profile alias recordedAt must be a valid date and time.');
    }

    return new ProfileAlias(platform, input.type, value, source, recordedAt);
  }

  public get key(): string {
    return `${this.platform.value}\u0000${this.type}\u0000${this.value}`;
  }

  public equals(other: ProfileAlias): boolean {
    return this.key === other.key;
  }

  private static normalizeAliasValue(type: ProfileAliasType, rawValue: string): string {
    if (type === 'username' || type === 'legacy-username') {
      const trimmed = normalizeRequiredText(rawValue, 100);

      if (trimmed === undefined) {
        throw new InvalidProfileAliasError(
          'Username aliases must contain 1 to 100 printable characters.',
        );
      }

      const withoutAt = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;

      if (withoutAt.length === 0 || /\s/.test(withoutAt) || containsControlCharacters(withoutAt)) {
        throw new InvalidProfileAliasError('Username aliases cannot contain whitespace.');
      }

      return withoutAt;
    }

    const identifier = normalizeRequiredText(rawValue, 200);

    if (identifier === undefined) {
      throw new InvalidProfileAliasError(
        'Other identifiers must contain 1 to 200 printable characters.',
      );
    }

    return identifier;
  }
}
