import { describe, expect, it } from 'vitest';
import { ContactInteraction } from '../../src/domain/entities/contact-interaction.js';
import { Profile } from '../../src/domain/entities/profile.js';
import { ProfileAssociation } from '../../src/domain/entities/profile-association.js';
import {
  assertValidProfileEvent,
  createContactConnectionEstablishedEvent,
  createContactConversationStartedEvent,
  createContactRequestCancelledEvent,
  createContactRequestPendingEvent,
  createLegacyProfileEvent,
  createProfileAliasRecordedEvent,
  createProfileAssociationConfirmedEvent,
  createProfileObservationRecordedEvent,
  createProfileRegisteredEvent,
  createReviewDecisionRecordedEvent,
  ProfileEvent,
} from '../../src/domain/entities/profile-event.js';
import { unavailableField, unknownField } from '../../src/domain/entities/profile-observation.js';
import { AssociationEvidenceKind } from '../../src/domain/enums/association-evidence-kind.js';
import { ContactInteractionStatus } from '../../src/domain/enums/contact-interaction-status.js';
import { ProfileStatus } from '../../src/domain/enums/profile-status.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { InvalidProfileEventError } from '../../src/domain/errors/invalid-profile-event-error.js';
import type { ProfileIdentity } from '../../src/domain/value-objects/profile-identity.js';
import {
  createAlias,
  createAvailableObservation,
  createDecision,
  createIdentity,
  EXAMPLE_PLATFORM,
  OTHER_PLATFORM,
} from '../fixtures/domain-fixtures.js';
import { createProfileEvent } from '../fixtures/profile-event-fixtures.js';

const OCCURRED_AT = '2026-06-01T12:00:00.000Z';

function createAssociation(): ProfileAssociation {
  return ProfileAssociation.create({
    id: 'association-01',
    sourceProfileId: 'profile-01',
    sourcePlatform: EXAMPLE_PLATFORM,
    targetProfileId: 'profile-02',
    targetPlatform: OTHER_PLATFORM,
    evidenceKind: AssociationEvidenceKind.OfficialCrossLink,
    evidenceReference: 'https://example-network.test/profile-01/links',
    confirmedBy: 'operator-01',
    confirmedAt: OCCURRED_AT,
  });
}

function createPendingInteraction(): ContactInteraction {
  return ContactInteraction.startOutboundRequest({
    id: 'interaction-01',
    profileId: 'profile-01',
    profile: Profile.create({
      id: 'profile-01',
      identity: createIdentity('profile-01'),
      reviewStatus: ReviewStatus.Approved,
      firstSeenAt: OCCURRED_AT,
      lastEventAt: OCCURRED_AT,
    }),
    initiatedBy: 'operator-01',
    occurredAt: OCCURRED_AT,
  });
}

function createConnectionEventInput(interaction: ContactInteraction) {
  return {
    identity: createIdentity('profile-01'),
    idempotencyKey: `event-${interaction.id}`,
    interaction,
  };
}

describe('ProfileEvent', () => {
  it('normalizes legacy bridge timestamps and payload', () => {
    const event = createProfileEvent({
      occurredAt: '2026-01-01T07:00:00-05:00',
    });

    expect(event.occurredAt).toBe('2026-01-01T12:00:00.000Z');
    expect(event.type).toBe('legacy.profile-event');
    expect(event.payload).toEqual({ legacyType: 'profile.discovered' });
  });

  it('rejects malformed legacy idempotency keys, event types, statuses, and timestamps', () => {
    expect(() => createProfileEvent({ idempotencyKey: ' ' })).toThrow(InvalidProfileEventError);
    expect(() => createProfileEvent({ type: 'Not an event' })).toThrow(InvalidProfileEventError);
    expect(() => createProfileEvent({ occurredAt: 'not-a-date' })).toThrow(
      InvalidProfileEventError,
    );
    expect(() =>
      createLegacyProfileEvent({
        identity: createIdentity('profile-01'),
        idempotencyKey: 'legacy-event-01',
        type: 'profile.discovered',
        occurredAt: OCCURRED_AT,
        statusAfter: 'bogus' as ProfileStatus,
      }),
    ).toThrow(InvalidProfileEventError);
  });

  it('keeps the legacy projection hint only for legacy events', () => {
    const event = createLegacyProfileEvent({
      identity: createIdentity('profile-01'),
      idempotencyKey: '  legacy-event-01  ',
      type: 'review.decision-recorded',
      occurredAt: OCCURRED_AT,
      statusAfter: ProfileStatus.Accepted,
    });

    expect(event.type).toBe('legacy.profile-event');
    expect(event.idempotencyKey).toBe('legacy-event-01');
    expect(event.statusAfter).toBe(ProfileStatus.Accepted);
    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(event.payload)).toBe(true);
    expect(() => assertValidProfileEvent(event)).not.toThrow();
  });

  it('creates a typed profile registration event', () => {
    const event = createProfileRegisteredEvent({
      identity: createIdentity('profile-01'),
      idempotencyKey: '  event-01  ',
      profileId: '  profile-01  ',
      occurredAt: '2026-06-01T07:00:00-05:00',
    });

    expect(event.type).toBe('profile.registered');
    expect(event.idempotencyKey).toBe('event-01');
    expect(event.occurredAt).toBe(OCCURRED_AT);
    expect(event.payload).toEqual({ profileId: 'profile-01' });
    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(event.payload)).toBe(true);
    expect(() => assertValidProfileEvent(event)).not.toThrow();
  });

  it('creates a typed alias recorded event from the alias timestamp', () => {
    const event = createProfileAliasRecordedEvent({
      identity: createIdentity('profile-01'),
      idempotencyKey: 'event-alias-01',
      profileId: 'profile-01',
      alias: createAlias('@HistoricalUser', { recordedAt: OCCURRED_AT }),
    });

    expect(event.type).toBe('profile.alias-recorded');
    expect(event.occurredAt).toBe(OCCURRED_AT);
    expect(event.payload).toEqual({
      profileId: 'profile-01',
      platform: 'example-network',
      aliasType: 'username',
      aliasValue: 'HistoricalUser',
      source: 'manual-entry',
      recordedAt: OCCURRED_AT,
    });
  });

  it('creates a typed association confirmed event', () => {
    const event = createProfileAssociationConfirmedEvent({
      identity: createIdentity('profile-01'),
      idempotencyKey: 'event-association-01',
      association: createAssociation(),
    });

    expect(event.type).toBe('profile.association-confirmed');
    expect(event.occurredAt).toBe(OCCURRED_AT);
    expect(event.payload).toEqual({
      associationId: 'association-01',
      sourceProfileId: 'profile-01',
      sourcePlatform: 'example-network',
      targetProfileId: 'profile-02',
      targetPlatform: 'other-network',
      evidenceKind: AssociationEvidenceKind.OfficialCrossLink,
      evidenceReference: 'https://example-network.test/profile-01/links',
      confirmedBy: 'operator-01',
      confirmedAt: OCCURRED_AT,
    });
  });

  it('creates a typed observation recorded event with a copied structured snapshot', () => {
    const observation = createAvailableObservation();
    const event = createProfileObservationRecordedEvent({
      identity: createIdentity('profile-01'),
      idempotencyKey: 'event-observation-01',
      observation,
    });

    expect(event.type).toBe('profile.observation-recorded');
    expect(event.occurredAt).toBe(observation.observedAt);
    expect(event.payload.observationId).toBe('observation-01');
    expect(event.payload.profileId).toBe('profile-01');
    expect(event.payload.platform).toBe('example-network');
    expect(event.payload.location).toEqual(observation.location);
    expect(event.payload.location).not.toBe(observation.location);
    expect(event.payload.followersCount).toEqual({ availability: 'available', value: 1500 });
    expect(event.payload.accountType).toEqual(observation.accountType);
    expect(event.payload.categories).toEqual(observation.categories);
    expect(event.payload.languages).toEqual(observation.languages);
  });

  it('preserves unknown and unavailable fields in observation events', () => {
    const observation = createAvailableObservation({
      location: unknownField<string>(),
      followersCount: unavailableField<number>(),
    });
    const event = createProfileObservationRecordedEvent({
      identity: createIdentity('profile-01'),
      idempotencyKey: 'event-observation-02',
      observation,
    });

    expect(event.payload.location).toEqual({ availability: 'unknown' });
    expect(event.payload.followersCount).toEqual({ availability: 'unavailable' });
  });

  it('creates a typed review decision event with and without a note', () => {
    const withNote = createReviewDecisionRecordedEvent({
      identity: createIdentity('profile-01'),
      idempotencyKey: 'event-review-01',
      decision: createDecision({
        note: 'Relevant public account',
        decidedAt: OCCURRED_AT,
      }),
    });
    const withoutNote = createReviewDecisionRecordedEvent({
      identity: createIdentity('profile-01'),
      idempotencyKey: 'event-review-02',
      decision: createDecision({
        id: 'decision-02',
        decision: ReviewStatus.DoNotContact,
        reasonCode: ReviewReasonCode.ContactNotDesired,
        decidedAt: '2026-06-02T12:00:00.000Z',
      }),
    });

    expect(withNote.type).toBe('review.decision-recorded');
    expect(withNote.occurredAt).toBe(OCCURRED_AT);
    expect(withNote.payload).toEqual({
      decisionId: 'decision-01',
      profileId: 'profile-01',
      decision: ReviewStatus.Approved,
      reasonCode: ReviewReasonCode.Relevant,
      note: 'Relevant public account',
      decidedBy: 'operator-01',
      decidedAt: OCCURRED_AT,
      provenance: 'manual',
    });
    expect(withoutNote.payload.decision).toBe(ReviewStatus.DoNotContact);
    expect('note' in withoutNote.payload).toBe(false);
  });

  it('creates typed contact interaction events from each interaction transition', () => {
    const pending = createPendingInteraction();
    const pendingEvent = createContactRequestPendingEvent(createConnectionEventInput(pending));
    expect(pendingEvent.type).toBe('contact.request-pending');
    expect(pendingEvent.occurredAt).toBe(OCCURRED_AT);
    expect(pendingEvent.payload).toEqual({
      interactionId: 'interaction-01',
      profileId: 'profile-01',
      interactionType: 'outbound-request',
      initiatedBy: 'operator-01',
      requestedAt: OCCURRED_AT,
    });

    const cancelled = pending.cancelRequest({
      occurredAt: '2026-06-02T12:00:00.000Z',
      recordedBy: 'operator-02',
    });
    const cancelledEvent = createContactRequestCancelledEvent(
      createConnectionEventInput(cancelled),
    );
    expect(cancelledEvent.type).toBe('contact.request-cancelled');
    expect(cancelledEvent.occurredAt).toBe('2026-06-02T12:00:00.000Z');
    expect(cancelledEvent.payload).toEqual({
      interactionId: 'interaction-01',
      profileId: 'profile-01',
      interactionType: 'outbound-request',
      cancelledAt: '2026-06-02T12:00:00.000Z',
      recordedBy: 'operator-02',
    });

    const manual = ContactInteraction.recordManualConnection({
      id: 'interaction-02',
      profileId: 'profile-01',
      initiatedBy: 'operator-01',
      occurredAt: OCCURRED_AT,
    });
    const connectionEvent = createContactConnectionEstablishedEvent(
      createConnectionEventInput(manual),
    );
    expect(connectionEvent.type).toBe('contact.connection-established');
    expect(connectionEvent.payload).toEqual({
      interactionId: 'interaction-02',
      profileId: 'profile-01',
      interactionType: 'manual-connection',
      connectedAt: OCCURRED_AT,
      recordedBy: 'operator-01',
    });

    const conversation = manual.startConversation({
      occurredAt: '2026-06-02T12:00:00.000Z',
      recordedBy: 'operator-02',
    });
    const conversationEvent = createContactConversationStartedEvent(
      createConnectionEventInput(conversation),
    );
    expect(conversationEvent.type).toBe('contact.conversation-started');
    expect(conversationEvent.occurredAt).toBe('2026-06-02T12:00:00.000Z');
    expect(conversationEvent.payload).toEqual({
      interactionId: 'interaction-02',
      profileId: 'profile-01',
      interactionType: 'manual-connection',
      conversationStartedAt: '2026-06-02T12:00:00.000Z',
      recordedBy: 'operator-02',
    });
  });

  it('rejects typed event inputs that do not match the event variant', () => {
    const identity = createIdentity('profile-01');
    const pending = createPendingInteraction();
    const connected = pending.establishConnection({
      occurredAt: '2026-06-02T12:00:00.000Z',
    });
    const conversation = connected.startConversation({
      occurredAt: '2026-06-03T12:00:00.000Z',
    });

    expect(() =>
      createProfileRegisteredEvent({
        identity,
        idempotencyKey: 'event-01',
        profileId: ' ',
        occurredAt: OCCURRED_AT,
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createProfileRegisteredEvent({
        identity: {} as unknown as ProfileIdentity,
        idempotencyKey: 'event-01',
        profileId: 'profile-01',
        occurredAt: OCCURRED_AT,
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createProfileRegisteredEvent({
        identity,
        idempotencyKey: ' ',
        profileId: 'profile-01',
        occurredAt: OCCURRED_AT,
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createProfileRegisteredEvent({
        identity,
        idempotencyKey: 'event-01',
        profileId: 'profile-01',
        occurredAt: 'not-a-date',
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createProfileAliasRecordedEvent({
        identity,
        idempotencyKey: 'event-alias-01',
        profileId: ' ',
        alias: createAlias(),
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createProfileAliasRecordedEvent({
        identity,
        idempotencyKey: 'event-alias-01',
        profileId: 'profile-01',
        alias: {} as never,
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createProfileAliasRecordedEvent({
        identity,
        idempotencyKey: 'event-alias-01',
        profileId: 'profile-01',
        alias: createAlias('other-platform-user', { platform: OTHER_PLATFORM }),
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createProfileAssociationConfirmedEvent({
        identity,
        idempotencyKey: 'event-association-01',
        association: {} as never,
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createProfileAssociationConfirmedEvent({
        identity: createIdentity('profile-01', OTHER_PLATFORM),
        idempotencyKey: 'event-association-01',
        association: createAssociation(),
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createProfileObservationRecordedEvent({
        identity,
        idempotencyKey: 'event-observation-01',
        observation: {} as never,
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createProfileObservationRecordedEvent({
        identity: createIdentity('profile-01', OTHER_PLATFORM),
        idempotencyKey: 'event-observation-01',
        observation: createAvailableObservation(),
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createReviewDecisionRecordedEvent({
        identity,
        idempotencyKey: 'event-review-01',
        decision: {} as never,
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createContactRequestPendingEvent({
        identity,
        idempotencyKey: 'event-contact-01',
        interaction: {} as never,
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createContactRequestPendingEvent({
        identity,
        idempotencyKey: 'event-contact-01',
        interaction: connected,
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createContactRequestCancelledEvent({
        identity,
        idempotencyKey: 'event-contact-01',
        interaction: pending,
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createContactConnectionEstablishedEvent({
        identity,
        idempotencyKey: 'event-contact-01',
        interaction: pending,
      }),
    ).toThrow(InvalidProfileEventError);
    expect(() =>
      createContactConversationStartedEvent({
        identity,
        idempotencyKey: 'event-contact-01',
        interaction: connected,
      }),
    ).toThrow(InvalidProfileEventError);
    expect(conversation.status).toBe(ContactInteractionStatus.ConversationStarted);
  });

  it('groups factories on the runtime ProfileEvent compatibility object', () => {
    const event = ProfileEvent.profileRegistered({
      identity: createIdentity('profile-01'),
      idempotencyKey: 'event-01',
      profileId: 'profile-01',
      occurredAt: OCCURRED_AT,
    });

    expect(event.type).toBe('profile.registered');
    expect(ProfileEvent.create).toBe(createLegacyProfileEvent);
  });

  it('validates factory events by discriminant and rejects malformed typed events', () => {
    const identity = createIdentity('profile-01');
    const pending = createPendingInteraction();
    const cancelled = pending.cancelRequest({ occurredAt: '2026-06-02T12:00:00.000Z' });
    const connected = pending.establishConnection({ occurredAt: '2026-06-02T12:00:00.000Z' });
    const conversation = connected.startConversation({
      occurredAt: '2026-06-03T12:00:00.000Z',
    });
    const validEvents = [
      createProfileEvent(),
      createProfileRegisteredEvent({
        identity,
        idempotencyKey: 'validate-registered',
        profileId: 'profile-01',
        occurredAt: OCCURRED_AT,
      }),
      createProfileAliasRecordedEvent({
        identity,
        idempotencyKey: 'validate-alias',
        profileId: 'profile-01',
        alias: createAlias('historical-user', { recordedAt: OCCURRED_AT }),
      }),
      createProfileAssociationConfirmedEvent({
        identity,
        idempotencyKey: 'validate-association',
        association: createAssociation(),
      }),
      createProfileObservationRecordedEvent({
        identity,
        idempotencyKey: 'validate-observation',
        observation: createAvailableObservation(),
      }),
      createReviewDecisionRecordedEvent({
        identity,
        idempotencyKey: 'validate-review',
        decision: createDecision(),
      }),
      createContactRequestPendingEvent(createConnectionEventInput(pending)),
      createContactRequestCancelledEvent(createConnectionEventInput(cancelled)),
      createContactConnectionEstablishedEvent(createConnectionEventInput(connected)),
      createContactConversationStartedEvent(createConnectionEventInput(conversation)),
    ];

    for (const event of validEvents) {
      expect(() => assertValidProfileEvent(event)).not.toThrow();
    }

    const typedEvent = createProfileRegisteredEvent({
      identity,
      idempotencyKey: 'validate-malformed',
      profileId: 'profile-01',
      occurredAt: OCCURRED_AT,
    });
    const malformedEvent = {
      ...typedEvent,
      statusAfter: ProfileStatus.Accepted,
    };

    expect(() => assertValidProfileEvent(malformedEvent)).toThrow(InvalidProfileEventError);
    expect(() =>
      assertValidProfileEvent({
        ...typedEvent,
        payload: { profileId: 'profile-01', unexpected: true },
      }),
    ).toThrow(InvalidProfileEventError);
  });
});
