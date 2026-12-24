import type {
  ProfileLookupResult,
  ProfileSnapshot,
  ReviewHistoryProvenance,
} from '../../src/application/dto/profile-snapshot.js';
import { ApplicationError } from '../../src/application/errors/application-error.js';
import { IdempotencyConflictError } from '../../src/application/errors/idempotency-conflict-error.js';
import type {
  ApplicationTransaction,
  ApplicationUnitOfWork,
} from '../../src/application/ports/application-unit-of-work.js';
import type { ApplicationPersistenceContractAdapter } from '../contract/application-persistence.contract.js';
import type { ContactInteraction } from '../../src/domain/entities/contact-interaction.js';
import { Profile } from '../../src/domain/entities/profile.js';
import type { ProfileEvent } from '../../src/domain/entities/profile-event.js';
import type { ReviewDecision } from '../../src/domain/entities/review-decision.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import type { ProfileIdentity } from '../../src/domain/value-objects/profile-identity.js';

type NonPromise<T> = T extends PromiseLike<unknown> ? never : T;

interface PersistenceState {
  profiles: Map<string, ProfileSnapshot>;
  unavailableProfiles: Set<string>;
  reviewDecisions: Map<string, ReviewDecision>;
  contactInteractions: Map<string, ContactInteraction>;
  unrestorableContactInteractions: Map<string, string>;
  profileEvents: Map<string, StoredEvent>;
}

interface StoredEvent {
  readonly event: ProfileEvent;
  readonly profileId: string;
  readonly fingerprint: string;
}

export interface FakeWriteCounts {
  profileUpdates: number;
  reviewDecisionInserts: number;
  contactInteractionInserts: number;
  contactInteractionUpdates: number;
  profileEventInserts: number;
}

/**
 * Small transaction-aware fake for ApplicationUnitOfWork contract and
 * use-case tests. It is intentionally not a production persistence model.
 */
export class B4ApplicationPersistenceFake
  implements ApplicationUnitOfWork, ApplicationPersistenceContractAdapter
{
  private state = emptyState();
  private active = false;
  private failAt: string | undefined;
  private readonly lifecycle: string[] = [];

  public readonly writes: FakeWriteCounts = {
    profileUpdates: 0,
    reviewDecisionInserts: 0,
    contactInteractionInserts: 0,
    contactInteractionUpdates: 0,
    profileEventInserts: 0,
  };

  public get unitOfWork(): ApplicationUnitOfWork {
    return this;
  }

  public execute<T>(work: (transaction: ApplicationTransaction) => T & NonPromise<T>): T {
    if (this.active) {
      throw new Error('Nested application transactions are not supported by this fake.');
    }

    this.active = true;
    this.lifecycle.push('uow.begin');
    const working = cloneState(this.state);
    const transaction = this.createTransaction(working);

    try {
      const result = work(transaction);
      if (isThenable(result)) {
        throw new Error('ApplicationUnitOfWork callbacks must not return a thenable.');
      }

      this.state = working;
      this.lifecycle.push('uow.commit');
      return result;
    } catch (error) {
      this.lifecycle.push('uow.rollback');
      throw error;
    } finally {
      this.active = false;
    }
  }

  public seedProfile(snapshot: ProfileSnapshot): void {
    if (this.active) {
      throw new Error('Profiles must be seeded outside a transaction.');
    }

    this.state.profiles.set(snapshot.profile.id, snapshot);
    this.state.unavailableProfiles.delete(snapshot.profile.id);
  }

  public markStateUnavailable(profileId: string): void {
    this.state.profiles.delete(profileId);
    this.state.unavailableProfiles.add(profileId);
  }

  public seedUnrestorableContactInteraction(profileId: string, interactionId: string): void {
    this.state.unrestorableContactInteractions.set(interactionId, profileId);
  }

  public isTransactionActive(): boolean {
    return this.active;
  }

  public getLifecycle(): readonly string[] {
    return [...this.lifecycle];
  }

  public failNextAt(operation: string): void {
    this.failAt = operation;
  }

  public committedEventTypes(): readonly ProfileEvent['type'][] {
    return [...this.state.profileEvents.values()].map(({ event }) => event.type);
  }

  public committedContactInteractions(): readonly ContactInteraction[] {
    return [...this.state.contactInteractions.values()];
  }

  public committedReviewDecisions(): readonly ReviewDecision[] {
    return [...this.state.reviewDecisions.values()];
  }

  public dispose(): void {
    this.state = emptyState();
    this.lifecycle.length = 0;
    this.active = false;
    this.failAt = undefined;
    this.writes.profileUpdates = 0;
    this.writes.reviewDecisionInserts = 0;
    this.writes.contactInteractionInserts = 0;
    this.writes.contactInteractionUpdates = 0;
    this.writes.profileEventInserts = 0;
  }

  private createTransaction(state: PersistenceState): ApplicationTransaction {
    const snapshotsReadInThisTransaction = new Set<ProfileSnapshot>();
    const profilesWithEventsAppendedInThisTransaction = new Set<string>();

    const findProfileById = (profileId: string): ProfileLookupResult => {
      this.lifecycle.push('profiles.findById');
      if (state.unavailableProfiles.has(profileId)) {
        return { kind: 'state-unavailable' };
      }

      const snapshot = state.profiles.get(profileId);
      if (snapshot === undefined) {
        return { kind: 'not-found' };
      }

      snapshotsReadInThisTransaction.add(snapshot);
      return { kind: 'found', snapshot };
    };

    return {
      profiles: {
        findById: findProfileById,
        findByIdentity: (identity: ProfileIdentity): ProfileLookupResult => {
          this.lifecycle.push('profiles.findByIdentity');
          const matchingEntry = [...state.profiles.entries()].find(([, snapshot]) =>
            snapshot.profile.identity.equals(identity),
          );
          if (matchingEntry === undefined) {
            return { kind: 'not-found' };
          }

          const [profileId, snapshot] = matchingEntry;
          if (state.unavailableProfiles.has(profileId)) {
            return { kind: 'state-unavailable' };
          }

          snapshotsReadInThisTransaction.add(snapshot);
          return { kind: 'found', snapshot };
        },
        update: (expected, next): 'updated' | 'conflict' => {
          this.lifecycle.push('profiles.update');
          this.throwIfScheduled('profiles.update');
          const current = state.profiles.get(expected.profile.id);
          const timestampsChangedByEvent =
            current !== undefined &&
            profilesWithEventsAppendedInThisTransaction.has(expected.profile.id) &&
            sameProfileExceptEventTimestamps(current.profile, expected.profile);
          if (
            (current !== expected && !timestampsChangedByEvent) ||
            !snapshotsReadInThisTransaction.has(expected) ||
            next.id !== expected.profile.id ||
            !next.identity.equals(expected.profile.identity)
          ) {
            return 'conflict';
          }

          const nextWithEventTimes =
            current === undefined
              ? next
              : createProfileWithTimes(
                  next,
                  current.profile.firstSeenAt,
                  current.profile.lastEventAt,
                );
          const previousForProjection = current ?? expected;
          state.profiles.set(
            expected.profile.id,
            nextSnapshotAfterUpdate(previousForProjection, nextWithEventTimes),
          );
          this.writes.profileUpdates += 1;
          return 'updated';
        },
      },
      reviewDecisions: {
        record: (decision): 'inserted' | 'already-present' | 'conflict' => {
          this.lifecycle.push('reviewDecisions.record');
          this.throwIfScheduled('reviewDecisions.record');
          const existing = state.reviewDecisions.get(decision.id);
          if (existing !== undefined) {
            return existing.equals(decision) ? 'already-present' : 'conflict';
          }

          state.reviewDecisions.set(decision.id, decision);
          this.writes.reviewDecisionInserts += 1;
          return 'inserted';
        },
      },
      contactInteractions: {
        findById: (interactionId) => {
          this.lifecycle.push('contactInteractions.findById');
          if (state.unrestorableContactInteractions.has(interactionId)) {
            throw new ApplicationError(
              'The persisted interaction history cannot be restored.',
              'CONTACT_HISTORY_UNAVAILABLE',
            );
          }

          return state.contactInteractions.get(interactionId);
        },
        findByProfileId: (profileId) => {
          this.lifecycle.push('contactInteractions.findByProfileId');
          if (
            [...state.unrestorableContactInteractions.values()].some(
              (unrestorableProfileId) => unrestorableProfileId === profileId,
            )
          ) {
            throw new ApplicationError(
              'A persisted interaction history for this profile cannot be restored.',
              'CONTACT_HISTORY_UNAVAILABLE',
            );
          }

          return [...state.contactInteractions.values()].filter(
            (interaction) => interaction.profileId === profileId,
          );
        },
        insert: (interaction): 'inserted' | 'already-present' | 'conflict' => {
          this.lifecycle.push('contactInteractions.insert');
          this.throwIfScheduled('contactInteractions.insert');
          const existing = state.contactInteractions.get(interaction.id);
          if (existing !== undefined) {
            return sameInteraction(existing, interaction) ? 'already-present' : 'conflict';
          }

          state.contactInteractions.set(interaction.id, interaction);
          this.writes.contactInteractionInserts += 1;
          return 'inserted';
        },
        saveTransition: (expected, next): 'updated' | 'conflict' => {
          this.lifecycle.push('contactInteractions.saveTransition');
          this.throwIfScheduled('contactInteractions.saveTransition');
          const current = state.contactInteractions.get(expected.id);
          if (
            current === undefined ||
            !sameInteraction(current, expected) ||
            expected.id !== next.id ||
            expected.profileId !== next.profileId ||
            expected.type !== next.type
          ) {
            return 'conflict';
          }

          state.contactInteractions.set(next.id, next);
          this.writes.contactInteractionUpdates += 1;
          return 'updated';
        },
      },
      profileEvents: {
        append: (event) => {
          this.lifecycle.push('profileEvents.append');
          this.throwIfScheduled('profileEvents.append');
          const eventProfileId = getEventProfileId(event);
          const fingerprint = fingerprintEvent(event);
          const existing = state.profileEvents.get(event.idempotencyKey);
          if (existing !== undefined) {
            if (existing.fingerprint !== fingerprint) {
              throw new IdempotencyConflictError();
            }
            const existingProfile = [...state.profiles.values()].find(
              (snapshot) => snapshot.profile.id === existing.profileId,
            );
            if (existingProfile === undefined) {
              throw new ApplicationError(
                'The event profile does not exist in the fake.',
                'PROFILE_NOT_FOUND',
              );
            }

            return {
              inserted: false,
              profileId: existing.profileId,
              currentStatus: existingProfile.profile.status,
            };
          }

          let profileSnapshot = [...state.profiles.values()].find((snapshot) =>
            snapshot.profile.identity.equals(event.identity),
          );
          if (event.type === 'profile.registered') {
            if (eventProfileId === undefined) {
              throw new IdempotencyConflictError();
            }
            const profileByPayloadId = state.profiles.get(eventProfileId);
            if (
              profileByPayloadId !== undefined &&
              !profileByPayloadId.profile.identity.equals(event.identity)
            ) {
              throw new IdempotencyConflictError();
            }
            if (profileSnapshot !== undefined && profileSnapshot.profile.id !== eventProfileId) {
              throw new IdempotencyConflictError();
            }
            if (profileSnapshot === undefined && profileByPayloadId === undefined) {
              const profile = Profile.create({
                id: eventProfileId,
                identity: event.identity,
                reviewStatus: ReviewStatus.PendingReview,
                firstSeenAt: event.occurredAt,
                lastEventAt: event.occurredAt,
              });
              profileSnapshot = {
                profile,
                reviewHistory: { kind: 'projection-restored' },
              };
              state.profiles.set(profile.id, profileSnapshot);
            } else {
              profileSnapshot = profileByPayloadId ?? profileSnapshot;
            }
          }

          if (profileSnapshot === undefined) {
            throw new ApplicationError(
              'Event profile does not exist in the fake.',
              'PROFILE_NOT_FOUND',
            );
          }
          if (eventProfileId !== undefined && eventProfileId !== profileSnapshot.profile.id) {
            throw new IdempotencyConflictError();
          }

          profileSnapshot = withEventTimestamp(profileSnapshot, event.occurredAt);
          state.profiles.set(profileSnapshot.profile.id, profileSnapshot);
          profilesWithEventsAppendedInThisTransaction.add(profileSnapshot.profile.id);

          state.profileEvents.set(event.idempotencyKey, {
            event,
            profileId: profileSnapshot.profile.id,
            fingerprint,
          });
          this.writes.profileEventInserts += 1;
          return {
            inserted: true,
            profileId: profileSnapshot.profile.id,
            currentStatus: profileSnapshot.profile.status,
          };
        },
        findByIdentity: (identity) => {
          this.lifecycle.push('profileEvents.findByIdentity');
          return [...state.profiles.values()].find((snapshot) =>
            snapshot.profile.identity.equals(identity),
          )?.profile;
        },
      },
    };
  }

  private throwIfScheduled(operation: string): void {
    if (this.failAt !== operation) {
      return;
    }

    this.failAt = undefined;
    throw new Error(`Injected failure at ${operation}.`);
  }
}

function emptyState(): PersistenceState {
  return {
    profiles: new Map(),
    unavailableProfiles: new Set(),
    reviewDecisions: new Map(),
    contactInteractions: new Map(),
    unrestorableContactInteractions: new Map(),
    profileEvents: new Map(),
  };
}

function cloneState(state: PersistenceState): PersistenceState {
  return {
    profiles: new Map(state.profiles),
    unavailableProfiles: new Set(state.unavailableProfiles),
    reviewDecisions: new Map(state.reviewDecisions),
    contactInteractions: new Map(state.contactInteractions),
    unrestorableContactInteractions: new Map(state.unrestorableContactInteractions),
    profileEvents: new Map(state.profileEvents),
  };
}

function withEventTimestamp(snapshot: ProfileSnapshot, occurredAt: string): ProfileSnapshot {
  const occurredAtMs = Date.parse(occurredAt);
  const firstSeenAtMs = Date.parse(snapshot.profile.firstSeenAt);
  const lastEventAtMs = Date.parse(snapshot.profile.lastEventAt);
  const profile = createProfileWithTimes(
    snapshot.profile,
    new Date(Math.min(firstSeenAtMs, occurredAtMs)).toISOString(),
    new Date(Math.max(lastEventAtMs, occurredAtMs)).toISOString(),
  );

  return { ...snapshot, profile };
}

function createProfileWithTimes(
  profile: Profile,
  firstSeenAt: string,
  lastEventAt: string,
): Profile {
  return Profile.create({
    id: profile.id,
    identity: profile.identity,
    status: profile.status,
    reviewStatus: profile.reviewStatus,
    review: profile.review,
    existenceStatus: profile.existenceStatus,
    aliases: profile.aliases,
    firstSeenAt,
    lastEventAt,
  });
}

function sameProfileExceptEventTimestamps(left: Profile, right: Profile): boolean {
  return (
    left.id === right.id &&
    left.identity.equals(right.identity) &&
    left.status === right.status &&
    left.reviewStatus === right.reviewStatus &&
    left.review.currentStatus === right.review.currentStatus &&
    left.review.history.length === right.review.history.length &&
    left.review.history.every((decision, index) => decision.equals(right.review.history[index]!)) &&
    left.existenceStatus === right.existenceStatus &&
    left.aliases.length === right.aliases.length &&
    left.aliases.every((alias, index) => alias.equals(right.aliases[index]!))
  );
}

function nextSnapshotAfterUpdate(previous: ProfileSnapshot, next: Profile): ProfileSnapshot {
  if (previous.reviewHistory.kind === 'complete') {
    return { profile: next, reviewHistory: { kind: 'complete' } };
  }

  const existingAvailable =
    previous.reviewHistory.kind === 'incomplete' ? previous.reviewHistory.availableDecisions : [];
  const knownDecisionIds = new Set([
    ...previous.profile.review.history.map((decision) => decision.id),
    ...existingAvailable.map((decision) => decision.id),
  ]);
  const newlyAvailable = next.review.history.filter(
    (decision) => !knownDecisionIds.has(decision.id),
  );
  const historyWasExtended = next.review.history.length > previous.profile.review.history.length;
  const reviewHistory: ReviewHistoryProvenance =
    previous.reviewHistory.kind === 'incomplete' || historyWasExtended
      ? {
          kind: 'incomplete',
          availableDecisions: [...existingAvailable, ...newlyAvailable],
        }
      : { kind: 'projection-restored' };

  return {
    profile: Profile.create({
      id: next.id,
      identity: next.identity,
      status: next.status,
      reviewStatus: next.reviewStatus,
      existenceStatus: next.existenceStatus,
      aliases: next.aliases,
      firstSeenAt: next.firstSeenAt,
      lastEventAt: next.lastEventAt,
    }),
    reviewHistory,
  };
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { readonly then?: unknown }).then === 'function'
  );
}

function sameInteraction(left: ContactInteraction, right: ContactInteraction): boolean {
  return (
    left.id === right.id &&
    left.profileId === right.profileId &&
    left.type === right.type &&
    left.status === right.status &&
    left.initiatedBy === right.initiatedBy &&
    left.startedAt === right.startedAt &&
    left.updatedAt === right.updatedAt &&
    JSON.stringify(left.history) === JSON.stringify(right.history)
  );
}

function getEventProfileId(event: ProfileEvent): string | undefined {
  return 'profileId' in event.payload ? event.payload.profileId : undefined;
}

function fingerprintEvent(event: ProfileEvent): string {
  return JSON.stringify({
    type: event.type,
    identity: event.identity.key,
    idempotencyKey: event.idempotencyKey,
    occurredAt: event.occurredAt,
    payload: event.payload,
    ...(event.type === 'legacy.profile-event' ? { statusAfter: event.statusAfter } : {}),
  });
}
