import { describe, expect, it } from 'vitest';
import { ProfileAliasType } from '../../src/domain/enums/profile-alias-type.js';
import { InvalidProfileAliasError } from '../../src/domain/errors/invalid-profile-alias-error.js';
import { ProfileAlias } from '../../src/domain/value-objects/profile-alias.js';
import { EXAMPLE_PLATFORM, OTHER_PLATFORM } from '../fixtures/domain-fixtures.js';

const BASE_INPUT = {
  type: ProfileAliasType.Username,
  value: '@HistoricalUser',
  source: 'manual-entry',
  recordedAt: '2026-06-01T07:00:00-05:00',
} as const;

describe('ProfileAlias', () => {
  it('normalizes username aliases without treating them as canonical identity', () => {
    const alias = ProfileAlias.create(EXAMPLE_PLATFORM, BASE_INPUT);

    expect(alias.platform.value).toBe('example-network');
    expect(alias.type).toBe(ProfileAliasType.Username);
    expect(alias.value).toBe('HistoricalUser');
    expect(alias.source).toBe('manual-entry');
    expect(alias.recordedAt).toBe('2026-06-01T12:00:00.000Z');
    expect(alias.key).toBe('example-network\u0000username\u0000HistoricalUser');
  });

  it('supports legacy usernames and other identifiers', () => {
    const legacy = ProfileAlias.create(EXAMPLE_PLATFORM, {
      ...BASE_INPUT,
      type: ProfileAliasType.LegacyUsername,
      value: '  old-user  ',
    });
    const other = ProfileAlias.create(EXAMPLE_PLATFORM, {
      ...BASE_INPUT,
      type: ProfileAliasType.OtherIdentifier,
      value: '  old identifier  ',
    });

    expect(legacy.type).toBe(ProfileAliasType.LegacyUsername);
    expect(legacy.value).toBe('old-user');
    expect(other.type).toBe(ProfileAliasType.OtherIdentifier);
    expect(other.value).toBe('old identifier');
  });

  it('compares aliases by platform, type, and value', () => {
    const first = ProfileAlias.create(EXAMPLE_PLATFORM, BASE_INPUT);
    const same = ProfileAlias.create(EXAMPLE_PLATFORM, {
      ...BASE_INPUT,
      source: 'other-source',
      recordedAt: '2026-07-01T00:00:00.000Z',
    });
    const otherPlatform = ProfileAlias.create(OTHER_PLATFORM, BASE_INPUT);
    const legacy = ProfileAlias.create(EXAMPLE_PLATFORM, {
      ...BASE_INPUT,
      type: ProfileAliasType.LegacyUsername,
    });

    expect(first.equals(same)).toBe(true);
    expect(first.equals(otherPlatform)).toBe(false);
    expect(first.equals(legacy)).toBe(false);
  });

  it('rejects invalid alias inputs', () => {
    expect(() => ProfileAlias.create({} as unknown as typeof EXAMPLE_PLATFORM, BASE_INPUT)).toThrow(
      InvalidProfileAliasError,
    );
    expect(() =>
      ProfileAlias.create(EXAMPLE_PLATFORM, {
        ...BASE_INPUT,
        type: 'bogus' as ProfileAliasType,
      }),
    ).toThrow(InvalidProfileAliasError);
    expect(() => ProfileAlias.create(EXAMPLE_PLATFORM, { ...BASE_INPUT, value: ' ' })).toThrow(
      InvalidProfileAliasError,
    );
    expect(() => ProfileAlias.create(EXAMPLE_PLATFORM, { ...BASE_INPUT, value: '@' })).toThrow(
      InvalidProfileAliasError,
    );
    expect(() =>
      ProfileAlias.create(EXAMPLE_PLATFORM, { ...BASE_INPUT, value: 'bad user' }),
    ).toThrow(InvalidProfileAliasError);
    expect(() =>
      ProfileAlias.create(EXAMPLE_PLATFORM, { ...BASE_INPUT, value: 'a'.repeat(101) }),
    ).toThrow(InvalidProfileAliasError);
    expect(() =>
      ProfileAlias.create(EXAMPLE_PLATFORM, {
        ...BASE_INPUT,
        type: ProfileAliasType.OtherIdentifier,
        value: ' ',
      }),
    ).toThrow(InvalidProfileAliasError);
    expect(() => ProfileAlias.create(EXAMPLE_PLATFORM, { ...BASE_INPUT, source: ' ' })).toThrow(
      InvalidProfileAliasError,
    );
    expect(() =>
      ProfileAlias.create(EXAMPLE_PLATFORM, { ...BASE_INPUT, source: 'a\u0000b' }),
    ).toThrow(InvalidProfileAliasError);
    expect(() =>
      ProfileAlias.create(EXAMPLE_PLATFORM, { ...BASE_INPUT, recordedAt: 'not-a-date' }),
    ).toThrow(InvalidProfileAliasError);
  });
});
