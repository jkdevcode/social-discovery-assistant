export const ReviewDecisionProvenance = {
  Manual: 'manual',
} as const;

export type ReviewDecisionProvenance =
  (typeof ReviewDecisionProvenance)[keyof typeof ReviewDecisionProvenance];

export function isReviewDecisionProvenance(value: unknown): value is ReviewDecisionProvenance {
  return Object.values(ReviewDecisionProvenance).some((provenance) => provenance === value);
}
