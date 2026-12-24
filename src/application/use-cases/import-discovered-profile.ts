import { createHash } from 'node:crypto';
import { ProfileObservation } from '../../domain/entities/profile-observation.js';
import { ProfileEvent } from '../../domain/entities/profile-event.js';
import { ProfileAlias } from '../../domain/value-objects/profile-alias.js';
import { ProfileIdentity } from '../../domain/value-objects/profile-identity.js';
import { SocialPlatform } from '../../domain/value-objects/social-platform.js';
import { ProfileAliasType } from '../../domain/enums/profile-alias-type.js';
import type { ObservationProvenance } from '../../domain/enums/observation.js';
import {
  normalizeIsoTimestamp,
  normalizeRequiredText,
} from '../../domain/validation/domain-validation.js';
import { ApplicationError } from '../errors/application-error.js';
import { IdempotencyConflictError } from '../errors/idempotency-conflict-error.js';
import type { ProfileSnapshot } from '../dto/profile-snapshot.js';
import type {
  DiscoveredProfileMetadata,
  ImportDiscoveredProfileCommand,
  ImportDiscoveredProfileResult,
} from '../dto/discovered-profile.js';
import type { ApplicationUnitOfWork } from '../ports/application-unit-of-work.js';

/**
 * One offline discovery snapshot. `identity` is a stable account identity;
 * `username`, when present, is only a mutable Domain alias.
 *
 * Reuse the same sourceRecordId and observedAt for retries of the exact same
 * snapshot. A later observation should use its own observedAt value.
 */
export type {
  DiscoveredProfileIdentityInput,
  DiscoveredProfileMetadata,
  ImportDiscoveredProfileCommand,
  ImportDiscoveredProfileResult,
} from '../dto/discovered-profile.js';

interface NormalizedImport {
  readonly source: string;
  readonly sourceRecordId: string;
  readonly platform: SocialPlatform;
  readonly identity: ProfileIdentity;
  readonly alias?: ProfileAlias;
  readonly observedAt: string;
  readonly provenance: ObservationProvenance;
  readonly metadata: DiscoveredProfileMetadata;
  readonly proposedProfileId: string;
  readonly registrationKey: string;
  readonly aliasKey: string;
  readonly observationKey: string;
}

export class ImportDiscoveredProfile {
  public constructor(private readonly unitOfWork: ApplicationUnitOfWork) {}

  public execute(command: ImportDiscoveredProfileCommand): ImportDiscoveredProfileResult {
    // Normalize and validate the untrusted source/manual input before opening
    // the transaction. Metadata is materialized as a ProfileObservation after
    // identity resolution, but before the first write.
    const normalized = normalizeCommand(command);

    return this.unitOfWork.execute((transaction) => {
      const lookup = transaction.profiles.findByIdentity(normalized.identity);

      if (lookup.kind === 'state-unavailable') {
        throw new ApplicationError(
          'The current profile state is unavailable; discovery import cannot proceed safely.',
          'PROFILE_STATE_UNAVAILABLE',
        );
      }

      const identityResolution = lookup.kind === 'found' ? 'existing' : 'created';
      const profileId =
        lookup.kind === 'found' ? lookup.snapshot.profile.id : normalized.proposedProfileId;
      const observation = ProfileObservation.create({
        id: normalized.observationKey,
        profileId,
        platform: normalized.platform,
        observedAt: normalized.observedAt,
        source: normalized.source,
        provenance: normalized.provenance,
        ...normalized.metadata,
      });

      let snapshot: ProfileSnapshot;
      let insertedAnyEvent = false;

      if (lookup.kind === 'found') {
        snapshot = lookup.snapshot;
        assertMatchingIdentity(snapshot, normalized.identity);
      } else {
        const registration = ProfileEvent.profileRegistered({
          identity: normalized.identity,
          idempotencyKey: normalized.registrationKey,
          profileId,
          occurredAt: normalized.observedAt,
        });
        const appendResult = transaction.profileEvents.append(registration);
        assertEventProfileId(appendResult.profileId, profileId);

        // A not-found identity lookup followed by an identical registration
        // event indicates inconsistent persistence state. Do not repair or
        // infer a profile/history from that partial evidence.
        if (!appendResult.inserted) {
          throw new IdempotencyConflictError();
        }

        insertedAnyEvent = true;
        snapshot = requireProfileSnapshot(transaction.profiles.findById(profileId), profileId);
        assertMatchingIdentity(snapshot, normalized.identity);
      }

      let currentSnapshot = snapshot;
      const alias = normalized.alias;

      if (alias !== undefined && !hasAlias(currentSnapshot, alias)) {
        const aliasEvent = ProfileEvent.profileAliasRecorded({
          identity: normalized.identity,
          idempotencyKey: normalized.aliasKey,
          profileId,
          alias,
        });
        const appendResult = transaction.profileEvents.append(aliasEvent);
        assertEventProfileId(appendResult.profileId, profileId);

        // The alias event and projection update are atomic. An already-present
        // event with a missing alias projection is not silently repaired.
        if (!appendResult.inserted) {
          throw new IdempotencyConflictError();
        }

        const currentLookup = transaction.profiles.findById(profileId);
        currentSnapshot = requireProfileSnapshot(currentLookup, profileId);
        assertMatchingIdentity(currentSnapshot, normalized.identity);

        if (
          transaction.profiles.update(currentSnapshot, currentSnapshot.profile.addAlias(alias)) ===
          'conflict'
        ) {
          throw new ApplicationError(
            'The profile changed while its discovery alias was being recorded.',
            'PROFILE_UPDATE_CONFLICT',
          );
        }

        insertedAnyEvent = true;
      }

      const observationEvent = ProfileEvent.profileObservationRecorded({
        identity: normalized.identity,
        idempotencyKey: normalized.observationKey,
        observation,
      });
      const observationAppend = transaction.profileEvents.append(observationEvent);
      assertEventProfileId(observationAppend.profileId, profileId);
      insertedAnyEvent ||= observationAppend.inserted;

      const finalSnapshot = requireProfileSnapshot(
        transaction.profiles.findById(profileId),
        profileId,
      );
      assertMatchingIdentity(finalSnapshot, normalized.identity);

      return {
        identityResolution,
        change:
          identityResolution === 'created' ? 'created' : insertedAnyEvent ? 'updated' : 'unchanged',
        profile: finalSnapshot,
        observation,
      };
    });
  }
}

function normalizeCommand(command: ImportDiscoveredProfileCommand): NormalizedImport {
  if (command === null || typeof command !== 'object') {
    throw invalidDiscoveryInput('A discovery import command is required.');
  }

  const source = normalizeStableKeyPart(command.source, 'source', 48);
  const sourceRecordId = normalizeStableKeyPart(command.sourceRecordId, 'source record ID', 100);
  const platform = SocialPlatform.create(command.platform);
  const observedAt = normalizeIsoTimestamp(command.observedAt);

  if (observedAt === undefined) {
    throw invalidDiscoveryInput('Discovery observedAt must be a valid date and time.');
  }

  const identityInput = command.identity;
  if (identityInput === null || typeof identityInput !== 'object') {
    throw invalidDiscoveryInput('A stable account identity is required.');
  }

  let identity: ProfileIdentity;
  if (identityInput.kind === 'external-id' && typeof identityInput.value === 'string') {
    identity = ProfileIdentity.create(platform, { externalId: identityInput.value });
  } else if (identityInput.kind === 'canonical-url' && typeof identityInput.value === 'string') {
    identity = ProfileIdentity.create(platform, { canonicalUrl: identityInput.value });
  } else {
    throw invalidDiscoveryInput(
      'Stable identity must be exactly one external ID or canonical profile URL.',
    );
  }

  let alias: ProfileAlias | undefined;
  if (command.username !== undefined) {
    if (typeof command.username !== 'string') {
      throw invalidDiscoveryInput('Discovery username must be text when supplied.');
    }

    alias = ProfileAlias.create(platform, {
      type: ProfileAliasType.Username,
      value: command.username,
      source,
      recordedAt: observedAt,
    });
  }

  const sourceRecordDigest = digest(`${source}\u0000${sourceRecordId}`);
  const platformScopedImportDigest = digest(
    `${platform.value}\u0000${source}\u0000${sourceRecordId}`,
  );
  const proposedProfileId = `discovered:${platform.value}:${sourceRecordDigest}`;
  const registrationKey = `discovery:${platformScopedImportDigest}:registered`;
  const observationBaseKey = `discovery:${platformScopedImportDigest}:${observedAt}`;
  const aliasKey = `${observationBaseKey}:alias`;
  const observationKey = `${observationBaseKey}:observation`;

  for (const key of [proposedProfileId, registrationKey, aliasKey, observationKey]) {
    if (normalizeRequiredText(key, 200) === undefined) {
      throw invalidDiscoveryInput(
        'The source record identifiers produce an import key longer than the supported limit.',
      );
    }
  }

  return {
    source,
    sourceRecordId,
    platform,
    identity,
    ...(alias === undefined ? {} : { alias }),
    observedAt,
    provenance: command.provenance,
    metadata: command.metadata,
    proposedProfileId,
    registrationKey,
    aliasKey,
    observationKey,
  };
}

function normalizeStableKeyPart(value: string, label: string, maxLength: number): string {
  const normalized = normalizeRequiredText(value, maxLength);

  if (normalized === undefined || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(normalized)) {
    throw invalidDiscoveryInput(
      `Discovery ${label} must be a stable alphanumeric key of at most ${maxLength} characters.`,
    );
  }

  return normalized;
}

function invalidDiscoveryInput(message: string): ApplicationError {
  return new ApplicationError(message, 'INVALID_DISCOVERED_PROFILE');
}

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function assertEventProfileId(actual: string, expected: string): void {
  if (actual !== expected) {
    throw new IdempotencyConflictError();
  }
}

function assertMatchingIdentity(snapshot: ProfileSnapshot, identity: ProfileIdentity): void {
  if (!snapshot.profile.identity.equals(identity)) {
    throw new IdempotencyConflictError();
  }
}

function requireProfileSnapshot(
  lookup:
    | { readonly kind: 'found'; readonly snapshot: ProfileSnapshot }
    | { readonly kind: 'not-found' }
    | { readonly kind: 'state-unavailable' },
  profileId: string,
): ProfileSnapshot {
  if (lookup.kind !== 'found' || lookup.snapshot.profile.id !== profileId) {
    throw new ApplicationError(
      'The imported profile could not be reloaded in the current transaction.',
      lookup.kind === 'state-unavailable' ? 'PROFILE_STATE_UNAVAILABLE' : 'PROFILE_NOT_FOUND',
    );
  }

  return lookup.snapshot;
}

function hasAlias(snapshot: ProfileSnapshot, alias: ProfileAlias): boolean {
  return snapshot.profile.aliases.some((existing) => existing.key === alias.key);
}
