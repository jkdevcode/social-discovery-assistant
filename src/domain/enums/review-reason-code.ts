export const ReviewReasonCode = {
  Relevant: 'relevant',
  NotRelevant: 'not-relevant',
  ContactNotDesired: 'contact-not-desired',
  ReopenForReview: 'reopen-for-review',
  RemoveDoNotContact: 'remove-do-not-contact',
  Other: 'other',
} as const;

export type ReviewReasonCode = (typeof ReviewReasonCode)[keyof typeof ReviewReasonCode];

export function isReviewReasonCode(value: unknown): value is ReviewReasonCode {
  return Object.values(ReviewReasonCode).some((code) => code === value);
}
