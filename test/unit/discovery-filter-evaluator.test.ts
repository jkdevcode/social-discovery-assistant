import { describe, expect, it } from 'vitest';
import type { ProfileObservationInput } from '../../src/domain/entities/profile-observation.js';
import {
  availableField,
  unavailableField,
  unknownField,
} from '../../src/domain/entities/profile-observation.js';
import {
  DiscoveryCriterion,
  DiscoveryDisposition,
  FilterEvaluationStatus,
  FilterReasonCode,
  UnknownValuesPolicy,
} from '../../src/domain/enums/filter-evaluation.js';
import { AccountType } from '../../src/domain/enums/observation.js';
import { InvalidFilterEvaluationError } from '../../src/domain/errors/invalid-filter-evaluation-error.js';
import {
  evaluateDiscoveryCriteria,
  ObservationField,
  type DiscoveryEvaluationResult,
} from '../../src/domain/services/discovery-filter-evaluator.js';
import {
  DiscoveryCriteria,
  type DiscoveryCriteriaInput,
} from '../../src/domain/value-objects/discovery-criteria.js';
import { createAvailableObservation, EXAMPLE_PLATFORM } from '../fixtures/domain-fixtures.js';

const DEFAULT_EVALUATED_AT = '2026-06-10T12:00:00.000Z';

const ALL_CRITERIA: DiscoveryCriteriaInput = {
  locations: ['Madrid, España'],
  followers: { min: 1000, max: 2000 },
  accountTypes: [AccountType.Creator],
  categories: ['technology'],
  languages: ['ES'],
  maxObservationAgeDays: 10,
};

function evaluate(
  criteria: DiscoveryCriteriaInput,
  overrides: Partial<ProfileObservationInput> = {},
  evaluatedAt = DEFAULT_EVALUATED_AT,
): DiscoveryEvaluationResult {
  return evaluateDiscoveryCriteria(
    DiscoveryCriteria.create(criteria),
    createAvailableObservation(overrides),
    { evaluatedAt },
  );
}

function reasonCodes(result: DiscoveryEvaluationResult): readonly FilterReasonCode[] {
  return result.reasons.map((reason) => reason.code);
}

describe('evaluateDiscoveryCriteria', () => {
  it('returns MATCH for empty criteria', () => {
    const result = evaluate({});

    expect(result.status).toBe(FilterEvaluationStatus.Match);
    expect(result.disposition).toBe(DiscoveryDisposition.Match);
    expect(result.criteria).toEqual([]);
    expect(result.reasons).toEqual([]);
    expect(result.unknownValuesPolicy).toBe(UnknownValuesPolicy.SeparateReview);
  });

  it('evaluates all supported criteria in deterministic order and returns structured matches', () => {
    const result = evaluate(ALL_CRITERIA);

    expect(result.status).toBe(FilterEvaluationStatus.Match);
    expect(result.disposition).toBe(DiscoveryDisposition.Match);
    expect(result.criteria.map((criterion) => criterion.criterion)).toEqual([
      DiscoveryCriterion.Location,
      DiscoveryCriterion.Followers,
      DiscoveryCriterion.AccountType,
      DiscoveryCriterion.Categories,
      DiscoveryCriterion.Languages,
      DiscoveryCriterion.ObservationFreshness,
    ]);
    expect(result.criteria.map((criterion) => criterion.status)).toEqual([
      FilterEvaluationStatus.Match,
      FilterEvaluationStatus.Match,
      FilterEvaluationStatus.Match,
      FilterEvaluationStatus.Match,
      FilterEvaluationStatus.Match,
      FilterEvaluationStatus.Match,
    ]);
    expect(reasonCodes(result)).toEqual([
      FilterReasonCode.LocationMatch,
      FilterReasonCode.FollowersWithinRange,
      FilterReasonCode.AccountTypeMatch,
      FilterReasonCode.CategoriesMatch,
      FilterReasonCode.LanguagesMatch,
      FilterReasonCode.ObservationFresh,
    ]);
    expect(result.reasons[0]).toEqual({
      code: FilterReasonCode.LocationMatch,
      criterion: DiscoveryCriterion.Location,
      field: ObservationField.Location,
    });
    expect(result.reasons[1]?.field).toBe(ObservationField.FollowersCount);
    expect(result.reasons[5]).toEqual({
      code: FilterReasonCode.ObservationFresh,
      criterion: DiscoveryCriterion.ObservationFreshness,
      field: ObservationField.ObservedAt,
    });
  });

  it('returns NO_MATCH with structured reasons for each mismatching criterion', () => {
    const location = evaluate({ locations: ['Bogotá'] });
    expect(location.status).toBe(FilterEvaluationStatus.NoMatch);
    expect(location.disposition).toBe(DiscoveryDisposition.NoMatch);
    expect(reasonCodes(location)).toEqual([FilterReasonCode.LocationDeclaredMismatch]);

    const below = evaluate({ followers: { min: 1501 } });
    expect(below.status).toBe(FilterEvaluationStatus.NoMatch);
    expect(reasonCodes(below)).toEqual([FilterReasonCode.FollowersBelowMinimum]);

    const above = evaluate({ followers: { max: 1499 } });
    expect(above.status).toBe(FilterEvaluationStatus.NoMatch);
    expect(reasonCodes(above)).toEqual([FilterReasonCode.FollowersAboveMaximum]);

    const type = evaluate({ accountTypes: [AccountType.Business] });
    expect(type.status).toBe(FilterEvaluationStatus.NoMatch);
    expect(reasonCodes(type)).toEqual([FilterReasonCode.AccountTypeMismatch]);

    const categories = evaluate({ categories: ['finance'] });
    expect(categories.status).toBe(FilterEvaluationStatus.NoMatch);
    expect(reasonCodes(categories)).toEqual([FilterReasonCode.CategoriesMismatch]);

    const languages = evaluate({ languages: ['fr'] });
    expect(languages.status).toBe(FilterEvaluationStatus.NoMatch);
    expect(reasonCodes(languages)).toEqual([FilterReasonCode.LanguagesMismatch]);
  });

  it('treats known empty categories and languages as known values, not unknown', () => {
    const result = evaluate(
      { categories: ['technology'], languages: ['es'] },
      { categories: availableField([]), languages: availableField([]) },
    );

    expect(result.status).toBe(FilterEvaluationStatus.NoMatch);
    expect(reasonCodes(result)).toEqual([
      FilterReasonCode.CategoriesMismatch,
      FilterReasonCode.LanguagesMismatch,
    ]);
  });

  it('includes inclusive follower range boundaries', () => {
    expect(evaluate({ followers: { min: 1500, max: 1500 } }).status).toBe(
      FilterEvaluationStatus.Match,
    );
    expect(evaluate({ followers: { min: 1500 } }).status).toBe(FilterEvaluationStatus.Match);
    expect(evaluate({ followers: { max: 1500 } }).status).toBe(FilterEvaluationStatus.Match);
  });

  it('distinguishes unknown follower counts from a real zero count', () => {
    const unknown = evaluate(
      { followers: { min: 1, max: 100 } },
      { followersCount: unknownField<number>() },
    );
    const zero = evaluate(
      { followers: { min: 1, max: 100 } },
      { followersCount: availableField(0) },
    );

    expect(unknown.status).toBe(FilterEvaluationStatus.Unknown);
    expect(unknown.disposition).toBe(DiscoveryDisposition.SeparateReview);
    expect(reasonCodes(unknown)).toEqual([FilterReasonCode.FollowersUnknown]);
    expect(zero.status).toBe(FilterEvaluationStatus.NoMatch);
    expect(reasonCodes(zero)).toEqual([FilterReasonCode.FollowersBelowMinimum]);
  });

  it('returns UNKNOWN for unknown values and keeps them separate from NO_MATCH', () => {
    const result = evaluate(
      {
        locations: ['madrid, españa'],
        followers: { min: 1 },
        accountTypes: [AccountType.Creator],
        categories: ['technology'],
        languages: ['es'],
      },
      {
        location: unknownField<string>(),
        followersCount: unknownField<number>(),
        accountType: unknownField<AccountType>(),
        categories: unknownField<readonly string[]>(),
        languages: unknownField<readonly string[]>(),
      },
    );

    expect(result.status).toBe(FilterEvaluationStatus.Unknown);
    expect(result.disposition).toBe(DiscoveryDisposition.SeparateReview);
    expect(result.criteria.map((criterion) => criterion.status)).toEqual([
      FilterEvaluationStatus.Unknown,
      FilterEvaluationStatus.Unknown,
      FilterEvaluationStatus.Unknown,
      FilterEvaluationStatus.Unknown,
      FilterEvaluationStatus.Unknown,
    ]);
    expect(reasonCodes(result)).toEqual([
      FilterReasonCode.LocationMissing,
      FilterReasonCode.FollowersUnknown,
      FilterReasonCode.AccountTypeUnknown,
      FilterReasonCode.CategoriesUnknown,
      FilterReasonCode.LanguagesUnknown,
    ]);
    expect(
      result.reasons.some((reason) => reason.code === FilterReasonCode.SourceCapabilityUnavailable),
    ).toBe(false);
  });

  it('maps UNKNOWN to an explicit exclude disposition when configured, without changing its status', () => {
    const result = evaluate(
      {
        followers: { min: 1 },
        unknownValuesPolicy: UnknownValuesPolicy.Exclude,
      },
      { followersCount: unknownField<number>() },
    );

    expect(result.status).toBe(FilterEvaluationStatus.Unknown);
    expect(result.disposition).toBe(DiscoveryDisposition.Exclude);
    expect(result.unknownValuesPolicy).toBe(UnknownValuesPolicy.Exclude);
  });

  it('reports unavailable platform capabilities as UNKNOWN with capability reasons', () => {
    const result = evaluate(
      {
        locations: ['madrid, españa'],
        followers: { min: 1 },
        accountTypes: [AccountType.Creator],
        categories: ['technology'],
        languages: ['es'],
      },
      {
        location: unavailableField<string>(),
        followersCount: unavailableField<number>(),
        accountType: unavailableField<AccountType>(),
        categories: unavailableField<readonly string[]>(),
        languages: unavailableField<readonly string[]>(),
      },
    );

    expect(result.status).toBe(FilterEvaluationStatus.Unknown);
    expect(reasonCodes(result)).toEqual([
      FilterReasonCode.LocationMissing,
      FilterReasonCode.SourceCapabilityUnavailable,
      FilterReasonCode.FollowersUnknown,
      FilterReasonCode.SourceCapabilityUnavailable,
      FilterReasonCode.AccountTypeUnknown,
      FilterReasonCode.SourceCapabilityUnavailable,
      FilterReasonCode.CategoriesUnknown,
      FilterReasonCode.SourceCapabilityUnavailable,
      FilterReasonCode.LanguagesUnknown,
      FilterReasonCode.SourceCapabilityUnavailable,
    ]);
    expect(result.criteria[1]?.reasons).toEqual([
      {
        code: FilterReasonCode.FollowersUnknown,
        criterion: DiscoveryCriterion.Followers,
        field: ObservationField.FollowersCount,
      },
      {
        code: FilterReasonCode.SourceCapabilityUnavailable,
        criterion: DiscoveryCriterion.Followers,
        field: ObservationField.FollowersCount,
      },
    ]);
  });

  it('treats a missing observation as UNKNOWN for every configured criterion', () => {
    const allUnknown = evaluateDiscoveryCriteria(
      DiscoveryCriteria.create(ALL_CRITERIA),
      undefined,
      { evaluatedAt: DEFAULT_EVALUATED_AT },
    );

    expect(allUnknown.status).toBe(FilterEvaluationStatus.Unknown);
    expect(allUnknown.disposition).toBe(DiscoveryDisposition.SeparateReview);
    expect(reasonCodes(allUnknown)).toEqual([
      FilterReasonCode.LocationMissing,
      FilterReasonCode.FollowersUnknown,
      FilterReasonCode.AccountTypeUnknown,
      FilterReasonCode.CategoriesUnknown,
      FilterReasonCode.LanguagesUnknown,
      FilterReasonCode.ObservationFreshnessUnknown,
    ]);

    const emptyCriteria = evaluateDiscoveryCriteria(DiscoveryCriteria.create(), undefined, {
      evaluatedAt: DEFAULT_EVALUATED_AT,
    });
    expect(emptyCriteria.status).toBe(FilterEvaluationStatus.Match);
  });

  it('lets a definite NO_MATCH dominate UNKNOWN while retaining both reasons', () => {
    const result = evaluate(
      { locations: ['Bogotá'], followers: { min: 1 } },
      { followersCount: unknownField<number>() },
    );

    expect(result.status).toBe(FilterEvaluationStatus.NoMatch);
    expect(result.disposition).toBe(DiscoveryDisposition.NoMatch);
    expect(reasonCodes(result)).toEqual([
      FilterReasonCode.LocationDeclaredMismatch,
      FilterReasonCode.FollowersUnknown,
    ]);
    expect(result.criteria.map((criterion) => criterion.status)).toEqual([
      FilterEvaluationStatus.NoMatch,
      FilterEvaluationStatus.Unknown,
    ]);
  });

  it('evaluates observation freshness at the exact age boundary', () => {
    const freshBoundary = evaluate({ maxObservationAgeDays: 10 }, {}, '2026-06-11T12:00:00.000Z');
    const staleBoundary = evaluate({ maxObservationAgeDays: 10 }, {}, '2026-06-11T12:00:00.001Z');

    expect(freshBoundary.status).toBe(FilterEvaluationStatus.Match);
    expect(reasonCodes(freshBoundary)).toEqual([FilterReasonCode.ObservationFresh]);
    expect(staleBoundary.status).toBe(FilterEvaluationStatus.NoMatch);
    expect(reasonCodes(staleBoundary)).toEqual([FilterReasonCode.ObservationStale]);
  });

  it('is deterministic for identical inputs', () => {
    const first = evaluate(ALL_CRITERIA);
    const second = evaluate(ALL_CRITERIA);

    expect(second).toEqual(first);
  });

  it('rejects invalid criteria, observations, and evaluation context', () => {
    const criteria = DiscoveryCriteria.create();
    const observation = createAvailableObservation();

    expect(() =>
      evaluateDiscoveryCriteria({} as unknown as DiscoveryCriteria, observation, {
        evaluatedAt: DEFAULT_EVALUATED_AT,
      }),
    ).toThrow(InvalidFilterEvaluationError);
    expect(() =>
      evaluateDiscoveryCriteria(criteria, {} as unknown as typeof observation, {
        evaluatedAt: DEFAULT_EVALUATED_AT,
      }),
    ).toThrow(InvalidFilterEvaluationError);
    expect(() =>
      evaluateDiscoveryCriteria(
        criteria,
        observation,
        null as unknown as { readonly evaluatedAt: string },
      ),
    ).toThrow(InvalidFilterEvaluationError);
    expect(() =>
      evaluateDiscoveryCriteria(criteria, observation, {
        evaluatedAt: 42 as unknown as string,
      }),
    ).toThrow(InvalidFilterEvaluationError);
    expect(() =>
      evaluateDiscoveryCriteria(criteria, observation, { evaluatedAt: 'not-a-date' }),
    ).toThrow(InvalidFilterEvaluationError);
  });

  it('keeps platform independent: observations carry their own platform and availability', () => {
    const otherPlatformObservation = createAvailableObservation({
      platform: EXAMPLE_PLATFORM,
      followersCount: unavailableField<number>(),
    });
    const result = evaluateDiscoveryCriteria(
      DiscoveryCriteria.create({ followers: { min: 1 } }),
      otherPlatformObservation,
      { evaluatedAt: DEFAULT_EVALUATED_AT },
    );

    expect(result.status).toBe(FilterEvaluationStatus.Unknown);
    expect(reasonCodes(result)).toEqual([
      FilterReasonCode.FollowersUnknown,
      FilterReasonCode.SourceCapabilityUnavailable,
    ]);
  });
});
