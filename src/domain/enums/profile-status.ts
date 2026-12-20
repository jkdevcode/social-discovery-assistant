/**
 * Legacy persisted projection values kept for compatibility with the existing SQLite adapter.
 * New domain rules must use ReviewStatus for review and ContactInteractionStatus for contact.
 */
export const ProfileStatus = {
  Unreviewed: 'unreviewed',
  Accepted: 'accepted',
  Dismissed: 'dismissed',
  Contacted: 'contacted',
  DoNotContact: 'do-not-contact',
} as const;

export type ProfileStatus = (typeof ProfileStatus)[keyof typeof ProfileStatus];

export function isProfileStatus(value: unknown): value is ProfileStatus {
  return Object.values(ProfileStatus).some((status) => status === value);
}
