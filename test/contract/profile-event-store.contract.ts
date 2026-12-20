import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IdempotencyConflictError } from '../../src/application/errors/idempotency-conflict-error.js';
import type { ProfileEventStore } from '../../src/application/ports/profile-event-store.js';
import { ProfileStatus } from '../../src/domain/enums/profile-status.js';
import { createProfileEvent, createProfileIdentity } from '../fixtures/profile-event-fixtures.js';

export interface ProfileEventStoreContractAdapter {
  readonly store: ProfileEventStore;
  dispose(): void;
}

export function registerProfileEventStoreContract(
  createAdapter: () => ProfileEventStoreContractAdapter,
): void {
  describe('ProfileEventStore contract', () => {
    let adapter: ProfileEventStoreContractAdapter | undefined;

    beforeEach(() => {
      adapter = createAdapter();
    });

    afterEach(() => {
      adapter?.dispose();
      adapter = undefined;
    });

    it('appends an event and returns the projected profile status', () => {
      const event = createProfileEvent({
        idempotencyKey: 'contract-event-01',
        type: 'review.decision-recorded',
        statusAfter: ProfileStatus.Accepted,
      });

      const result = adapter?.store.append(event);
      const profile = adapter?.store.findByIdentity(event.identity);

      expect(result?.inserted).toBe(true);
      expect(result?.currentStatus).toBe(ProfileStatus.Accepted);
      expect(profile?.status).toBe(ProfileStatus.Accepted);
    });

    it('is idempotent for the same event and rejects key reuse with different content', () => {
      const event = createProfileEvent({
        idempotencyKey: 'contract-event-02',
        type: 'profile.discovered',
      });
      const first = adapter?.store.append(event);
      const duplicate = adapter?.store.append(event);

      expect(first?.inserted).toBe(true);
      expect(duplicate?.inserted).toBe(false);
      expect(duplicate?.profileId).toBe(first?.profileId);

      const conflictingEvent = createProfileEvent({
        identity: createProfileIdentity('different-profile'),
        idempotencyKey: 'contract-event-02',
        type: 'profile.discovered',
      });

      expect(() => adapter?.store.append(conflictingEvent)).toThrow(IdempotencyConflictError);
    });
  });
}
