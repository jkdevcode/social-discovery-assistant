export const ContactInteractionType = {
  OutboundRequest: 'outbound-request',
  ManualConnection: 'manual-connection',
} as const;

export type ContactInteractionType =
  (typeof ContactInteractionType)[keyof typeof ContactInteractionType];

export function isContactInteractionType(value: unknown): value is ContactInteractionType {
  return Object.values(ContactInteractionType).some((type) => type === value);
}
