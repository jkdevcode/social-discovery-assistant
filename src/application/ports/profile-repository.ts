import type { Profile } from '../../domain/entities/profile.js';
import type { ProfileIdentity } from '../../domain/value-objects/profile-identity.js';
import type { ProfileLookupResult, ProfileSnapshot } from '../dto/profile-snapshot.js';

/**
 * Reads a profile aggregate and updates its projection.
 *
 * Reads and writes must be performed through the instance scoped to the
 * current ApplicationUnitOfWork. A returned `found` snapshot has a reliable
 * current Profile state; review-history completeness is reported separately.
 * When history is incomplete or projection-restored, `profile.review` is
 * restored from that reliable projection rather than inferred from partial
 * decisions. The read composes the profile projection with review history
 * persisted by ReviewRepository; ProfileRepository does not own/write decision
 * history.
 */
export interface ProfileRepository {
  findById(profileId: string): ProfileLookupResult;
  findByIdentity(identity: ProfileIdentity): ProfileLookupResult;

  /**
   * Updates only the profile identified by `expected`, which must have been
   * read in this same UoW. Implementations must not reassign an identity or
   * silently update a different profile. If a concurrent write invalidated
   * `expected`, return `conflict` without writing.
   */
  update(expected: ProfileSnapshot, next: Profile): 'updated' | 'conflict';
}
