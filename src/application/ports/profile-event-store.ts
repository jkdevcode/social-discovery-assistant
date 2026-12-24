import type { ProfileEvent } from '../../domain/entities/profile-event.js';
import type { Profile } from '../../domain/entities/profile.js';
import type { ProfileIdentity } from '../../domain/value-objects/profile-identity.js';
import type { AppendProfileEventResult } from '../dto/append-profile-event-result.js';

export interface ProfileEventStore {
  /**
   * Appends an event idempotently. `inserted: false` means the persisted event
   * is canonically identical; callers must not repeat projection or history
   * writes. Reusing a key for different content or a different profile fails.
   *
   * Event identity and any profile ID in its payload must agree with the
   * persisted profile. A registration uses its payload profileId; other typed
   * events must not create a profile implicitly. The deprecated legacy-event
   * bridge retains its historical compatibility behavior.
   * `AppendProfileEventResult.currentStatus` remains a legacy projection value
   * and is not an authorization source.
   *
   * When obtained from ApplicationTransaction, this operation participates in
   * that UoW and must not commit independently.
   */
  append(event: ProfileEvent): AppendProfileEventResult;

  /**
   * @deprecated Use the transaction-scoped ProfileRepository for new
   * application reads; this legacy lookup does not report review-history
   * provenance and is not sufficient for contact authorization.
   */
  findByIdentity(identity: ProfileIdentity): Profile | undefined;
}
