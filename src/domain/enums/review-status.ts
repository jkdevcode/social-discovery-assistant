export const ReviewStatus = {
  PendingReview: 'pending-review',
  Approved: 'approved',
  Rejected: 'rejected',
  DoNotContact: 'do-not-contact',
} as const;

export type ReviewStatus = (typeof ReviewStatus)[keyof typeof ReviewStatus];

export type ReviewDecisionType = ReviewStatus;

export function isReviewStatus(value: unknown): value is ReviewStatus {
  return Object.values(ReviewStatus).some((status) => status === value);
}
