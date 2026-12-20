export const ProfileExistenceStatus = {
  Active: 'active',
  Archived: 'archived',
} as const;

export type ProfileExistenceStatus =
  (typeof ProfileExistenceStatus)[keyof typeof ProfileExistenceStatus];

export function isProfileExistenceStatus(value: unknown): value is ProfileExistenceStatus {
  return Object.values(ProfileExistenceStatus).some((status) => status === value);
}
