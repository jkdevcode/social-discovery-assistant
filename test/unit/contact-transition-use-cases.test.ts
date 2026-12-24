import { describe, expect, it } from 'vitest';
import { CancelContactRequest } from '../../src/application/use-cases/cancel-contact-request.js';
import { EstablishContactConnection } from '../../src/application/use-cases/establish-contact-connection.js';
import { GetContactHistory } from '../../src/application/use-cases/get-contact-history.js';
import { StartContactConversation } from '../../src/application/use-cases/start-contact-conversation.js';
import { StartOutboundRequest } from '../../src/application/use-cases/start-outbound-request.js';
import { Profile } from '../../src/domain/entities/profile.js';
import { ProfileReview } from '../../src/domain/entities/profile-review.js';
import { ContactInteractionStatus } from '../../src/domain/enums/contact-interaction-status.js';
import { ContactInteractionType } from '../../src/domain/enums/contact-interaction-type.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { InvalidContactInteractionError } from '../../src/domain/errors/invalid-contact-interaction-error.js';
import { ProfileIdentity } from '../../src/domain/value-objects/profile-identity.js';
import { SocialPlatform } from '../../src/domain/value-objects/social-platform.js';
import { B4ApplicationPersistenceFake } from '../helpers/b4-application-persistence-fake.js';

const REQUESTED_AT = '2026-06-01T12:00:00.000Z';
const CONNECTION_AT = '2026-06-02T12:00:00.000Z';
const CONVERSATION_AT = '2026-06-03T12:00:00.000Z';

describe('contact interaction transition use cases', () => {
  it('cancels a pending outbound request and treats an exact transition retry idempotently', () => {
    const { persistence, interactionId } = createPendingRequest(
      'cancel-contact-profile',
      'cancel-contact-request',
    );
    const useCase = new CancelContactRequest(persistence);
    const command = {
      interactionId,
      occurredAt: CONNECTION_AT,
      recordedBy: 'contact-operator',
    };

    const cancelled = useCase.execute(command);
    const writesAfterTransition = { ...persistence.writes };
    const retry = useCase.execute(command);

    expect(cancelled.type).toBe(ContactInteractionType.OutboundRequest);
    expect(cancelled.status).toBe(ContactInteractionStatus.RequestCancelled);
    expect(cancelled.history).toHaveLength(2);
    expect(retry).toEqual(cancelled);
    expect(persistence.committedContactInteractions()).toEqual([cancelled]);
    expect(persistence.committedEventTypes()).toEqual([
      'contact.request-pending',
      'contact.request-cancelled',
    ]);
    expect(persistence.writes).toEqual(writesAfterTransition);
  });

  it('establishes a connection from a pending request and records its transition event', () => {
    const { persistence, interactionId } = createPendingRequest(
      'establish-contact-profile',
      'establish-contact-request',
    );

    const connected = new EstablishContactConnection(persistence).execute({
      interactionId,
      occurredAt: CONNECTION_AT,
      recordedBy: 'contact-operator',
    });

    expect(connected.status).toBe(ContactInteractionStatus.ConnectionEstablished);
    expect(connected.history.map((change) => change.status)).toEqual([
      ContactInteractionStatus.RequestPending,
      ContactInteractionStatus.ConnectionEstablished,
    ]);
    expect(persistence.committedContactInteractions()).toEqual([connected]);
    expect(persistence.committedEventTypes()).toEqual([
      'contact.request-pending',
      'contact.connection-established',
    ]);
  });

  it('starts a conversation only after establishing the pending request', () => {
    const { persistence, interactionId } = createPendingRequest(
      'conversation-contact-profile',
      'conversation-contact-request',
    );
    const connected = new EstablishContactConnection(persistence).execute({
      interactionId,
      occurredAt: CONNECTION_AT,
    });

    const conversation = new StartContactConversation(persistence).execute({
      interactionId,
      occurredAt: CONVERSATION_AT,
      recordedBy: 'conversation-operator',
    });

    expect(connected.status).toBe(ContactInteractionStatus.ConnectionEstablished);
    expect(conversation.status).toBe(ContactInteractionStatus.ConversationStarted);
    expect(conversation.history.map((change) => change.status)).toEqual([
      ContactInteractionStatus.RequestPending,
      ContactInteractionStatus.ConnectionEstablished,
      ContactInteractionStatus.ConversationStarted,
    ]);
    expect(persistence.committedContactInteractions()).toEqual([conversation]);
    expect(persistence.committedEventTypes()).toEqual([
      'contact.request-pending',
      'contact.connection-established',
      'contact.conversation-started',
    ]);
  });

  it('returns only the requested profile contact history without writing state', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const first = createApprovedProfile('history-contact-profile');
    const second = createApprovedProfile('other-history-contact-profile');
    persistence.seedProfile(first);
    persistence.seedProfile(second);
    const firstInteraction = new StartOutboundRequest(persistence).execute({
      profileId: first.profile.id,
      interactionId: 'history-contact-first',
      initiatedBy: 'history-operator',
      occurredAt: REQUESTED_AT,
    });
    const secondInteraction = new StartOutboundRequest(persistence).execute({
      profileId: second.profile.id,
      interactionId: 'history-contact-second',
      initiatedBy: 'history-operator',
      occurredAt: REQUESTED_AT,
    });
    const writesBeforeRead = { ...persistence.writes };
    const history = new GetContactHistory(persistence);

    expect(history.execute(first.profile.id)).toEqual([firstInteraction]);
    expect(history.execute(second.profile.id)).toEqual([secondInteraction]);
    expect(history.execute('profile-without-contact-history')).toEqual([]);
    expect(() => history.execute('  ')).toThrow(InvalidContactInteractionError);
    expect(persistence.writes).toEqual(writesBeforeRead);
  });
});

function createPendingRequest(profileId: string, interactionId: string) {
  const persistence = new B4ApplicationPersistenceFake();
  const snapshot = createApprovedProfile(profileId);
  persistence.seedProfile(snapshot);
  new StartOutboundRequest(persistence).execute({
    profileId,
    interactionId,
    initiatedBy: 'request-operator',
    occurredAt: REQUESTED_AT,
  });

  return { persistence, interactionId };
}

function createApprovedProfile(profileId: string) {
  const identity = ProfileIdentity.create(SocialPlatform.create('contact-use-case-test'), {
    externalId: profileId,
  });
  const profile = Profile.create({
    id: profileId,
    identity,
    reviewStatus: ReviewStatus.Approved,
    review: ProfileReview.restoreProjection(profileId, ReviewStatus.Approved),
    firstSeenAt: REQUESTED_AT,
    lastEventAt: REQUESTED_AT,
  });

  return {
    profile,
    reviewHistory: { kind: 'projection-restored' } as const,
  };
}
