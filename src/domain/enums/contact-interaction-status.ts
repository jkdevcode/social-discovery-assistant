export const ContactInteractionStatus = {
  RequestPending: 'request-pending',
  RequestCancelled: 'request-cancelled',
  ConnectionEstablished: 'connection-established',
  ConversationStarted: 'conversation-started',
} as const;

export type ContactInteractionStatus =
  (typeof ContactInteractionStatus)[keyof typeof ContactInteractionStatus];

export function isContactInteractionStatus(value: unknown): value is ContactInteractionStatus {
  return Object.values(ContactInteractionStatus).some((status) => status === value);
}
