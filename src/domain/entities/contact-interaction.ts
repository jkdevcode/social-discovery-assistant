import { ContactInteractionStatus } from '../enums/contact-interaction-status.js';
import { ContactInteractionType } from '../enums/contact-interaction-type.js';
import { InvalidContactInteractionError } from '../errors/invalid-contact-interaction-error.js';
import { InvalidContactInteractionTransitionError } from '../errors/invalid-contact-interaction-transition-error.js';
import { DoNotContactPolicy } from '../services/do-not-contact-policy.js';
import { normalizeIsoTimestamp, normalizeRequiredText } from '../validation/domain-validation.js';
import { Profile } from './profile.js';

export interface ContactInteractionStatusChange {
  readonly status: ContactInteractionStatus;
  readonly occurredAt: string;
  readonly recordedBy: string;
}

export interface StartOutboundRequestInput {
  readonly id: string;
  readonly profileId: string;
  readonly profile: Profile;
  readonly initiatedBy: string;
  readonly occurredAt: string;
}

export interface RecordManualConnectionInput {
  readonly id: string;
  readonly profileId: string;
  readonly initiatedBy: string;
  readonly occurredAt: string;
}

export interface ContactInteractionTransitionInput {
  readonly occurredAt: string;
  readonly recordedBy?: string;
}

interface NormalizedStartInput {
  readonly id: string;
  readonly profileId: string;
  readonly initiatedBy: string;
  readonly occurredAt: string;
}

/**
 * Independent manual contact attempt for a profile.
 * - Each attempt has its own identity; cancelling one never reopens it or creates another attempt.
 * - A new attempt requires an explicit new interaction.
 * - DoNotContact blocks new outbound proposals.
 * - ConnectionEstablished and ConversationStarted are distinct, ordered status changes.
 */
export class ContactInteraction {
  private constructor(
    public readonly id: string,
    public readonly profileId: string,
    public readonly type: ContactInteractionType,
    public readonly status: ContactInteractionStatus,
    public readonly initiatedBy: string,
    public readonly startedAt: string,
    public readonly updatedAt: string,
    public readonly history: readonly ContactInteractionStatusChange[],
  ) {}

  public static startOutboundRequest(input: StartOutboundRequestInput): ContactInteraction {
    if (!(input.profile instanceof Profile)) {
      throw new InvalidContactInteractionError('Outbound request requires a valid Profile.');
    }

    const start = normalizeStartInput(input);

    if (input.profile.id !== start.profileId) {
      throw new InvalidContactInteractionError(
        'Outbound request profile ID must match the supplied Profile.',
      );
    }

    DoNotContactPolicy.assertOutboundProposalAllowed(input.profile.reviewStatus);

    return new ContactInteraction(
      start.id,
      start.profileId,
      ContactInteractionType.OutboundRequest,
      ContactInteractionStatus.RequestPending,
      start.initiatedBy,
      start.occurredAt,
      start.occurredAt,
      [
        {
          status: ContactInteractionStatus.RequestPending,
          occurredAt: start.occurredAt,
          recordedBy: start.initiatedBy,
        },
      ],
    );
  }

  public static recordManualConnection(input: RecordManualConnectionInput): ContactInteraction {
    const start = normalizeStartInput(input);

    return new ContactInteraction(
      start.id,
      start.profileId,
      ContactInteractionType.ManualConnection,
      ContactInteractionStatus.ConnectionEstablished,
      start.initiatedBy,
      start.occurredAt,
      start.occurredAt,
      [
        {
          status: ContactInteractionStatus.ConnectionEstablished,
          occurredAt: start.occurredAt,
          recordedBy: start.initiatedBy,
        },
      ],
    );
  }

  public cancelRequest(input: ContactInteractionTransitionInput): ContactInteraction {
    return this.transitionTo(
      ContactInteractionStatus.RequestPending,
      ContactInteractionStatus.RequestCancelled,
      input,
      'Only a pending request can be cancelled; a cancelled attempt cannot be reopened.',
    );
  }

  public establishConnection(input: ContactInteractionTransitionInput): ContactInteraction {
    return this.transitionTo(
      ContactInteractionStatus.RequestPending,
      ContactInteractionStatus.ConnectionEstablished,
      input,
      'A connection can only be established from a pending request.',
    );
  }

  public startConversation(input: ContactInteractionTransitionInput): ContactInteraction {
    return this.transitionTo(
      ContactInteractionStatus.ConnectionEstablished,
      ContactInteractionStatus.ConversationStarted,
      input,
      'A conversation can only start after a connection has been established.',
    );
  }

  private transitionTo(
    allowedFrom: ContactInteractionStatus,
    nextStatus: ContactInteractionStatus,
    input: ContactInteractionTransitionInput,
    invalidStateMessage: string,
  ): ContactInteraction {
    const occurredAt = normalizeIsoTimestamp(input.occurredAt);

    if (occurredAt === undefined) {
      throw new InvalidContactInteractionError(
        'Contact interaction transition occurredAt must be a valid date and time.',
      );
    }

    const recordedBy =
      input.recordedBy === undefined
        ? this.initiatedBy
        : normalizeRequiredText(input.recordedBy, 100);

    if (recordedBy === undefined) {
      throw new InvalidContactInteractionError(
        'Contact interaction transition author must contain 1 to 100 printable characters.',
      );
    }

    if (this.status !== allowedFrom) {
      throw new InvalidContactInteractionTransitionError(invalidStateMessage);
    }

    if (Date.parse(occurredAt) < Date.parse(this.updatedAt)) {
      throw new InvalidContactInteractionTransitionError(
        'Contact interaction transitions must be recorded in chronological order.',
      );
    }

    return new ContactInteraction(
      this.id,
      this.profileId,
      this.type,
      nextStatus,
      this.initiatedBy,
      this.startedAt,
      occurredAt,
      [...this.history, { status: nextStatus, occurredAt, recordedBy }],
    );
  }
}

function normalizeStartInput(input: NormalizedStartInput): NormalizedStartInput {
  const id = normalizeRequiredText(input.id, 200);
  const profileId = normalizeRequiredText(input.profileId, 200);
  const initiatedBy = normalizeRequiredText(input.initiatedBy, 100);
  const occurredAt = normalizeIsoTimestamp(input.occurredAt);

  if (id === undefined) {
    throw new InvalidContactInteractionError(
      'Contact interaction ID must contain 1 to 200 printable characters.',
    );
  }

  if (profileId === undefined) {
    throw new InvalidContactInteractionError(
      'Contact interaction profile ID must contain 1 to 200 printable characters.',
    );
  }

  if (initiatedBy === undefined) {
    throw new InvalidContactInteractionError(
      'Contact interaction author must contain 1 to 100 printable characters.',
    );
  }

  if (occurredAt === undefined) {
    throw new InvalidContactInteractionError(
      'Contact interaction occurredAt must be a valid date and time.',
    );
  }

  return { id, profileId, initiatedBy, occurredAt };
}
