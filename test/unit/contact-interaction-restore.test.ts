import { describe, expect, it } from 'vitest';
import {
  ContactInteraction,
  type ContactInteractionStatusChange,
  type RestoreContactInteractionInput,
} from '../../src/domain/entities/contact-interaction.js';
import { ContactInteractionStatus } from '../../src/domain/enums/contact-interaction-status.js';
import { ContactInteractionType } from '../../src/domain/enums/contact-interaction-type.js';
import { InvalidContactInteractionError } from '../../src/domain/errors/invalid-contact-interaction-error.js';
import { InvalidContactInteractionTransitionError } from '../../src/domain/errors/invalid-contact-interaction-transition-error.js';

const STARTED_AT = '2026-06-01T12:00:00.000Z';
const CONNECTED_AT = '2026-06-02T12:00:00.000Z';
const CONVERSATION_AT = '2026-06-03T12:00:00.000Z';

function change(
  status: ContactInteractionStatus,
  occurredAt: string,
  recordedBy = 'operator-01',
): ContactInteractionStatusChange {
  return { status, occurredAt, recordedBy };
}

function restore(
  type: ContactInteractionType,
  history: readonly ContactInteractionStatusChange[],
  overrides: Partial<RestoreContactInteractionInput> = {},
): ContactInteraction {
  return ContactInteraction.restore({
    id: 'interaction-restore-01',
    profileId: 'profile-restore-01',
    type,
    initiatedBy: 'operator-01',
    history,
    ...overrides,
  });
}

describe('ContactInteraction.restore', () => {
  it.each([
    [
      'pending outbound request',
      ContactInteractionType.OutboundRequest,
      [change(ContactInteractionStatus.RequestPending, STARTED_AT)],
      ContactInteractionStatus.RequestPending,
    ],
    [
      'cancelled outbound request',
      ContactInteractionType.OutboundRequest,
      [
        change(ContactInteractionStatus.RequestPending, STARTED_AT),
        change(ContactInteractionStatus.RequestCancelled, CONNECTED_AT, 'operator-02'),
      ],
      ContactInteractionStatus.RequestCancelled,
    ],
    [
      'connected outbound request',
      ContactInteractionType.OutboundRequest,
      [
        change(ContactInteractionStatus.RequestPending, STARTED_AT),
        change(ContactInteractionStatus.ConnectionEstablished, CONNECTED_AT, 'operator-02'),
      ],
      ContactInteractionStatus.ConnectionEstablished,
    ],
    [
      'outbound request with a conversation',
      ContactInteractionType.OutboundRequest,
      [
        change(ContactInteractionStatus.RequestPending, STARTED_AT),
        change(ContactInteractionStatus.ConnectionEstablished, CONNECTED_AT, 'operator-02'),
        change(ContactInteractionStatus.ConversationStarted, CONVERSATION_AT, 'operator-03'),
      ],
      ContactInteractionStatus.ConversationStarted,
    ],
    [
      'manual connection with a conversation',
      ContactInteractionType.ManualConnection,
      [
        change(ContactInteractionStatus.ConnectionEstablished, STARTED_AT),
        change(ContactInteractionStatus.ConversationStarted, CONVERSATION_AT, 'operator-02'),
      ],
      ContactInteractionStatus.ConversationStarted,
    ],
  ] as const)('restores a valid %s from its complete history', (_label, type, history, status) => {
    const restored = restore(type, history);

    expect(restored.type).toBe(type);
    expect(restored.status).toBe(status);
    expect(restored.history).toEqual(history);
    expect(restored.startedAt).toBe(history[0]?.occurredAt);
    expect(restored.updatedAt).toBe(history.at(-1)?.occurredAt);
  });

  it('normalizes metadata and derives status and timestamps from the history', () => {
    const restored = restore(
      ContactInteractionType.OutboundRequest,
      [
        change(
          ContactInteractionStatus.RequestPending,
          '2026-06-01T07:00:00-05:00',
          ' operator-01 ',
        ),
        change(
          ContactInteractionStatus.ConnectionEstablished,
          '2026-06-02T07:00:00-05:00',
          ' operator-02 ',
        ),
      ],
      {
        id: ' interaction-restore-normalized ',
        profileId: ' profile-restore-normalized ',
        initiatedBy: ' operator-01 ',
      },
    );

    expect(restored.id).toBe('interaction-restore-normalized');
    expect(restored.profileId).toBe('profile-restore-normalized');
    expect(restored.initiatedBy).toBe('operator-01');
    expect(restored.history).toEqual([
      {
        status: ContactInteractionStatus.RequestPending,
        occurredAt: STARTED_AT,
        recordedBy: 'operator-01',
      },
      {
        status: ContactInteractionStatus.ConnectionEstablished,
        occurredAt: CONNECTED_AT,
        recordedBy: 'operator-02',
      },
    ]);
    expect(restored.status).toBe(ContactInteractionStatus.ConnectionEstablished);
    expect(restored.startedAt).toBe(STARTED_AT);
    expect(restored.updatedAt).toBe(CONNECTED_AT);
  });

  it('restores an outbound history without requiring a Profile or re-evaluating DNC', () => {
    const restored = ContactInteraction.restore({
      id: 'historical-outbound',
      profileId: 'profile-with-unavailable-review-state',
      type: ContactInteractionType.OutboundRequest,
      initiatedBy: 'operator-01',
      history: [change(ContactInteractionStatus.RequestPending, STARTED_AT)],
    });

    expect(restored.type).toBe(ContactInteractionType.OutboundRequest);
    expect(restored.profileId).toBe('profile-with-unavailable-review-state');
    expect(restored.status).toBe(ContactInteractionStatus.RequestPending);
  });

  it('rejects empty or malformed histories', () => {
    expect(() => restore(ContactInteractionType.OutboundRequest, [])).toThrow(
      InvalidContactInteractionError,
    );

    const restoreUnknownHistory = (history: unknown) =>
      ContactInteraction.restore({
        id: 'interaction-malformed-history',
        profileId: 'profile-malformed-history',
        type: ContactInteractionType.OutboundRequest,
        initiatedBy: 'operator-01',
        history: history as RestoreContactInteractionInput['history'],
      });

    const validPending = change(ContactInteractionStatus.RequestPending, STARTED_AT);
    expect(() => restoreUnknownHistory(undefined)).toThrow(InvalidContactInteractionError);
    expect(() => restoreUnknownHistory([null])).toThrow(InvalidContactInteractionError);
    expect(() => restoreUnknownHistory([[validPending]])).toThrow(InvalidContactInteractionError);
    expect(() => restoreUnknownHistory([{ ...validPending, extra: 'not allowed' }])).toThrow(
      InvalidContactInteractionError,
    );
    expect(() => restoreUnknownHistory([{ ...validPending, status: 'unknown-status' }])).toThrow(
      InvalidContactInteractionError,
    );
    expect(() => restoreUnknownHistory([{ ...validPending, occurredAt: 'not-a-date' }])).toThrow(
      InvalidContactInteractionError,
    );
    expect(() => restoreUnknownHistory([{ ...validPending, recordedBy: ' ' }])).toThrow(
      InvalidContactInteractionError,
    );
  });

  it('rejects unsupported type and an initial status or author incompatible with the interaction', () => {
    const restoreWithUnknownType = () =>
      ContactInteraction.restore({
        id: 'interaction-invalid-type',
        profileId: 'profile-invalid-type',
        type: 'unknown-type' as ContactInteractionType,
        initiatedBy: 'operator-01',
        history: [change(ContactInteractionStatus.RequestPending, STARTED_AT)],
      });

    expect(restoreWithUnknownType).toThrow(InvalidContactInteractionError);
    expect(() =>
      restore(ContactInteractionType.OutboundRequest, [
        change(ContactInteractionStatus.ConnectionEstablished, STARTED_AT),
      ]),
    ).toThrow(InvalidContactInteractionError);
    expect(() =>
      restore(ContactInteractionType.ManualConnection, [
        change(ContactInteractionStatus.RequestPending, STARTED_AT),
      ]),
    ).toThrow(InvalidContactInteractionError);
    expect(() =>
      restore(ContactInteractionType.OutboundRequest, [
        change(ContactInteractionStatus.RequestPending, STARTED_AT, 'different-operator'),
      ]),
    ).toThrow(InvalidContactInteractionError);
  });

  it('rejects illegal status transitions in persisted history', () => {
    const invalidHistories: readonly (readonly ContactInteractionStatusChange[])[] = [
      [
        change(ContactInteractionStatus.RequestPending, STARTED_AT),
        change(ContactInteractionStatus.ConversationStarted, CONNECTED_AT),
      ],
      [
        change(ContactInteractionStatus.RequestPending, STARTED_AT),
        change(ContactInteractionStatus.RequestCancelled, CONNECTED_AT),
        change(ContactInteractionStatus.ConnectionEstablished, CONVERSATION_AT),
      ],
      [
        change(ContactInteractionStatus.RequestPending, STARTED_AT),
        change(ContactInteractionStatus.ConnectionEstablished, CONNECTED_AT),
        change(ContactInteractionStatus.RequestCancelled, CONVERSATION_AT),
      ],
      [
        change(ContactInteractionStatus.ConnectionEstablished, STARTED_AT),
        change(ContactInteractionStatus.RequestCancelled, CONNECTED_AT),
      ],
    ];

    for (const [index, history] of invalidHistories.entries()) {
      const type =
        index === 3
          ? ContactInteractionType.ManualConnection
          : ContactInteractionType.OutboundRequest;
      expect(() => restore(type, history)).toThrow(InvalidContactInteractionTransitionError);
    }
  });

  it('rejects regressive timestamps in an otherwise legal history', () => {
    expect(() =>
      restore(ContactInteractionType.OutboundRequest, [
        change(ContactInteractionStatus.RequestPending, CONNECTED_AT),
        change(ContactInteractionStatus.ConnectionEstablished, STARTED_AT),
      ]),
    ).toThrow(InvalidContactInteractionTransitionError);
  });
});
