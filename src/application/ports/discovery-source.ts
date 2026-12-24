import type { ImportDiscoveredProfileCommand } from '../dto/discovered-profile.js';

/**
 * Offline or authorized discovery source contract. A source only returns
 * observations; it never persists profiles or performs contact actions.
 */
export interface DiscoverySource {
  discover(): readonly ImportDiscoveredProfileCommand[];
}
