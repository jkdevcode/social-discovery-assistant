import type { ReviewDecision } from '../../domain/entities/review-decision.js';
import type { Profile } from '../../domain/entities/profile.js';

/**
 * Describes review-history availability without adding another review status
 * beside the state already held by Profile.
 *
 * `complete` means every decision is available and replayed through
 * ProfileReview.fromHistory, with a result matching the reliable projection.
 * `incomplete` means a gap or unavailable payload is known; Profile.review is
 * restored from the reliable projection. Its side list contains only real,
 * verified decisions not representable there without implying a complete
 * transition chain. Those decisions have unique IDs, do not overlap
 * profile.review.history, and are not authority for current review state.
 * `projection-restored` means no review decision history is available.
 */
export type ReviewHistoryProvenance =
  | { readonly kind: 'complete' }
  | {
      readonly kind: 'incomplete';
      readonly availableDecisions: readonly ReviewDecision[];
    }
  | { readonly kind: 'projection-restored' };

export interface ProfileSnapshot {
  /** The sole Domain state in this snapshot, including its current review state. */
  readonly profile: Profile;
  readonly reviewHistory: ReviewHistoryProvenance;
}

/**
 * A `state-unavailable` result carries no Profile and cannot authorize
 * contact. This is distinct from an incomplete but reliable projection.
 */
export type ProfileLookupResult =
  | { readonly kind: 'found'; readonly snapshot: ProfileSnapshot }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'state-unavailable' };
