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

export interface StartOutboundRequestCommand {
  readonly profileId: string;
  readonly interactionId: string;
  readonly initiatedBy: string;
  readonly occurredAt: string;
}

export class StartOutboundRequest {
  public constructor(private readonly unitOfWork: ApplicationUnitOfWork) {}

  public execute(command: StartOutboundRequestCommand): ContactInteraction {
    return this.unitOfWork.execute((transaction) => {
      const normalizedCommand = normalizeCommand(command);

      // ApplicationUnitOfWork begins before invoking this callback, so this is
      // the first profile read and the authorization state is transaction-scoped.
      const lookup = transaction.profiles.findById(normalizedCommand.profileId);

      if (lookup.kind === 'not-found') {
        throw new ApplicationError(
          'The profile for this contact request was not found.',
          'PROFILE_NOT_FOUND',
        );
      }

      if (lookup.kind === 'state-unavailable') {
        throw new ApplicationError(
          'The current profile state is unavailable; outbound contact is blocked.',
          'PROFILE_STATE_UNAVAILABLE',
        );
      }

      const { profile, reviewHistory } = lookup.snapshot;

      if (profile.id !== normalizedCommand.profileId) {
        throw new ApplicationError(
          'The profile lookup returned a different profile than the contact request.',
          'PROFILE_IDENTITY_MISMATCH',
        );
      }

      switch (reviewHistory.kind) {
        case 'complete':
          break;
        case 'incomplete':
        case 'projection-restored':
          // Keep the exact provenance marker; the reliable current projection
          // remains sufficient and no missing decisions are reconstructed.
          break;
      }

      // Only an exact, already-persisted interaction may be retried while
      // DoNotContact is active. This is not a new proposal and never creates an
      // interaction or event in the DNC case.
      const existing = transaction.contactInteractions.findById(normalizedCommand.interactionId);

      if (existing !== undefined) {
        const { interaction: validatedExisting, initialInteraction } =
          restoreInitialInteraction(existing);

        if (!matchesOutboundRequest(initialInteraction, normalizedCommand)) {
          throw new IdempotencyConflictError();
        }

        const event = ProfileEvent.contactRequestPending({
          identity: profile.identity,
          idempotencyKey: initialInteraction.id,
          interaction: initialInteraction,
        });
        const appendResult = transaction.profileEvents.append(event);

        if (appendResult.profileId !== profile.id) {
          throw new IdempotencyConflictError();
        }

        if (!appendResult.inserted) {
          return validatedExisting;
        }

        // The persisted interaction exists but its original event does not.
        // Roll back the append instead of repairing incomplete history here.
        throw new IdempotencyConflictError();
      }

      const interaction = ContactInteraction.startOutboundRequest({
        id: normalizedCommand.interactionId,
        profileId: profile.id,
        profile,
        initiatedBy: normalizedCommand.initiatedBy,
        occurredAt: normalizedCommand.occurredAt,
      });
      const event = ProfileEvent.contactRequestPending({
        identity: profile.identity,
        idempotencyKey: interaction.id,
        interaction,
      });
      const appendResult = transaction.profileEvents.append(event);

      if (appendResult.profileId !== profile.id) {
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

      // The snapshot carries complete/incomplete/projection-restored provenance.
      // A trusted current projection is the authority in all cases; incomplete
      // history neither authorizes a stale Profile nor fabricates prior decisions.
      return interaction;
    });
  }
}

function matchesOutboundRequest(
  existing: ContactInteraction,
  command: NormalizedContactCommand,
): boolean {
  return (
    existing.id === command.interactionId &&
    existing.profileId === command.profileId &&
    existing.type === ContactInteractionType.OutboundRequest &&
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

function normalizeCommand(command: StartOutboundRequestCommand): NormalizedContactCommand {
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
      'The persisted outbound interaction has no initial history entry.',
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
