import { ContactInteraction } from '../../domain/entities/contact-interaction.js';
import { ProfileEvent } from '../../domain/entities/profile-event.js';
import { ContactInteractionType } from '../../domain/enums/contact-interaction-type.js';
import { InvalidContactInteractionError } from '../../domain/errors/invalid-contact-interaction-error.js';
import {
  normalizeIsoTimestamp,
  normalizeRequiredText,
} from '../../domain/validation/domain-validation.js';
import { ApplicationError } from '../errors/application-error.js';
import { IdempotencyConflictError } from '../errors/idempotency-conflict-error.js';
import type { ApplicationUnitOfWork } from '../ports/application-unit-of-work.js';

export interface RecordManualConnectionCommand {
  readonly profileId: string;
  readonly interactionId: string;
  readonly initiatedBy: string;
  readonly occurredAt: string;
}

export class RecordManualConnection {
  public constructor(private readonly unitOfWork: ApplicationUnitOfWork) {}

  public execute(command: RecordManualConnectionCommand): ContactInteraction {
    return this.unitOfWork.execute((transaction) => {
      const normalizedCommand = normalizeCommand(command);
      const lookup = transaction.profiles.findById(normalizedCommand.profileId);

      if (lookup.kind === 'not-found') {
        throw new ApplicationError(
          'The profile for this manual connection was not found.',
          'PROFILE_NOT_FOUND',
        );
      }

      if (lookup.kind === 'state-unavailable') {
        throw new ApplicationError(
          'The current profile state is unavailable; the manual connection cannot be recorded safely.',
          'PROFILE_STATE_UNAVAILABLE',
        );
      }

      const { profile } = lookup.snapshot;

      if (profile.id !== normalizedCommand.profileId) {
        throw new ApplicationError(
          'The profile lookup returned a different profile than the manual connection.',
          'PROFILE_IDENTITY_MISMATCH',
        );
      }

      // Resolve the persisted identity through the transaction-scoped repository
      // before using it in the typed event. A manual connection records an
      // already-existing fact and is not an outbound proposal.
      const identityLookup = transaction.profiles.findByIdentity(profile.identity);

      if (
        identityLookup.kind !== 'found' ||
        identityLookup.snapshot.profile.id !== profile.id ||
        !identityLookup.snapshot.profile.identity.equals(profile.identity)
      ) {
        throw new ApplicationError(
          'The persisted profile identity could not be verified inside the transaction.',
          'PROFILE_IDENTITY_MISMATCH',
        );
      }

      const persistedProfile = identityLookup.snapshot.profile;
      const existing = transaction.contactInteractions.findById(normalizedCommand.interactionId);

      if (existing !== undefined) {
        const { interaction: validatedExisting, initialInteraction } =
          restoreInitialInteraction(existing);

        if (!matchesManualConnection(initialInteraction, normalizedCommand)) {
          throw new IdempotencyConflictError();
        }

        const event = ProfileEvent.contactConnectionEstablished({
          identity: persistedProfile.identity,
          idempotencyKey: initialInteraction.id,
          interaction: initialInteraction,
        });
        const appendResult = transaction.profileEvents.append(event);

        if (appendResult.profileId !== persistedProfile.id) {
          throw new IdempotencyConflictError();
        }

        if (!appendResult.inserted) {
          return validatedExisting;
        }

        throw new IdempotencyConflictError();
      }

      const interaction = ContactInteraction.recordManualConnection({
        id: normalizedCommand.interactionId,
        profileId: persistedProfile.id,
        initiatedBy: normalizedCommand.initiatedBy,
        occurredAt: normalizedCommand.occurredAt,
      });
      const event = ProfileEvent.contactConnectionEstablished({
        identity: persistedProfile.identity,
        idempotencyKey: interaction.id,
        interaction,
      });
      const appendResult = transaction.profileEvents.append(event);

      if (appendResult.profileId !== persistedProfile.id) {
        throw new IdempotencyConflictError();
      }

      if (!appendResult.inserted) {
        throw new ApplicationError(
          'The contact event already exists but its interaction is not available in the same transaction.',
          'CONTACT_HISTORY_CONFLICT',
        );
      }

      if (transaction.contactInteractions.insert(interaction) !== 'inserted') {
        throw new IdempotencyConflictError();
      }

      return interaction;
    });
  }
}

function matchesManualConnection(
  existing: ContactInteraction,
  command: NormalizedContactCommand,
): boolean {
  return (
    existing.id === command.interactionId &&
    existing.profileId === command.profileId &&
    existing.type === ContactInteractionType.ManualConnection &&
    existing.initiatedBy === command.initiatedBy &&
    existing.startedAt === command.occurredAt
  );
}

interface NormalizedContactCommand {
  readonly profileId: string;
  readonly interactionId: string;
  readonly initiatedBy: string;
  readonly occurredAt: string;
}

function normalizeCommand(command: RecordManualConnectionCommand): NormalizedContactCommand {
  const interactionId = normalizeRequiredText(command.interactionId, 200);

  if (interactionId === undefined) {
    throw new InvalidContactInteractionError(
      'Contact interaction ID must contain 1 to 200 printable characters.',
    );
  }

  const profileId = normalizeRequiredText(command.profileId, 200);

  if (profileId === undefined) {
    throw new InvalidContactInteractionError(
      'Contact interaction profile ID must contain 1 to 200 printable characters.',
    );
  }

  const initiatedBy = normalizeRequiredText(command.initiatedBy, 100);

  if (initiatedBy === undefined) {
    throw new InvalidContactInteractionError(
      'Contact interaction author must contain 1 to 100 printable characters.',
    );
  }

  const occurredAt = normalizeIsoTimestamp(command.occurredAt);

  if (occurredAt === undefined) {
    throw new InvalidContactInteractionError(
      'Contact interaction occurredAt must be a valid date and time.',
    );
  }

  return { profileId, interactionId, initiatedBy, occurredAt };
}

function restoreInitialInteraction(existing: ContactInteraction): {
  readonly interaction: ContactInteraction;
  readonly initialInteraction: ContactInteraction;
} {
  const interaction = ContactInteraction.restore({
    id: existing.id,
    profileId: existing.profileId,
    type: existing.type,
    initiatedBy: existing.initiatedBy,
    history: existing.history,
  });
  const firstChange = interaction.history[0];

  if (firstChange === undefined) {
    throw new ApplicationError(
      'The persisted manual connection has no initial history entry.',
      'CONTACT_HISTORY_UNAVAILABLE',
    );
  }

  const initialInteraction = ContactInteraction.restore({
    id: interaction.id,
    profileId: interaction.profileId,
    type: interaction.type,
    initiatedBy: interaction.initiatedBy,
    history: [firstChange],
  });

  return { interaction, initialInteraction };
}
