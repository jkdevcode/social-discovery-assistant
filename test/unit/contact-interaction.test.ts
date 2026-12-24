import { describe, expect, it } from 'vitest';
import {
  ContactInteraction,
  type StartOutboundRequestInput,
} from '../../src/domain/entities/contact-interaction.js';
import { Profile } from '../../src/domain/entities/profile.js';
import { ProfileReview } from '../../src/domain/entities/profile-review.js';
import { ContactInteractionStatus } from '../../src/domain/enums/contact-interaction-status.js';
import { ContactInteractionType } from '../../src/domain/enums/contact-interaction-type.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus, type ReviewDecisionType } from '../../src/domain/enums/review-status.js';
import { DoNotContactBlockedError } from '../../src/domain/errors/do-not-contact-blocked-error.js';
import { InvalidContactInteractionError } from '../../src/domain/errors/invalid-contact-interaction-error.js';
import { InvalidContactInteractionTransitionError } from '../../src/domain/errors/invalid-contact-interaction-transition-error.js';
import { InvalidProfileStateError } from '../../src/domain/errors/invalid-profile-state-error.js';
import { createDecision, createIdentity } from '../fixtures/domain-fixtures.js';

function createProfile(
  id = 'profile-01',
  reviewStatus: ReviewDecisionType = ReviewStatus.Approved,
): Profile {
  return Profile.create({
    id,
    identity: createIdentity(id),
    reviewStatus,
    firstSeenAt: '2026-01-01T12:00:00.000Z',
    lastEventAt: '2026-01-02T12:00:00.000Z',
  });
}

const START_INPUT: StartOutboundRequestInput = {
  id: 'interaction-01',
  profileId: 'profile-01',
  profile: createProfile(),
  initiatedBy: 'operator-01',
  occurredAt: '2026-06-01T12:00:00.000Z',
};

const SECOND_TIME = '2026-06-02T12:00:00.000Z';
const THIRD_TIME = '2026-06-03T12:00:00.000Z';

function startPending(overrides: Partial<StartOutboundRequestInput> = {}): ContactInteraction {
  return ContactInteraction.startOutboundRequest({ ...START_INPUT, ...overrides });
}

describe('ContactInteraction', () => {
  it.each([ReviewStatus.PendingReview, ReviewStatus.Approved, ReviewStatus.Rejected])(
    'starts an independent outbound request while review status is %s',
    (reviewStatus) => {
      const interaction = startPending({ profile: createProfile('profile-01', reviewStatus) });

      expect(interaction.type).toBe(ContactInteractionType.OutboundRequest);
      expect(interaction.status).toBe(ContactInteractionStatus.RequestPending);
      expect(interaction.startedAt).toBe('2026-06-01T12:00:00.000Z');
      expect(interaction.updatedAt).toBe('2026-06-01T12:00:00.000Z');
      expect(interaction.history).toEqual([
        {
          status: ContactInteractionStatus.RequestPending,
          occurredAt: '2026-06-01T12:00:00.000Z',
          recordedBy: 'operator-01',
        },
      ]);
    },
  );

  it('normalizes start fields and timestamps', () => {
    const interaction = ContactInteraction.startOutboundRequest({
      id: '  interaction-01  ',
      profileId: '  profile-01  ',
      profile: createProfile(),
      initiatedBy: '  operator-01  ',
      occurredAt: '2026-06-01T07:00:00-05:00',
    });

    expect(interaction.id).toBe('interaction-01');
    expect(interaction.profileId).toBe('profile-01');
    expect(interaction.initiatedBy).toBe('operator-01');
    expect(interaction.startedAt).toBe('2026-06-01T12:00:00.000Z');
  });

  it('is immutable at runtime, including the status history', () => {
    const interaction = startPending();
    const firstChange = interaction.history[0];

    expect(Object.isFrozen(interaction)).toBe(true);
    expect(Object.isFrozen(interaction.history)).toBe(true);
    expect(firstChange).toBeDefined();
    expect(Object.isFrozen(firstChange)).toBe(true);
    expect(Reflect.set(interaction, 'status', ContactInteractionStatus.RequestCancelled)).toBe(
      false,
    );
    expect(Reflect.set(firstChange!, 'status', ContactInteractionStatus.RequestCancelled)).toBe(
      false,
    );
    expect(interaction.status).toBe(ContactInteractionStatus.RequestPending);
    expect(interaction.history).toHaveLength(1);
  });

  it('blocks new outbound proposals for DoNotContact', () => {
    expect(() =>
      startPending({ profile: createProfile('profile-01', ReviewStatus.DoNotContact) }),
    ).toThrow(DoNotContactBlockedError);
  });

  it('keeps a restored DoNotContact profile blocked after rejecting a restarted-review bypass', () => {
    const profile = createProfile('profile-01', ReviewStatus.DoNotContact);
    const bypass = ProfileReview.start(profile.id).record(
      createDecision({
        id: 'decision-bypass-dnc-contact',
        decision: ReviewStatus.Approved,
        reasonCode: ReviewReasonCode.Relevant,
      }),
    );

    expect(() => profile.applyReview(bypass)).toThrow(InvalidProfileStateError);
    expect(profile.reviewStatus).toBe(ReviewStatus.DoNotContact);
    expect(() => startPending({ profile })).toThrow(DoNotContactBlockedError);
  });

  it('rejects a Profile that does not match the request profile ID', () => {
    expect(() =>
      startPending({
        profile: createProfile('profile-other'),
      }),
    ).toThrow(InvalidContactInteractionError);
  });

  it('records a manual connection directly as ConnectionEstablished, distinct from conversation', () => {
    const interaction = ContactInteraction.recordManualConnection({
      id: 'interaction-manual',
      profileId: 'profile-01',
      initiatedBy: 'operator-01',
      occurredAt: '2026-06-01T12:00:00.000Z',
    });

    expect(interaction.type).toBe(ContactInteractionType.ManualConnection);
    expect(interaction.status).toBe(ContactInteractionStatus.ConnectionEstablished);
    expect(interaction.status).not.toBe(ContactInteractionStatus.ConversationStarted);
    expect(interaction.history).toEqual([
      {
        status: ContactInteractionStatus.ConnectionEstablished,
        occurredAt: '2026-06-01T12:00:00.000Z',
        recordedBy: 'operator-01',
      },
    ]);
    expect(() => interaction.cancelRequest({ occurredAt: SECOND_TIME })).toThrow(
      InvalidContactInteractionTransitionError,
    );
    expect(() => interaction.establishConnection({ occurredAt: SECOND_TIME })).toThrow(
      InvalidContactInteractionTransitionError,
    );
  });

  it('cancels only a pending request and never reopens or automatically retries it', () => {
    const pending = startPending();
    const cancelled = pending.cancelRequest({ occurredAt: SECOND_TIME });

    expect(pending.status).toBe(ContactInteractionStatus.RequestPending);
    expect(cancelled.status).toBe(ContactInteractionStatus.RequestCancelled);
    expect(cancelled.updatedAt).toBe(SECOND_TIME);
    expect(cancelled.history).toEqual([
      {
        status: ContactInteractionStatus.RequestPending,
        occurredAt: '2026-06-01T12:00:00.000Z',
        recordedBy: 'operator-01',
      },
      {
        status: ContactInteractionStatus.RequestCancelled,
        occurredAt: SECOND_TIME,
        recordedBy: 'operator-01',
      },
    ]);
    expect(() => cancelled.cancelRequest({ occurredAt: THIRD_TIME })).toThrow(
      InvalidContactInteractionTransitionError,
    );
    expect(() => cancelled.establishConnection({ occurredAt: THIRD_TIME })).toThrow(
      InvalidContactInteractionTransitionError,
    );
    expect(() => cancelled.startConversation({ occurredAt: THIRD_TIME })).toThrow(
      InvalidContactInteractionTransitionError,
    );
    expect(cancelled.history).toHaveLength(2);
    expect(cancelled.status).toBe(ContactInteractionStatus.RequestCancelled);

    const explicitNewAttempt = startPending({ id: 'interaction-02' });
    expect(explicitNewAttempt.id).not.toBe(cancelled.id);
    expect(explicitNewAttempt.status).toBe(ContactInteractionStatus.RequestPending);
    expect(cancelled.status).toBe(ContactInteractionStatus.RequestCancelled);
  });

  it('uses the declared author for a transition when provided', () => {
    const cancelled = startPending().cancelRequest({
      occurredAt: '2026-06-02T07:00:00-05:00',
      recordedBy: '  operator-02  ',
    });

    expect(cancelled.history[1]).toEqual({
      status: ContactInteractionStatus.RequestCancelled,
      occurredAt: SECOND_TIME,
      recordedBy: 'operator-02',
    });
  });

  it('establishes a connection from a pending request and starts a conversation as a separate step', () => {
    const connected = startPending().establishConnection({ occurredAt: SECOND_TIME });
    const conversation = connected.startConversation({
      occurredAt: THIRD_TIME,
      recordedBy: 'operator-02',
    });

    expect(connected.status).toBe(ContactInteractionStatus.ConnectionEstablished);
    expect(connected.history.map((change) => change.status)).toEqual([
      ContactInteractionStatus.RequestPending,
      ContactInteractionStatus.ConnectionEstablished,
    ]);
    expect(conversation.status).toBe(ContactInteractionStatus.ConversationStarted);
    expect(conversation.history.map((change) => change.status)).toEqual([
      ContactInteractionStatus.RequestPending,
      ContactInteractionStatus.ConnectionEstablished,
      ContactInteractionStatus.ConversationStarted,
    ]);
    expect(conversation.history[1]?.occurredAt).toBe(SECOND_TIME);
    expect(conversation.history[2]?.occurredAt).toBe(THIRD_TIME);
    expect(conversation.history[2]?.recordedBy).toBe('operator-02');
    expect(conversation.updatedAt).toBe(THIRD_TIME);
    expect(connected.history).toHaveLength(2);
  });

  it('starts a conversation from a manually recorded connection as a separate event', () => {
    const connected = ContactInteraction.recordManualConnection({
      id: 'interaction-manual',
      profileId: 'profile-01',
      initiatedBy: 'operator-01',
      occurredAt: '2026-06-01T12:00:00.000Z',
    });
    const conversation = connected.startConversation({ occurredAt: SECOND_TIME });

    expect(conversation.status).toBe(ContactInteractionStatus.ConversationStarted);
    expect(conversation.history.map((change) => change.status)).toEqual([
      ContactInteractionStatus.ConnectionEstablished,
      ContactInteractionStatus.ConversationStarted,
    ]);
  });

  it('rejects invalid state transitions', () => {
    const pending = startPending();
    const connected = pending.establishConnection({ occurredAt: SECOND_TIME });
    const conversation = connected.startConversation({ occurredAt: THIRD_TIME });

    expect(() => connected.establishConnection({ occurredAt: THIRD_TIME })).toThrow(
      InvalidContactInteractionTransitionError,
    );
    expect(() => conversation.startConversation({ occurredAt: THIRD_TIME })).toThrow(
      InvalidContactInteractionTransitionError,
    );
    expect(() => conversation.cancelRequest({ occurredAt: THIRD_TIME })).toThrow(
      InvalidContactInteractionTransitionError,
    );
    expect(() => pending.startConversation({ occurredAt: SECOND_TIME })).toThrow(
      InvalidContactInteractionTransitionError,
    );
  });

  it('enforces chronological transition timestamps', () => {
    const pending = startPending();

    expect(() => pending.cancelRequest({ occurredAt: '2026-05-31T12:00:00.000Z' })).toThrow(
      InvalidContactInteractionTransitionError,
    );

    const sameTime = pending.establishConnection({
      occurredAt: '2026-06-01T12:00:00.000Z',
    });
    expect(sameTime.status).toBe(ContactInteractionStatus.ConnectionEstablished);
  });

  it('rejects malformed start and transition inputs', () => {
    expect(() => startPending({ id: ' ' })).toThrow(InvalidContactInteractionError);
    expect(() => startPending({ profileId: ' ' })).toThrow(InvalidContactInteractionError);
    expect(() => startPending({ initiatedBy: ' ' })).toThrow(InvalidContactInteractionError);
    expect(() => startPending({ occurredAt: 'not-a-date' })).toThrow(
      InvalidContactInteractionError,
    );
    expect(() => startPending({ profile: {} as unknown as Profile })).toThrow(
      InvalidContactInteractionError,
    );
    expect(() =>
      ContactInteraction.recordManualConnection({
        id: ' ',
        profileId: 'profile-01',
        initiatedBy: 'operator-01',
        occurredAt: '2026-06-01T12:00:00.000Z',
      }),
    ).toThrow(InvalidContactInteractionError);
    expect(() =>
      ContactInteraction.recordManualConnection({
        id: 'interaction-manual',
        profileId: 'profile-01',
        initiatedBy: 'operator-01',
        occurredAt: 'not-a-date',
      }),
    ).toThrow(InvalidContactInteractionError);

    const pending = startPending();
    expect(() => pending.cancelRequest({ occurredAt: 'not-a-date' })).toThrow(
      InvalidContactInteractionError,
    );
    expect(() => pending.cancelRequest({ occurredAt: SECOND_TIME, recordedBy: ' ' })).toThrow(
      InvalidContactInteractionError,
    );
  });
});
