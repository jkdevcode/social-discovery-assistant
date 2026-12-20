import { isUnknownValuesPolicy, UnknownValuesPolicy } from '../enums/filter-evaluation.js';
import { isAccountType, type AccountType } from '../enums/observation.js';
import { InvalidDiscoveryCriteriaError } from '../errors/invalid-discovery-criteria-error.js';
import { containsControlCharacters, isStringArray } from '../validation/domain-validation.js';
import { normalizeComparableText, normalizeLanguageTag } from './filter-values.js';

export interface FollowersRangeInput {
  readonly min?: number;
  readonly max?: number;
}

export interface FollowersRange {
  readonly min: number | undefined;
  readonly max: number | undefined;
}

export interface DiscoveryCriteriaInput {
  readonly locations?: readonly string[];
  readonly followers?: FollowersRangeInput;
  readonly accountTypes?: readonly AccountType[];
  readonly categories?: readonly string[];
  readonly languages?: readonly string[];
  readonly maxObservationAgeDays?: number;
  readonly unknownValuesPolicy?: UnknownValuesPolicy;
}

/**
 * Declarative, platform-agnostic discovery criteria.
 * Criteria describe required observable facts; missing capabilities are handled as UNKNOWN
 * during evaluation instead of assuming every platform exposes every field.
 */
export class DiscoveryCriteria {
  private constructor(
    public readonly locations: readonly string[] | undefined,
    public readonly followers: FollowersRange | undefined,
    public readonly accountTypes: readonly AccountType[] | undefined,
    public readonly categories: readonly string[] | undefined,
    public readonly languages: readonly string[] | undefined,
    public readonly maxObservationAgeDays: number | undefined,
    public readonly unknownValuesPolicy: UnknownValuesPolicy,
  ) {}

  public static create(input: DiscoveryCriteriaInput = {}): DiscoveryCriteria {
    if (input === null || typeof input !== 'object') {
      throw new InvalidDiscoveryCriteriaError('Discovery criteria must be an object.');
    }

    const locations =
      input.locations === undefined
        ? undefined
        : DiscoveryCriteria.normalizeTextCriterion(
            input.locations,
            'locations',
            50,
            200,
            normalizeComparableText,
          );

    const followers = DiscoveryCriteria.normalizeFollowersRange(input.followers);

    const accountTypes = DiscoveryCriteria.normalizeAccountTypes(input.accountTypes);

    const categories =
      input.categories === undefined
        ? undefined
        : DiscoveryCriteria.normalizeTextCriterion(
            input.categories,
            'categories',
            100,
            100,
            normalizeComparableText,
          );

    const languages =
      input.languages === undefined
        ? undefined
        : DiscoveryCriteria.normalizeLanguageCriterion(input.languages);

    const maxObservationAgeDays = DiscoveryCriteria.normalizeMaxAge(input.maxObservationAgeDays);

    const unknownValuesPolicy =
      input.unknownValuesPolicy === undefined
        ? UnknownValuesPolicy.SeparateReview
        : input.unknownValuesPolicy;

    if (!isUnknownValuesPolicy(unknownValuesPolicy)) {
      throw new InvalidDiscoveryCriteriaError('Unknown values policy is not supported.');
    }

    return new DiscoveryCriteria(
      locations,
      followers,
      accountTypes,
      categories,
      languages,
      maxObservationAgeDays,
      unknownValuesPolicy,
    );
  }

  private static normalizeTextCriterion(
    values: readonly string[],
    name: string,
    maxItems: number,
    maxItemLength: number,
    normalize: (value: string) => string,
  ): readonly string[] {
    if (!isStringArray(values) || values.length === 0 || values.length > maxItems) {
      throw new InvalidDiscoveryCriteriaError(
        `Criterion "${name}" must contain 1 to ${String(maxItems)} values.`,
      );
    }

    const normalized = new Set<string>();

    for (const value of values) {
      if (containsControlCharacters(value)) {
        throw new InvalidDiscoveryCriteriaError(`Criterion "${name}" contains an invalid value.`);
      }

      const candidate = normalize(value);

      if (candidate.length === 0 || candidate.length > maxItemLength) {
        throw new InvalidDiscoveryCriteriaError(`Criterion "${name}" contains an invalid value.`);
      }

      normalized.add(candidate);
    }

    return [...normalized].sort();
  }

  private static normalizeLanguageCriterion(values: readonly string[]): readonly string[] {
    if (!isStringArray(values) || values.length === 0 || values.length > 50) {
      throw new InvalidDiscoveryCriteriaError(
        'Criterion "languages" must contain 1 to 50 language tags.',
      );
    }

    const normalized = new Set<string>();

    for (const value of values) {
      const languageTag = normalizeLanguageTag(value);

      if (languageTag === undefined) {
        throw new InvalidDiscoveryCriteriaError('Criterion "languages" contains an invalid tag.');
      }

      normalized.add(languageTag);
    }

    return [...normalized].sort();
  }

  private static normalizeFollowersRange(
    range: FollowersRangeInput | undefined,
  ): FollowersRange | undefined {
    if (range === undefined) {
      return undefined;
    }

    if (range === null || typeof range !== 'object') {
      throw new InvalidDiscoveryCriteriaError('Followers criterion must be an object.');
    }

    const { min, max } = range;

    if (min === undefined && max === undefined) {
      throw new InvalidDiscoveryCriteriaError(
        'Followers criterion requires a minimum, a maximum, or both.',
      );
    }

    if (min !== undefined && (!Number.isSafeInteger(min) || min < 0)) {
      throw new InvalidDiscoveryCriteriaError(
        'Followers minimum must be a non-negative safe integer.',
      );
    }

    if (max !== undefined && (!Number.isSafeInteger(max) || max < 0)) {
      throw new InvalidDiscoveryCriteriaError(
        'Followers maximum must be a non-negative safe integer.',
      );
    }

    if (min !== undefined && max !== undefined && min > max) {
      throw new InvalidDiscoveryCriteriaError(
        'Followers minimum cannot be greater than the maximum.',
      );
    }

    return { min, max };
  }

  private static normalizeAccountTypes(
    values: readonly AccountType[] | undefined,
  ): readonly AccountType[] | undefined {
    if (values === undefined) {
      return undefined;
    }

    if (!Array.isArray(values) || values.length === 0 || values.length > 20) {
      throw new InvalidDiscoveryCriteriaError(
        'Criterion "accountTypes" must contain 1 to 20 account types.',
      );
    }

    const normalized = new Set<AccountType>();

    for (const value of values) {
      if (!isAccountType(value)) {
        throw new InvalidDiscoveryCriteriaError(
          'Criterion "accountTypes" contains an unsupported account type.',
        );
      }

      normalized.add(value);
    }

    return [...normalized].sort();
  }

  private static normalizeMaxAge(value: number | undefined): number | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (!Number.isSafeInteger(value) || value < 0 || value > 36500) {
      throw new InvalidDiscoveryCriteriaError(
        'Observation freshness must be an integer number of days between 0 and 36500.',
      );
    }

    return value;
  }
}
