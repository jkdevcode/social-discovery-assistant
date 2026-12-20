import {
  DiscoveryCriterion,
  DiscoveryDisposition,
  FilterEvaluationStatus,
  FilterReasonCode,
  UnknownValuesPolicy,
} from '../enums/filter-evaluation.js';
import { ObservationFieldAvailability, type AccountType } from '../enums/observation.js';
import { InvalidFilterEvaluationError } from '../errors/invalid-filter-evaluation-error.js';
import { normalizeIsoTimestamp } from '../validation/domain-validation.js';
import { normalizeComparableText } from '../value-objects/filter-values.js';
import { DiscoveryCriteria, type FollowersRange } from '../value-objects/discovery-criteria.js';
import { ProfileObservation, type ObservedField } from '../entities/profile-observation.js';

export const ObservationField = {
  Location: 'location',
  FollowersCount: 'followersCount',
  AccountType: 'accountType',
  Categories: 'categories',
  Languages: 'languages',
  ObservedAt: 'observedAt',
} as const;

export type ObservationField = (typeof ObservationField)[keyof typeof ObservationField];

export interface FilterReason {
  readonly code: FilterReasonCode;
  readonly criterion: DiscoveryCriterion;
  readonly field: ObservationField;
}

export interface CriterionEvaluation {
  readonly criterion: DiscoveryCriterion;
  readonly status: FilterEvaluationStatus;
  readonly reasons: readonly FilterReason[];
}

export interface DiscoveryEvaluationContext {
  readonly evaluatedAt: string;
}

export interface DiscoveryEvaluationResult {
  readonly status: FilterEvaluationStatus;
  readonly disposition: DiscoveryDisposition;
  readonly criteria: readonly CriterionEvaluation[];
  readonly reasons: readonly FilterReason[];
  readonly unknownValuesPolicy: UnknownValuesPolicy;
}

const MILLISECONDS_PER_DAY = 86_400_000;

/**
 * Pure, deterministic filter evaluation.
 * Unknown values and unavailable platform capabilities produce UNKNOWN and never match or count as zero.
 * Unknown results are kept separate from NO_MATCH; the criteria's policy controls the disposition
 * (separate review or explicit exclusion) without changing the three-valued filter status.
 */
export function evaluateDiscoveryCriteria(
  criteria: DiscoveryCriteria,
  observation: ProfileObservation | undefined,
  context: DiscoveryEvaluationContext,
): DiscoveryEvaluationResult {
  if (!(criteria instanceof DiscoveryCriteria)) {
    throw new InvalidFilterEvaluationError('Discovery criteria is invalid.');
  }

  if (observation !== undefined && !(observation instanceof ProfileObservation)) {
    throw new InvalidFilterEvaluationError('Profile observation is invalid.');
  }

  if (context === null || typeof context !== 'object' || typeof context.evaluatedAt !== 'string') {
    throw new InvalidFilterEvaluationError(
      'Discovery evaluation requires an evaluatedAt timestamp.',
    );
  }

  const evaluatedAt = normalizeIsoTimestamp(context.evaluatedAt);

  if (evaluatedAt === undefined) {
    throw new InvalidFilterEvaluationError(
      'Discovery evaluation evaluatedAt must be a valid date and time.',
    );
  }

  const evaluatedAtMs = Date.parse(evaluatedAt);
  const results: CriterionEvaluation[] = [];

  if (criteria.locations !== undefined) {
    results.push(evaluateLocation(criteria.locations, observation));
  }

  if (criteria.followers !== undefined) {
    results.push(evaluateFollowers(criteria.followers, observation));
  }

  if (criteria.accountTypes !== undefined) {
    results.push(evaluateAccountType(criteria.accountTypes, observation));
  }

  if (criteria.categories !== undefined) {
    results.push(evaluateCategories(criteria.categories, observation));
  }

  if (criteria.languages !== undefined) {
    results.push(evaluateLanguages(criteria.languages, observation));
  }

  if (criteria.maxObservationAgeDays !== undefined) {
    results.push(
      evaluateObservationFreshness(criteria.maxObservationAgeDays, observation, evaluatedAtMs),
    );
  }

  const hasNoMatch = results.some((result) => result.status === FilterEvaluationStatus.NoMatch);
  const hasUnknown = results.some((result) => result.status === FilterEvaluationStatus.Unknown);

  const status = hasNoMatch
    ? FilterEvaluationStatus.NoMatch
    : hasUnknown
      ? FilterEvaluationStatus.Unknown
      : FilterEvaluationStatus.Match;

  const disposition =
    status === FilterEvaluationStatus.Match
      ? DiscoveryDisposition.Match
      : status === FilterEvaluationStatus.NoMatch
        ? DiscoveryDisposition.NoMatch
        : criteria.unknownValuesPolicy === UnknownValuesPolicy.Exclude
          ? DiscoveryDisposition.Exclude
          : DiscoveryDisposition.SeparateReview;

  return {
    status,
    disposition,
    criteria: results,
    reasons: results.flatMap((result) => result.reasons),
    unknownValuesPolicy: criteria.unknownValuesPolicy,
  };
}

function evaluateLocation(
  locations: readonly string[],
  observation: ProfileObservation | undefined,
): CriterionEvaluation {
  const criterion = DiscoveryCriterion.Location;
  const resolved = resolveField(
    observation?.location,
    criterion,
    ObservationField.Location,
    FilterReasonCode.LocationMissing,
  );

  if (resolved.kind === 'evaluated') {
    return resolved.result;
  }

  return locations.includes(normalizeComparableText(resolved.value))
    ? criterionResult(criterion, FilterEvaluationStatus.Match, [
        filterReason(FilterReasonCode.LocationMatch, criterion, ObservationField.Location),
      ])
    : criterionResult(criterion, FilterEvaluationStatus.NoMatch, [
        filterReason(
          FilterReasonCode.LocationDeclaredMismatch,
          criterion,
          ObservationField.Location,
        ),
      ]);
}

function evaluateFollowers(
  followers: FollowersRange,
  observation: ProfileObservation | undefined,
): CriterionEvaluation {
  const criterion = DiscoveryCriterion.Followers;
  const resolved = resolveField(
    observation?.followersCount,
    criterion,
    ObservationField.FollowersCount,
    FilterReasonCode.FollowersUnknown,
  );

  if (resolved.kind === 'evaluated') {
    return resolved.result;
  }

  const count = resolved.value;

  if (followers.min !== undefined && count < followers.min) {
    return criterionResult(criterion, FilterEvaluationStatus.NoMatch, [
      filterReason(
        FilterReasonCode.FollowersBelowMinimum,
        criterion,
        ObservationField.FollowersCount,
      ),
    ]);
  }

  if (followers.max !== undefined && count > followers.max) {
    return criterionResult(criterion, FilterEvaluationStatus.NoMatch, [
      filterReason(
        FilterReasonCode.FollowersAboveMaximum,
        criterion,
        ObservationField.FollowersCount,
      ),
    ]);
  }

  return criterionResult(criterion, FilterEvaluationStatus.Match, [
    filterReason(FilterReasonCode.FollowersWithinRange, criterion, ObservationField.FollowersCount),
  ]);
}

function evaluateAccountType(
  accountTypes: readonly AccountType[],
  observation: ProfileObservation | undefined,
): CriterionEvaluation {
  const criterion = DiscoveryCriterion.AccountType;
  const resolved = resolveField(
    observation?.accountType,
    criterion,
    ObservationField.AccountType,
    FilterReasonCode.AccountTypeUnknown,
  );

  if (resolved.kind === 'evaluated') {
    return resolved.result;
  }

  return accountTypes.includes(resolved.value)
    ? criterionResult(criterion, FilterEvaluationStatus.Match, [
        filterReason(FilterReasonCode.AccountTypeMatch, criterion, ObservationField.AccountType),
      ])
    : criterionResult(criterion, FilterEvaluationStatus.NoMatch, [
        filterReason(FilterReasonCode.AccountTypeMismatch, criterion, ObservationField.AccountType),
      ]);
}

function evaluateCategories(
  categories: readonly string[],
  observation: ProfileObservation | undefined,
): CriterionEvaluation {
  const criterion = DiscoveryCriterion.Categories;
  const resolved = resolveField(
    observation?.categories,
    criterion,
    ObservationField.Categories,
    FilterReasonCode.CategoriesUnknown,
  );

  if (resolved.kind === 'evaluated') {
    return resolved.result;
  }

  const observed = new Set(resolved.value.map((category) => normalizeComparableText(category)));
  const matches = categories.some((category) => observed.has(category));

  return matches
    ? criterionResult(criterion, FilterEvaluationStatus.Match, [
        filterReason(FilterReasonCode.CategoriesMatch, criterion, ObservationField.Categories),
      ])
    : criterionResult(criterion, FilterEvaluationStatus.NoMatch, [
        filterReason(FilterReasonCode.CategoriesMismatch, criterion, ObservationField.Categories),
      ]);
}

function evaluateLanguages(
  languages: readonly string[],
  observation: ProfileObservation | undefined,
): CriterionEvaluation {
  const criterion = DiscoveryCriterion.Languages;
  const resolved = resolveField(
    observation?.languages,
    criterion,
    ObservationField.Languages,
    FilterReasonCode.LanguagesUnknown,
  );

  if (resolved.kind === 'evaluated') {
    return resolved.result;
  }

  const observed = new Set(resolved.value.map((language) => language.toLowerCase()));
  const matches = languages.some((language) => observed.has(language));

  return matches
    ? criterionResult(criterion, FilterEvaluationStatus.Match, [
        filterReason(FilterReasonCode.LanguagesMatch, criterion, ObservationField.Languages),
      ])
    : criterionResult(criterion, FilterEvaluationStatus.NoMatch, [
        filterReason(FilterReasonCode.LanguagesMismatch, criterion, ObservationField.Languages),
      ]);
}

function evaluateObservationFreshness(
  maxObservationAgeDays: number,
  observation: ProfileObservation | undefined,
  evaluatedAtMs: number,
): CriterionEvaluation {
  const criterion = DiscoveryCriterion.ObservationFreshness;

  if (observation === undefined) {
    return criterionResult(criterion, FilterEvaluationStatus.Unknown, [
      filterReason(
        FilterReasonCode.ObservationFreshnessUnknown,
        criterion,
        ObservationField.ObservedAt,
      ),
    ]);
  }

  const ageMs = evaluatedAtMs - Date.parse(observation.observedAt);
  const stale = ageMs > maxObservationAgeDays * MILLISECONDS_PER_DAY;

  return stale
    ? criterionResult(criterion, FilterEvaluationStatus.NoMatch, [
        filterReason(FilterReasonCode.ObservationStale, criterion, ObservationField.ObservedAt),
      ])
    : criterionResult(criterion, FilterEvaluationStatus.Match, [
        filterReason(FilterReasonCode.ObservationFresh, criterion, ObservationField.ObservedAt),
      ]);
}

type ResolvedField<T> =
  | { readonly kind: 'available'; readonly value: T }
  | { readonly kind: 'evaluated'; readonly result: CriterionEvaluation };

function resolveField<T>(
  field: ObservedField<T> | undefined,
  criterion: DiscoveryCriterion,
  fieldName: ObservationField,
  unknownCode: FilterReasonCode,
): ResolvedField<T> {
  if (field === undefined || field.availability === ObservationFieldAvailability.Unknown) {
    return {
      kind: 'evaluated',
      result: criterionResult(criterion, FilterEvaluationStatus.Unknown, [
        filterReason(unknownCode, criterion, fieldName),
      ]),
    };
  }

  if (field.availability === ObservationFieldAvailability.Unavailable) {
    return {
      kind: 'evaluated',
      result: criterionResult(criterion, FilterEvaluationStatus.Unknown, [
        filterReason(unknownCode, criterion, fieldName),
        filterReason(FilterReasonCode.SourceCapabilityUnavailable, criterion, fieldName),
      ]),
    };
  }

  return { kind: 'available', value: field.value };
}

function criterionResult(
  criterion: DiscoveryCriterion,
  status: FilterEvaluationStatus,
  reasons: readonly FilterReason[],
): CriterionEvaluation {
  return { criterion, status, reasons };
}

function filterReason(
  code: FilterReasonCode,
  criterion: DiscoveryCriterion,
  field: ObservationField,
): FilterReason {
  return { code, criterion, field };
}
