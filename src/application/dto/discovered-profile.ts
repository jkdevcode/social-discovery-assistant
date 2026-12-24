import type { ProfileObservation } from '../../domain/entities/profile-observation.js';
import type { AccountType, ObservationProvenance } from '../../domain/enums/observation.js';
import type { ObservedField } from '../../domain/entities/profile-observation.js';

export type DiscoveredProfileIdentityInput =
  | { readonly kind: 'external-id'; readonly value: string }
  | { readonly kind: 'canonical-url'; readonly value: string };

export interface DiscoveredProfileMetadata {
  readonly location: ObservedField<string>;
  readonly followersCount: ObservedField<number>;
  readonly accountType: ObservedField<AccountType>;
  readonly categories: ObservedField<readonly string[]>;
  readonly languages: ObservedField<readonly string[]>;
}

/**
 * One offline discovery snapshot. A username is a mutable alias, not identity.
 */
export interface ImportDiscoveredProfileCommand {
  readonly source: string;
  readonly sourceRecordId: string;
  readonly platform: string;
  readonly identity: DiscoveredProfileIdentityInput;
  readonly username?: string;
  readonly observedAt: string;
  readonly provenance: ObservationProvenance;
  readonly metadata: DiscoveredProfileMetadata;
}

export interface ImportDiscoveredProfileResult {
  readonly identityResolution: 'created' | 'existing';
  readonly change: 'created' | 'updated' | 'unchanged';
  readonly profile: import('./profile-snapshot.js').ProfileSnapshot;
  readonly observation: ProfileObservation;
}
