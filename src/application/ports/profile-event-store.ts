import type { ProfileEvent } from '../../domain/entities/profile-event.js';
import type { Profile } from '../../domain/entities/profile.js';
import type { ProfileIdentity } from '../../domain/value-objects/profile-identity.js';
import type { AppendProfileEventResult } from '../dto/append-profile-event-result.js';

export interface ProfileEventStore {
  append(event: ProfileEvent): AppendProfileEventResult;
  findByIdentity(identity: ProfileIdentity): Profile | undefined;
}
