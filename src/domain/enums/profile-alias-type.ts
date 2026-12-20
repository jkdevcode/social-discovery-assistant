export const ProfileAliasType = {
  Username: 'username',
  LegacyUsername: 'legacy-username',
  OtherIdentifier: 'other-identifier',
} as const;

export type ProfileAliasType = (typeof ProfileAliasType)[keyof typeof ProfileAliasType];

export function isProfileAliasType(value: unknown): value is ProfileAliasType {
  return Object.values(ProfileAliasType).some((type) => type === value);
}
