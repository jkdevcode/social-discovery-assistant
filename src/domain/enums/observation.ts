export const AccountType = {
  Personal: 'personal',
  Creator: 'creator',
  Business: 'business',
  Organization: 'organization',
  Other: 'other',
} as const;

export type AccountType = (typeof AccountType)[keyof typeof AccountType];

export function isAccountType(value: unknown): value is AccountType {
  return Object.values(AccountType).some((type) => type === value);
}

export const ObservationFieldAvailability = {
  Available: 'available',
  Unknown: 'unknown',
  Unavailable: 'unavailable',
} as const;

export type ObservationFieldAvailability =
  (typeof ObservationFieldAvailability)[keyof typeof ObservationFieldAvailability];

export function isObservationFieldAvailability(
  value: unknown,
): value is ObservationFieldAvailability {
  return Object.values(ObservationFieldAvailability).some((availability) => availability === value);
}

export const ObservationProvenance = {
  PublicDeclared: 'public-declared',
  AuthorizedSource: 'authorized-source',
} as const;

export type ObservationProvenance =
  (typeof ObservationProvenance)[keyof typeof ObservationProvenance];

export function isObservationProvenance(value: unknown): value is ObservationProvenance {
  return Object.values(ObservationProvenance).some((provenance) => provenance === value);
}
