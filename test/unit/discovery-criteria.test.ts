import { describe, expect, it } from 'vitest';
import {
  DiscoveryCriteria,
  type DiscoveryCriteriaInput,
} from '../../src/domain/value-objects/discovery-criteria.js';
import { UnknownValuesPolicy } from '../../src/domain/enums/filter-evaluation.js';
import { AccountType } from '../../src/domain/enums/observation.js';
import { InvalidDiscoveryCriteriaError } from '../../src/domain/errors/invalid-discovery-criteria-error.js';

describe('DiscoveryCriteria', () => {
  it('allows empty criteria with SeparateReview as the default unknown policy', () => {
    const criteria = DiscoveryCriteria.create();

    expect(criteria.locations).toBeUndefined();
    expect(criteria.followers).toBeUndefined();
    expect(criteria.accountTypes).toBeUndefined();
    expect(criteria.categories).toBeUndefined();
    expect(criteria.languages).toBeUndefined();
    expect(criteria.maxObservationAgeDays).toBeUndefined();
    expect(criteria.unknownValuesPolicy).toBe(UnknownValuesPolicy.SeparateReview);
  });

  it('normalizes and deduplicates all supported criteria', () => {
    const criteria = DiscoveryCriteria.create({
      locations: ['  Madrid,   España ', 'madrid, españa', 'Bogotá'],
      followers: { min: 100, max: 5000 },
      accountTypes: [AccountType.Creator, AccountType.Business, AccountType.Creator],
      categories: [' Technology ', 'design', 'technology'],
      languages: ['en-US', 'ES', 'es'],
      maxObservationAgeDays: 30,
      unknownValuesPolicy: UnknownValuesPolicy.Exclude,
    });

    expect(criteria.locations).toEqual(['bogotá', 'madrid, españa']);
    expect(criteria.followers).toEqual({ min: 100, max: 5000 });
    expect(criteria.accountTypes).toEqual([AccountType.Business, AccountType.Creator]);
    expect(criteria.categories).toEqual(['design', 'technology']);
    expect(criteria.languages).toEqual(['en-us', 'es']);
    expect(criteria.maxObservationAgeDays).toBe(30);
    expect(criteria.unknownValuesPolicy).toBe(UnknownValuesPolicy.Exclude);
  });

  it('accepts one-sided follower ranges and zero-day freshness', () => {
    const minimum = DiscoveryCriteria.create({ followers: { min: 0 } });
    const maximum = DiscoveryCriteria.create({ followers: { max: 0 } });
    const fresh = DiscoveryCriteria.create({ maxObservationAgeDays: 0 });

    expect(minimum.followers).toEqual({ min: 0, max: undefined });
    expect(maximum.followers).toEqual({ min: undefined, max: 0 });
    expect(fresh.maxObservationAgeDays).toBe(0);
  });

  it('rejects invalid container inputs', () => {
    expect(() => DiscoveryCriteria.create(null as unknown as DiscoveryCriteriaInput)).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() =>
      DiscoveryCriteria.create({
        locations: 'madrid' as unknown as readonly string[],
      }),
    ).toThrow(InvalidDiscoveryCriteriaError);
    expect(() =>
      DiscoveryCriteria.create({
        followers: null as unknown as NonNullable<DiscoveryCriteriaInput['followers']>,
      }),
    ).toThrow(InvalidDiscoveryCriteriaError);
    expect(() =>
      DiscoveryCriteria.create({
        accountTypes: 'creator' as unknown as readonly AccountType[],
      }),
    ).toThrow(InvalidDiscoveryCriteriaError);
  });

  it('rejects invalid location, category, and language criteria', () => {
    expect(() => DiscoveryCriteria.create({ locations: [] })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() =>
      DiscoveryCriteria.create({
        locations: Array.from({ length: 51 }, (_, index) => `place-${String(index)}`),
      }),
    ).toThrow(InvalidDiscoveryCriteriaError);
    expect(() => DiscoveryCriteria.create({ locations: [' '] })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() => DiscoveryCriteria.create({ locations: ['bad\u0000place'] })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() => DiscoveryCriteria.create({ locations: ['a'.repeat(201)] })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() => DiscoveryCriteria.create({ categories: [] })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() =>
      DiscoveryCriteria.create({
        categories: Array.from({ length: 101 }, (_, index) => `cat-${String(index)}`),
      }),
    ).toThrow(InvalidDiscoveryCriteriaError);
    expect(() => DiscoveryCriteria.create({ categories: [' '] })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() => DiscoveryCriteria.create({ categories: ['bad\u0000category'] })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() => DiscoveryCriteria.create({ languages: [] })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() =>
      DiscoveryCriteria.create({
        languages: Array.from({ length: 51 }, (_, index) => `es-${String(index)}`),
      }),
    ).toThrow(InvalidDiscoveryCriteriaError);
    expect(() => DiscoveryCriteria.create({ languages: ['not a language'] })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
  });

  it('rejects invalid follower ranges', () => {
    expect(() => DiscoveryCriteria.create({ followers: {} })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() => DiscoveryCriteria.create({ followers: { min: -1 } })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() => DiscoveryCriteria.create({ followers: { max: -1 } })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() => DiscoveryCriteria.create({ followers: { min: 1.5 } })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() => DiscoveryCriteria.create({ followers: { max: Number.NaN } })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() =>
      DiscoveryCriteria.create({ followers: { min: Number.MAX_SAFE_INTEGER + 1 } }),
    ).toThrow(InvalidDiscoveryCriteriaError);
    expect(() => DiscoveryCriteria.create({ followers: { min: 200, max: 100 } })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
  });

  it('rejects invalid account types, freshness, and unknown policy values', () => {
    expect(() => DiscoveryCriteria.create({ accountTypes: [] })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() =>
      DiscoveryCriteria.create({
        accountTypes: Array.from({ length: 21 }, () => AccountType.Personal),
      }),
    ).toThrow(InvalidDiscoveryCriteriaError);
    expect(() =>
      DiscoveryCriteria.create({
        accountTypes: ['bogus' as AccountType],
      }),
    ).toThrow(InvalidDiscoveryCriteriaError);
    expect(() => DiscoveryCriteria.create({ maxObservationAgeDays: -1 })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() => DiscoveryCriteria.create({ maxObservationAgeDays: 1.5 })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() => DiscoveryCriteria.create({ maxObservationAgeDays: 36501 })).toThrow(
      InvalidDiscoveryCriteriaError,
    );
    expect(() =>
      DiscoveryCriteria.create({
        unknownValuesPolicy: 'bogus' as UnknownValuesPolicy,
      }),
    ).toThrow(InvalidDiscoveryCriteriaError);
  });
});
