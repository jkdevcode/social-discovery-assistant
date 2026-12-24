import { createHash } from 'node:crypto';
import { ContactInteraction } from '../../domain/entities/contact-interaction.js';
import { ProfileEvent } from '../../domain/entities/profile-event.js';
import type { Profile } from '../../domain/entities/profile.js';
import { ContactInteractionStatus } from '../../domain/enums/contact-interaction-status.js';
import { InvalidContactInteractionError } from '../../domain/errors/invalid-contact-interaction-error.js';
import {
  normalizeIsoTimestamp,
  normalizeRequiredText,
} from '../../domain/validation/domain-validation.js';
import { ApplicationError } from '../errors/application-error.js';
import { IdempotencyConflictError } from '../errors/idempotency-conflict-error.js';
import type {
  ApplicationTransaction,
  ApplicationUnitOfWork,
} from '../ports/application-unit-of-work.js';

export interface ContactInteractionTransitionCommand {
  readonly interactionId: string;
  readonly occurredAt: string;
  readonly recordedBy?: string;
}

export type ContactInteractionTransitionKind =
  'request-cancelled' | 'connection-established' | 'conversation-started';

interface NormalizedTransitionCommand {
  readonly interactionId: string;
  readonly occurredAt: string;
  readonly recordedBy?: string;
}

export function executeContactInteractionTransition(
  unitOfWork: ApplicationUnitOfWork,
  command: ContactInteractionTransitionCommand,
  kind: ContactInteractionTransitionKind,
): ContactInteraction {
  return unitOfWork.execute((transaction) => {
    const normalizedCommand = normalizeCommand(command);
    const persisted = transaction.contactInteractions.findById(normalizedCommand.interactionId);

    if (persisted === undefined) {
      throw new ApplicationError(
        'The contact interaction to transition was not found.',
        'CONTACT_INTERACTION_NOT_FOUND',
      );
    }

    const existing = restoreInteraction(persisted);
    const targetStatus = targetStatusFor(kind);
    const previousTransitionIndex = existing.history.findIndex(
      (change, index) => index > 0 && change.status === targetStatus,
    );

    if (previousTransitionIndex >= 0) {
      const previousTransition = existing.history[previousTransitionIndex];
      const recordedBy = normalizedCommand.recordedBy ?? existing.initiatedBy;

      if (
        previousTransition === undefined ||
        previousTransition.occurredAt !== normalizedCommand.occurredAt ||
        previousTransition.recordedBy !== recordedBy
      ) {
        throw new IdempotencyConflictError();
      }

      const replayedTransition = ContactInteraction.restore({
        id: existing.id,
        profileId: existing.profileId,
        type: existing.type,
        initiatedBy: existing.initiatedBy,
        history: existing.history.slice(0, previousTransitionIndex + 1),
      });
      const profile = findInteractionProfile(transaction, existing.profileId);
      const event = createTransitionEvent(profile, replayedTransition, kind);
      const appendResult = transaction.profileEvents.append(event);

      if (appendResult.profileId !== existing.profileId) {
        throw new IdempotencyConflictError();
      }

      if (appendResult.inserted) {
        throw new IdempotencyConflictError();
      }

      return existing;
    }

    const next = applyTransition(existing, normalizedCommand, kind);
    const profile = findInteractionProfile(transaction, existing.profileId);
    const event = createTransitionEvent(profile, next, kind);
    const appendResult = transaction.profileEvents.append(event);

    if (appendResult.profileId !== existing.profileId || !appendResult.inserted) {
      throw new IdempotencyConflictError();
    }

    if (transaction.contactInteractions.saveTransition(existing, next) !== 'updated') {
      throw new IdempotencyConflictError();
    }

    return next;
  });
}

function normalizeCommand(
  command: ContactInteractionTransitionCommand,
): NormalizedTransitionCommand {
  const interactionId = normalizeRequiredText(command.interactionId, 200);

  if (interactionId === undefined) {
    throw new InvalidContactInteractionError(
      'Contact interaction ID must contain 1 to 200 printable characters.',
    );
  }

  const occurredAt = normalizeIsoTimestamp(command.occurredAt);

  if (occurredAt === undefined) {
    throw new InvalidContactInteractionError(
      'Contact interaction transition occurredAt must be a valid date and time.',
    );
  }

  const recordedBy =
    command.recordedBy === undefined ? undefined : normalizeRequiredText(command.recordedBy, 100);

  if (command.recordedBy !== undefined && recordedBy === undefined) {
    throw new InvalidContactInteractionError(
      'Contact interaction transition author must contain 1 to 100 printable characters.',
    );
  }

  return {
    interactionId,
    occurredAt,
    ...(recordedBy === undefined ? {} : { recordedBy }),
  };
}

function restoreInteraction(interaction: ContactInteraction): ContactInteraction {
  return ContactInteraction.restore({
    id: interaction.id,
    profileId: interaction.profileId,
    type: interaction.type,
    initiatedBy: interaction.initiatedBy,
    history: interaction.history,
  });
}

function findInteractionProfile(transaction: ApplicationTransaction, profileId: string): Profile {
  const lookup = transaction.profiles.findById(profileId);

  if (lookup.kind === 'not-found') {
    throw new ApplicationError(
      'The profile associated with this contact interaction was not found.',
      'PROFILE_NOT_FOUND',
    );
  }

  if (lookup.kind === 'state-unavailable') {
    throw new ApplicationError(
      'The profile identity for this contact interaction is unavailable.',
      'PROFILE_STATE_UNAVAILABLE',
    );
  }

  const { profile } = lookup.snapshot;

  if (profile.id !== profileId) {
    throw new ApplicationError(
      'The profile lookup returned a different profile than the contact interaction.',
      'PROFILE_IDENTITY_MISMATCH',
    );
  }

  return profile;
}

function targetStatusFor(kind: ContactInteractionTransitionKind): ContactInteractionStatus {
  switch (kind) {
    case 'request-cancelled':
      return ContactInteractionStatus.RequestCancelled;
    case 'connection-established':
      return ContactInteractionStatus.ConnectionEstablished;
    case 'conversation-started':
      return ContactInteractionStatus.ConversationStarted;
  }
}

function applyTransition(
  interaction: ContactInteraction,
  command: NormalizedTransitionCommand,
  kind: ContactInteractionTransitionKind,
): ContactInteraction {
  const input = {
    occurredAt: command.occurredAt,
    ...(command.recordedBy === undefined ? {} : { recordedBy: command.recordedBy }),
  };

  switch (kind) {
    case 'request-cancelled':
      return interaction.cancelRequest(input);
    case 'connection-established':
      return interaction.establishConnection(input);
    case 'conversation-started':
      return interaction.startConversation(input);
  }
}

function createTransitionEvent(
  profile: Profile,
  interaction: ContactInteraction,
  kind: ContactInteractionTransitionKind,
) {
  const eventInput = {
    identity: profile.identity,
    idempotencyKey: transitionIdempotencyKey(profile.id, interaction.id, kind),
    interaction,
  };

  switch (kind) {
    case 'request-cancelled':
      return ProfileEvent.contactRequestCancelled(eventInput);
    case 'connection-established':
      return ProfileEvent.contactConnectionEstablished(eventInput);
    case 'conversation-started':
      return ProfileEvent.contactConversationStarted(eventInput);
  }
}

function transitionIdempotencyKey(
  profileId: string,
  interactionId: string,
  kind: ContactInteractionTransitionKind,
): string {
  const digest = createHash('sha256')
    .update(profileId, 'utf8')
    .update('\u0000', 'utf8')
    .update(interactionId, 'utf8')
    .digest('hex');

  return `contact-transition:v1:${kind}:${digest}`;
}
