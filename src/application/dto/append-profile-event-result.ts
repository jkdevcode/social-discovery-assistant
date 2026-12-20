import type { ProfileStatus } from '../../domain/enums/profile-status.js';

export interface AppendProfileEventResult {
  readonly inserted: boolean;
  readonly profileId: string;
  readonly currentStatus: ProfileStatus;
}
