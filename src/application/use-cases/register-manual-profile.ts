import { createHash } from 'node:crypto';
import { ProfileEvent } from '../../domain/entities/profile-event.js';
import { ProfileAlias } from '../../domain/value-objects/profile-alias.js';
import { ProfileIdentity } from '../../domain/value-objects/profile-identity.js';
import { SocialPlatform } from '../../domain/value-objects/social-platform.js';
import { ProfileAliasType } from '../../domain/enums/profile-alias-type.js';
import {
  normalizeIsoTimestamp,
  normalizeRequiredText,
} from '../../domain/validation/domain-validation.js';
import { ApplicationError } from '../errors/application-error.js';
import type { ProfileLookupResult, ProfileSnapshot } from '../dto/profile-snapshot.js';
import type { ApplicationUnitOfWork } from '../ports/application-unit-of-work.js';
import { IdempotencyConflictError } from '../errors/idempotency-conflict-error.js';

export type ManualProfileIdentityInput =
  | { readonly kind: 'external-id'; readonly value: string }
  | { readonly kind: 'canonical-url'; readonly value: string };

export interface RegisterManualProfileCommand {
  readonly profileId: string;
  readonly platform: string;
  readonly identity: ManualProfileIdentityInput;
  readonly username?: string;
  readonly occurredAt: string;
}

export interface RegisterManualProfileResult {
  readonly identityResolution: 'created' | 'existing';
  readonly profile: ProfileSnapshot;
}

interface NormalizedManualProfile {
  readonly profileId: string;
  readonly identity: ProfileIdentity;
  readonly alias?: ProfileAlias;
  readonly occurredAt: string;
}

export class RegisterManualProfile {
  public constructor(private readonly unitOfWork: ApplicationUnitOfWork) {}

  public execute(command: RegisterManualProfileCommand): RegisterManualProfileResult {
    const normalized = normalizeCommand(command);

    return this.unitOfWork.execute((transaction) => {
      const lookup = transaction.profiles.findByIdentity(normalized.identity);

      if (lookup.kind === 'state-unavailable') {
        throw new ApplicationError(
          'The current profile state is unavailable; manual registration cannot proceed safely.',
          'PROFILE_STATE_UNAVAILABLE',
        );
      }

      const identityResolution = lookup.kind === 'found' ? 'existing' : 'created';
      let profileId = normalized.profileId;
      let snapshot: ProfileSnapshot;

      if (lookup.kind === 'found') {
        snapshot = lookup.snapshot;
        profileId = snapshot.profile.id;
      } else {
        const registration = ProfileEvent.profileRegistered({
          identity: normalized.identity,
          idempotencyKey: registrationKey(normalized.identity),
          profileId,
          occurredAt: normalized.occurredAt,
        });
        const appended = transaction.profileEvents.append(registration);

        if (appended.profileId !== profileId || !appended.inserted) {
          throw new IdempotencyConflictError();
        }

        snapshot = requireSnapshot(transaction.profiles.findById(profileId), profileId);
      }

      const alias = normalized.alias;

      if (
        alias !== undefined &&
        !snapshot.profile.aliases.some((existing) => existing.key === alias.key)
      ) {
        const aliasEvent = ProfileEvent.profileAliasRecorded({
          identity: normalized.identity,
          idempotencyKey: aliasKey(profileId, alias),
          profileId,
          alias,
        });
        const appended = transaction.profileEvents.append(aliasEvent);

        if (appended.profileId !== profileId || !appended.inserted) {
          throw new IdempotencyConflictError();
        }

        if (
          transaction.profiles.update(snapshot, snapshot.profile.addAlias(alias)) === 'conflict'
        ) {
          throw new ApplicationError(
            'The profile changed while its manual alias was being recorded.',
            'PROFILE_UPDATE_CONFLICT',
          );
        }
      }

      return {
        identityResolution,
        profile: requireSnapshot(transaction.profiles.findById(profileId), profileId),
      };
    });
  }
}

function normalizeCommand(command: RegisterManualProfileCommand): NormalizedManualProfile {
  if (command === null || typeof command !== 'object') {
    throw invalidManualProfile('A manual profile registration command is required.');
  }

  const profileId = normalizeRequiredText(command.profileId, 200);
  const occurredAt = normalizeIsoTimestamp(command.occurredAt);

  if (profileId === undefined || occurredAt === undefined) {
    throw invalidManualProfile('Manual profile ID and timestamp must be valid.');
  }

  if (command.identity === null || typeof command.identity !== 'object') {
    throw invalidManualProfile(
      'A stable account identity is required for manual profile registration.',
    );
  }

  if (typeof command.platform !== 'string' || typeof command.identity.value !== 'string') {
    throw invalidManualProfile('Manual platform and identity values must be text.');
  }

  const platform = SocialPlatform.create(command.platform);
  let identity: ProfileIdentity;

  if (command.identity.kind === 'external-id') {
    identity = ProfileIdentity.create(platform, { externalId: command.identity.value });
  } else if (command.identity.kind === 'canonical-url') {
    identity = ProfileIdentity.create(platform, { canonicalUrl: command.identity.value });
  } else {
    throw invalidManualProfile('Manual profile identity must be an external ID or canonical URL.');
  }

  let alias: ProfileAlias | undefined;

  if (command.username !== undefined) {
    if (typeof command.username !== 'string') {
      throw invalidManualProfile('Manual username aliases must be text.');
    }

    alias = ProfileAlias.create(platform, {
      type: ProfileAliasType.Username,
      value: command.username,
      source: 'manual-entry',
      recordedAt: occurredAt,
    });
  }

  return {
    profileId,
    identity,
    ...(alias === undefined ? {} : { alias }),
    occurredAt,
  };
}

function invalidManualProfile(message: string): ApplicationError {
  return new ApplicationError(message, 'INVALID_MANUAL_PROFILE');
}

function registrationKey(identity: ProfileIdentity): string {
  return `manual-profile:v1:registered:${digest(identity.key)}`;
}

function aliasKey(profileId: string, alias: ProfileAlias): string {
  return `manual-profile:v1:alias:${digest(`${profileId}\u0000${alias.key}`)}`;
}

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function requireSnapshot(lookup: ProfileLookupResult, profileId: string): ProfileSnapshot {
  if (lookup.kind !== 'found' || lookup.snapshot.profile.id !== profileId) {
    throw new ApplicationError(
      'The manually registered profile could not be reloaded in the current transaction.',
      lookup.kind === 'state-unavailable' ? 'PROFILE_STATE_UNAVAILABLE' : 'PROFILE_NOT_FOUND',
    );
  }

  return lookup.snapshot;
}
