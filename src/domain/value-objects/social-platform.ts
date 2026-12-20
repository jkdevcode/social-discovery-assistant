import { InvalidSocialPlatformError } from '../errors/invalid-social-platform-error.js';

export class SocialPlatform {
  private constructor(public readonly value: string) {}

  public static create(value: string): SocialPlatform {
    const normalized = value.trim().toLowerCase();

    if (
      normalized.length === 0 ||
      normalized.length > 64 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalized)
    ) {
      throw new InvalidSocialPlatformError();
    }

    return new SocialPlatform(normalized);
  }

  public equals(other: SocialPlatform): boolean {
    return this.value === other.value;
  }
}
