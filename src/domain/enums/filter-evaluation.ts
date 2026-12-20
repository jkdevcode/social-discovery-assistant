export const UnknownValuesPolicy = {
  SeparateReview: 'separate-review',
  Exclude: 'exclude',
} as const;

export type UnknownValuesPolicy = (typeof UnknownValuesPolicy)[keyof typeof UnknownValuesPolicy];

export function isUnknownValuesPolicy(value: unknown): value is UnknownValuesPolicy {
  return Object.values(UnknownValuesPolicy).some((policy) => policy === value);
}

export const FilterEvaluationStatus = {
  Match: 'MATCH',
  NoMatch: 'NO_MATCH',
  Unknown: 'UNKNOWN',
} as const;

export type FilterEvaluationStatus =
  (typeof FilterEvaluationStatus)[keyof typeof FilterEvaluationStatus];

export const DiscoveryDisposition = {
  Match: 'match',
  NoMatch: 'no-match',
  SeparateReview: 'separate-review',
  Exclude: 'exclude',
} as const;

export type DiscoveryDisposition = (typeof DiscoveryDisposition)[keyof typeof DiscoveryDisposition];

export const DiscoveryCriterion = {
  Location: 'location',
  Followers: 'followers',
  AccountType: 'account-type',
  Categories: 'categories',
  Languages: 'languages',
  ObservationFreshness: 'observation-freshness',
} as const;

export type DiscoveryCriterion = (typeof DiscoveryCriterion)[keyof typeof DiscoveryCriterion];

export const FilterReasonCode = {
  LocationMissing: 'LOCATION_MISSING',
  LocationDeclaredMismatch: 'LOCATION_DECLARED_MISMATCH',
  LocationMatch: 'LOCATION_MATCH',
  FollowersUnknown: 'FOLLOWERS_UNKNOWN',
  FollowersBelowMinimum: 'FOLLOWERS_BELOW_MINIMUM',
  FollowersAboveMaximum: 'FOLLOWERS_ABOVE_MAXIMUM',
  FollowersWithinRange: 'FOLLOWERS_WITHIN_RANGE',
  AccountTypeUnknown: 'ACCOUNT_TYPE_UNKNOWN',
  AccountTypeMismatch: 'ACCOUNT_TYPE_MISMATCH',
  AccountTypeMatch: 'ACCOUNT_TYPE_MATCH',
  CategoriesUnknown: 'CATEGORIES_UNKNOWN',
  CategoriesMismatch: 'CATEGORIES_MISMATCH',
  CategoriesMatch: 'CATEGORIES_MATCH',
  LanguagesUnknown: 'LANGUAGES_UNKNOWN',
  LanguagesMismatch: 'LANGUAGES_MISMATCH',
  LanguagesMatch: 'LANGUAGES_MATCH',
  ObservationStale: 'OBSERVATION_STALE',
  ObservationFresh: 'OBSERVATION_FRESH',
  ObservationFreshnessUnknown: 'OBSERVATION_FRESHNESS_UNKNOWN',
  SourceCapabilityUnavailable: 'SOURCE_CAPABILITY_UNAVAILABLE',
} as const;

export type FilterReasonCode = (typeof FilterReasonCode)[keyof typeof FilterReasonCode];
