import {
  isAccountType,
  isObservationFieldAvailability,
  isObservationProvenance,
  ObservationFieldAvailability,
  type AccountType,
  type ObservationProvenance,
} from '../enums/observation.js';
import { InvalidProfileObservationError } from '../errors/invalid-profile-observation-error.js';
import {
  containsControlCharacters,
  isStringArray,
  normalizeIsoTimestamp,
  normalizeRequiredText,
} from '../validation/domain-validation.js';
import { normalizeComparableText, normalizeLanguageTag } from '../value-objects/filter-values.js';
import { SocialPlatform } from '../value-objects/social-platform.js';

export type ObservedField<T> =
  | { readonly availability: 'available'; readonly value: T }
  | { readonly availability: 'unknown' }
  | { readonly availability: 'unavailable' };

export function availableField<T>(value: T): ObservedField<T> {
  return { availability: 'available', value };
}

export function unknownField<T>(): ObservedField<T> {
  return { availability: 'unknown' };
}

export function unavailableField<T>(): ObservedField<T> {
  return { availability: 'unavailable' };
}

export interface ProfileObservationInput {
  readonly id: string;
  readonly profileId: string;
  readonly platform: SocialPlatform;
  readonly observedAt: string;
  readonly source: string;
  readonly provenance: ObservationProvenance;
  readonly location: ObservedField<string>;
  readonly followersCount: ObservedField<number>;
  readonly accountType: ObservedField<AccountType>;
  readonly categories: ObservedField<readonly string[]>;
  readonly languages: ObservedField<readonly string[]>;
}

/**
 * Timestamped snapshot of explicitly observed public/authorized fields.
 * Unknown and unavailable are represented separately from real values:
 * an unknown follower count is never treated as zero.
 */
export class ProfileObservation {
  private constructor(
    public readonly id: string,
    public readonly profileId: string,
    public readonly platform: SocialPlatform,
    public readonly observedAt: string,
    public readonly source: string,
    public readonly provenance: ObservationProvenance,
    public readonly location: ObservedField<string>,
    public readonly followersCount: ObservedField<number>,
    public readonly accountType: ObservedField<AccountType>,
    public readonly categories: ObservedField<readonly string[]>,
    public readonly languages: ObservedField<readonly string[]>,
  ) {}

  public static create(input: ProfileObservationInput): ProfileObservation {
    const id = normalizeRequiredText(input.id, 200);
    const profileId = normalizeRequiredText(input.profileId, 200);

    if (id === undefined) {
      throw new InvalidProfileObservationError(
        'Observation ID must contain 1 to 200 printable characters.',
      );
    }

    if (profileId === undefined) {
      throw new InvalidProfileObservationError(
        'Observation profile ID must contain 1 to 200 printable characters.',
      );
    }

    if (!(input.platform instanceof SocialPlatform)) {
      throw new InvalidProfileObservationError('Observation requires a valid social platform.');
    }

    const observedAt = normalizeIsoTimestamp(input.observedAt);

    if (observedAt === undefined) {
      throw new InvalidProfileObservationError(
        'Observation observedAt must be a valid date and time.',
      );
    }

    const source = normalizeRequiredText(input.source, 100);

    if (source === undefined) {
      throw new InvalidProfileObservationError(
        'Observation source must contain 1 to 100 printable characters.',
      );
    }

    if (!isObservationProvenance(input.provenance)) {
      throw new InvalidProfileObservationError('Observation provenance is not supported.');
    }

    const location = normalizeObservedField(input.location, 'location', normalizeLocationValue);
    const followersCount = normalizeObservedField(
      input.followersCount,
      'followersCount',
      normalizeFollowersValue,
    );
    const accountType = normalizeObservedField(
      input.accountType,
      'accountType',
      normalizeAccountTypeValue,
    );
    const categories = normalizeObservedField(
      input.categories,
      'categories',
      normalizeCategoriesValue,
    );
    const languages = normalizeObservedField(input.languages, 'languages', normalizeLanguagesValue);

    return new ProfileObservation(
      id,
      profileId,
      input.platform,
      observedAt,
      source,
      input.provenance,
      location,
      followersCount,
      accountType,
      categories,
      languages,
    );
  }
}

function normalizeObservedField<T>(
  field: ObservedField<T>,
  label: string,
  normalizeValue: (value: unknown) => T | undefined,
): ObservedField<T> {
  if (field === null || typeof field !== 'object') {
    throw new InvalidProfileObservationError(`Observation field "${label}" is invalid.`);
  }

  const candidate = field as { readonly availability?: unknown; readonly value?: unknown };

  if (!isObservationFieldAvailability(candidate.availability)) {
    throw new InvalidProfileObservationError(
      `Observation field "${label}" has an unsupported availability.`,
    );
  }

  if (candidate.availability === ObservationFieldAvailability.Unknown) {
    return { availability: 'unknown' };
  }

  if (candidate.availability === ObservationFieldAvailability.Unavailable) {
    return { availability: 'unavailable' };
  }

  const value = normalizeValue(candidate.value);

  if (value === undefined) {
    throw new InvalidProfileObservationError(
      `Observation field "${label}" has an invalid available value.`,
    );
  }

  return { availability: 'available', value };
}

function normalizeLocationValue(value: unknown): string | undefined {
  if (typeof value !== 'string' || containsControlCharacters(value)) {
    return undefined;
  }

  const normalized = normalizeComparableText(value);

  return normalized.length === 0 || normalized.length > 200 ? undefined : normalized;
}

function normalizeFollowersValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function normalizeAccountTypeValue(value: unknown): AccountType | undefined {
  return isAccountType(value) ? value : undefined;
}

function normalizeCategoriesValue(value: unknown): readonly string[] | undefined {
  return normalizeStringList(value, 50, 100, normalizeComparableText);
}

function normalizeLanguagesValue(value: unknown): readonly string[] | undefined {
  return normalizeStringList(value, 50, 40, normalizeLanguageTag);
}

function normalizeStringList(
  value: unknown,
  maxItems: number,
  maxItemLength: number,
  normalize: (value: string) => string | undefined,
): readonly string[] | undefined {
  if (!isStringArray(value) || value.length > maxItems) {
    return undefined;
  }

  const normalized = new Set<string>();

  for (const item of value) {
    if (containsControlCharacters(item)) {
      return undefined;
    }

    const candidate = normalize(item);

    if (candidate === undefined || candidate.length === 0 || candidate.length > maxItemLength) {
      return undefined;
    }

    normalized.add(candidate);
  }

  return [...normalized].sort();
}
