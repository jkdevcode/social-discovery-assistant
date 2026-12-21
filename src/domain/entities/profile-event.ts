import type { AssociationEvidenceKind } from '../enums/association-evidence-kind.js';
import { ContactInteractionStatus } from '../enums/contact-interaction-status.js';
import {
  isContactInteractionType,
  ContactInteractionType,
} from '../enums/contact-interaction-type.js';
import {
  isObservationFieldAvailability,
  type AccountType,
  type ObservationProvenance,
} from '../enums/observation.js';
import type { ProfileAliasType } from '../enums/profile-alias-type.js';
import { isProfileStatus, type ProfileStatus } from '../enums/profile-status.js';
import type { ReviewDecisionProvenance } from '../enums/review-decision-provenance.js';
import type { ReviewReasonCode } from '../enums/review-reason-code.js';
import type { ReviewDecisionType } from '../enums/review-status.js';
import { InvalidProfileEventError } from '../errors/invalid-profile-event-error.js';
import { normalizeIsoTimestamp, normalizeRequiredText } from '../validation/domain-validation.js';
import { ProfileAlias } from '../value-objects/profile-alias.js';
import { ProfileIdentity } from '../value-objects/profile-identity.js';
import { SocialPlatform } from '../value-objects/social-platform.js';
import { ContactInteraction, type ContactInteractionStatusChange } from './contact-interaction.js';
import { ProfileAssociation } from './profile-association.js';
import {
  ProfileObservation,
  type ObservedField,
  type ProfileObservationInput,
} from './profile-observation.js';
import { ReviewDecision } from './review-decision.js';

export interface ProfileEventEnvelope {
  readonly identity: ProfileIdentity;
  readonly idempotencyKey: string;
  readonly occurredAt: string;
}

export interface LegacyProfileEventEnvelope extends ProfileEventEnvelope {
  /**
   * @deprecated Legacy projection hint only used by the existing SQLite adapter through legacy events.
   */
  readonly statusAfter?: ProfileStatus | undefined;
}

export interface ProfileRegisteredPayload {
  readonly profileId: string;
}

export interface ProfileRegisteredEvent extends ProfileEventEnvelope {
  readonly type: 'profile.registered';
  readonly payload: ProfileRegisteredPayload;
}

export interface ProfileAliasRecordedPayload {
  readonly profileId: string;
  readonly platform: string;
  readonly aliasType: ProfileAliasType;
  readonly aliasValue: string;
  readonly source: string;
  readonly recordedAt: string;
}

export interface ProfileAliasRecordedEvent extends ProfileEventEnvelope {
  readonly type: 'profile.alias-recorded';
  readonly payload: ProfileAliasRecordedPayload;
}

export interface ProfileAssociationConfirmedPayload {
  readonly associationId: string;
  readonly sourceProfileId: string;
  readonly sourcePlatform: string;
  readonly targetProfileId: string;
  readonly targetPlatform: string;
  readonly evidenceKind: AssociationEvidenceKind;
  readonly evidenceReference: string;
  readonly confirmedBy: string;
  readonly confirmedAt: string;
}

export interface ProfileAssociationConfirmedEvent extends ProfileEventEnvelope {
  readonly type: 'profile.association-confirmed';
  readonly payload: ProfileAssociationConfirmedPayload;
}

export interface ProfileObservationRecordedPayload {
  readonly observationId: string;
  readonly profileId: string;
  readonly platform: string;
  readonly observedAt: string;
  readonly source: string;
  readonly provenance: ObservationProvenance;
  readonly location: ObservedField<string>;
  readonly followersCount: ObservedField<number>;
  readonly accountType: ObservedField<AccountType>;
  readonly categories: ObservedField<readonly string[]>;
  readonly languages: ObservedField<readonly string[]>;
}

export interface ProfileObservationRecordedEvent extends ProfileEventEnvelope {
  readonly type: 'profile.observation-recorded';
  readonly payload: ProfileObservationRecordedPayload;
}

export interface ReviewDecisionRecordedPayload {
  readonly decisionId: string;
  readonly profileId: string;
  readonly decision: ReviewDecisionType;
  readonly reasonCode: ReviewReasonCode;
  readonly note?: string;
  readonly decidedBy: string;
  readonly decidedAt: string;
  readonly provenance: ReviewDecisionProvenance;
}

export interface ReviewDecisionRecordedEvent extends ProfileEventEnvelope {
  readonly type: 'review.decision-recorded';
  readonly payload: ReviewDecisionRecordedPayload;
}

export interface ContactRequestPendingPayload {
  readonly interactionId: string;
  readonly profileId: string;
  readonly interactionType: ContactInteractionType;
  readonly initiatedBy: string;
  readonly requestedAt: string;
}

export interface ContactRequestPendingEvent extends ProfileEventEnvelope {
  readonly type: 'contact.request-pending';
  readonly payload: ContactRequestPendingPayload;
}

export interface ContactRequestCancelledPayload {
  readonly interactionId: string;
  readonly profileId: string;
  readonly interactionType: ContactInteractionType;
  readonly cancelledAt: string;
  readonly recordedBy: string;
}

export interface ContactRequestCancelledEvent extends ProfileEventEnvelope {
  readonly type: 'contact.request-cancelled';
  readonly payload: ContactRequestCancelledPayload;
}

export interface ContactConnectionEstablishedPayload {
  readonly interactionId: string;
  readonly profileId: string;
  readonly interactionType: ContactInteractionType;
  readonly connectedAt: string;
  readonly recordedBy: string;
}

export interface ContactConnectionEstablishedEvent extends ProfileEventEnvelope {
  readonly type: 'contact.connection-established';
  readonly payload: ContactConnectionEstablishedPayload;
}

export interface ContactConversationStartedPayload {
  readonly interactionId: string;
  readonly profileId: string;
  readonly interactionType: ContactInteractionType;
  readonly conversationStartedAt: string;
  readonly recordedBy: string;
}

export interface ContactConversationStartedEvent extends ProfileEventEnvelope {
  readonly type: 'contact.conversation-started';
  readonly payload: ContactConversationStartedPayload;
}

export interface LegacyProfileEventPayload {
  readonly legacyType: string;
}

export interface LegacyProfileEvent extends LegacyProfileEventEnvelope {
  readonly type: 'legacy.profile-event';
  readonly payload: LegacyProfileEventPayload;
}

export type ProfileEvent =
  | ProfileRegisteredEvent
  | ProfileAliasRecordedEvent
  | ProfileAssociationConfirmedEvent
  | ProfileObservationRecordedEvent
  | ReviewDecisionRecordedEvent
  | ContactRequestPendingEvent
  | ContactRequestCancelledEvent
  | ContactConnectionEstablishedEvent
  | ContactConversationStartedEvent
  | LegacyProfileEvent;

export type ProfileEventType = ProfileEvent['type'];

/**
 * Validates an event at an untrusted boundary, including objects that did not
 * come from one of the event factories.
 */
export function assertValidProfileEvent(value: unknown): asserts value is ProfileEvent {
  try {
    const event = requireRecord(value, 'Profile event');

    if (typeof event.type !== 'string') {
      throw new InvalidProfileEventError('Profile event type is invalid.');
    }

    const isLegacy = event.type === 'legacy.profile-event';
    if (!isLegacy && 'statusAfter' in event) {
      throw new InvalidProfileEventError('Typed profile events cannot contain statusAfter.');
    }

    assertKeys(
      event,
      ['identity', 'idempotencyKey', 'occurredAt', 'type', 'payload'],
      isLegacy ? ['statusAfter'] : [],
      'Profile event',
    );

    assertIdentity(event.identity);
    assertText(event.idempotencyKey, 'Event idempotency key', 200);
    assertTimestamp(event.occurredAt, 'Event occurredAt');

    if (isLegacy) {
      if (event.statusAfter !== undefined && !isProfileStatus(event.statusAfter)) {
        throw new InvalidProfileEventError('Legacy event statusAfter is not supported.');
      }

      const payload = requireRecord(event.payload, 'Legacy event payload');
      assertKeys(payload, ['legacyType'], [], 'Legacy event payload');

      if (
        typeof payload.legacyType !== 'string' ||
        payload.legacyType !== payload.legacyType.trim() ||
        !/^[a-z][a-z0-9.-]*$/.test(payload.legacyType)
      ) {
        throw new InvalidProfileEventError('Legacy event type is invalid.');
      }

      return;
    }

    const payload = requireRecord(event.payload, 'Profile event payload');
    validateTypedPayload(event.type, payload, event.identity, event.occurredAt);
  } catch (error) {
    if (error instanceof InvalidProfileEventError) {
      throw error;
    }

    throw new InvalidProfileEventError('Profile event contains an invalid envelope or payload.');
  }
}

function validateTypedPayload(
  type: string,
  payload: Record<string, unknown>,
  identity: ProfileIdentity,
  occurredAt: unknown,
): void {
  switch (type) {
    case 'profile.registered':
      assertKeys(payload, ['profileId'], [], 'Profile registration payload');
      assertText(payload.profileId, 'Profile ID', 200);
      return;
    case 'profile.alias-recorded':
      validateAliasPayload(payload, identity, occurredAt);
      return;
    case 'profile.association-confirmed':
      validateAssociationPayload(payload, identity, occurredAt);
      return;
    case 'profile.observation-recorded':
      validateObservationPayload(payload, identity, occurredAt);
      return;
    case 'review.decision-recorded':
      validateReviewPayload(payload, occurredAt);
      return;
    case 'contact.request-pending':
      validateContactPayload(payload, 'contact.request-pending', occurredAt);
      return;
    case 'contact.request-cancelled':
      validateContactPayload(payload, 'contact.request-cancelled', occurredAt);
      return;
    case 'contact.connection-established':
      validateContactPayload(payload, 'contact.connection-established', occurredAt);
      return;
    case 'contact.conversation-started':
      validateContactPayload(payload, 'contact.conversation-started', occurredAt);
      return;
    default:
      throw new InvalidProfileEventError('Profile event type is not supported.');
  }
}

function validateAliasPayload(
  payload: Record<string, unknown>,
  identity: ProfileIdentity,
  occurredAt: unknown,
): void {
  assertKeys(
    payload,
    ['profileId', 'platform', 'aliasType', 'aliasValue', 'source', 'recordedAt'],
    [],
    'Profile alias payload',
  );

  const alias = ProfileAlias.create(
    SocialPlatform.create(requireText(payload.platform, 'Alias platform')),
    {
      type: payload.aliasType as ProfileAliasType,
      value: requireText(payload.aliasValue, 'Alias value'),
      source: requireText(payload.source, 'Alias source'),
      recordedAt: requireText(payload.recordedAt, 'Alias recordedAt'),
    },
  );

  if (!alias.platform.equals(identity.platform) || !sameTimestamp(alias.recordedAt, occurredAt)) {
    throw new InvalidProfileEventError('Profile alias payload does not match its event envelope.');
  }
  assertText(payload.profileId, 'Alias profile ID', 200);
}

function validateAssociationPayload(
  payload: Record<string, unknown>,
  identity: ProfileIdentity,
  occurredAt: unknown,
): void {
  assertKeys(
    payload,
    [
      'associationId',
      'sourceProfileId',
      'sourcePlatform',
      'targetProfileId',
      'targetPlatform',
      'evidenceKind',
      'evidenceReference',
      'confirmedBy',
      'confirmedAt',
    ],
    [],
    'Profile association payload',
  );

  const association = ProfileAssociation.create({
    id: requireText(payload.associationId, 'Association ID'),
    sourceProfileId: requireText(payload.sourceProfileId, 'Association source profile ID'),
    sourcePlatform: SocialPlatform.create(
      requireText(payload.sourcePlatform, 'Association source platform'),
    ),
    targetProfileId: requireText(payload.targetProfileId, 'Association target profile ID'),
    targetPlatform: SocialPlatform.create(
      requireText(payload.targetPlatform, 'Association target platform'),
    ),
    evidenceKind: payload.evidenceKind as AssociationEvidenceKind,
    evidenceReference: requireText(payload.evidenceReference, 'Association evidence'),
    confirmedBy: requireText(payload.confirmedBy, 'Association confirmer'),
    confirmedAt: requireText(payload.confirmedAt, 'Association confirmedAt'),
  });

  if (
    !association.sourcePlatform.equals(identity.platform) ||
    !sameTimestamp(association.confirmedAt, occurredAt)
  ) {
    throw new InvalidProfileEventError(
      'Profile association payload does not match its event envelope.',
    );
  }
}

function validateObservationPayload(
  payload: Record<string, unknown>,
  identity: ProfileIdentity,
  occurredAt: unknown,
): void {
  assertKeys(
    payload,
    [
      'observationId',
      'profileId',
      'platform',
      'observedAt',
      'source',
      'provenance',
      'location',
      'followersCount',
      'accountType',
      'categories',
      'languages',
    ],
    [],
    'Profile observation payload',
  );
  assertObservedFieldShape(payload.location, 'location');
  assertObservedFieldShape(payload.followersCount, 'followersCount');
  assertObservedFieldShape(payload.accountType, 'accountType');
  assertObservedFieldShape(payload.categories, 'categories');
  assertObservedFieldShape(payload.languages, 'languages');

  const observationInput: ProfileObservationInput = {
    id: requireText(payload.observationId, 'Observation ID'),
    profileId: requireText(payload.profileId, 'Observation profile ID'),
    platform: SocialPlatform.create(requireText(payload.platform, 'Observation platform')),
    observedAt: requireText(payload.observedAt, 'Observation observedAt'),
    source: requireText(payload.source, 'Observation source'),
    provenance: payload.provenance as ObservationProvenance,
    location: payload.location as ObservedField<string>,
    followersCount: payload.followersCount as ObservedField<number>,
    accountType: payload.accountType as ObservedField<AccountType>,
    categories: payload.categories as ObservedField<readonly string[]>,
    languages: payload.languages as ObservedField<readonly string[]>,
  };
  const observation = ProfileObservation.create(observationInput);

  if (
    !observation.platform.equals(identity.platform) ||
    !sameTimestamp(observation.observedAt, occurredAt)
  ) {
    throw new InvalidProfileEventError(
      'Profile observation payload does not match its event envelope.',
    );
  }
}

function validateReviewPayload(payload: Record<string, unknown>, occurredAt: unknown): void {
  assertKeys(
    payload,
    ['decisionId', 'profileId', 'decision', 'reasonCode', 'decidedBy', 'decidedAt', 'provenance'],
    ['note'],
    'Review decision payload',
  );

  const decision = ReviewDecision.create({
    id: requireText(payload.decisionId, 'Review decision ID'),
    profileId: requireText(payload.profileId, 'Review profile ID'),
    decision: payload.decision as ReviewDecisionType,
    reasonCode: payload.reasonCode as ReviewReasonCode,
    ...(payload.note === undefined ? {} : { note: requireText(payload.note, 'Review note', 1000) }),
    decidedBy: requireText(payload.decidedBy, 'Review author', 100),
    decidedAt: requireText(payload.decidedAt, 'Review decidedAt'),
    provenance: payload.provenance as ReviewDecisionProvenance,
  });

  if (!sameTimestamp(decision.decidedAt, occurredAt)) {
    throw new InvalidProfileEventError('Review decision time does not match its event envelope.');
  }
}

type ContactEventType =
  | 'contact.request-pending'
  | 'contact.request-cancelled'
  | 'contact.connection-established'
  | 'contact.conversation-started';

function validateContactPayload(
  payload: Record<string, unknown>,
  type: ContactEventType,
  occurredAt: unknown,
): void {
  const timestampKey =
    type === 'contact.request-pending'
      ? 'requestedAt'
      : type === 'contact.request-cancelled'
        ? 'cancelledAt'
        : type === 'contact.connection-established'
          ? 'connectedAt'
          : 'conversationStartedAt';
  const authorKey = type === 'contact.request-pending' ? 'initiatedBy' : 'recordedBy';
  assertKeys(
    payload,
    ['interactionId', 'profileId', 'interactionType', timestampKey, authorKey],
    [],
    'Contact interaction payload',
  );
  assertText(payload.interactionId, 'Interaction ID', 200);
  assertText(payload.profileId, 'Contact profile ID', 200);

  if (!isContactInteractionType(payload.interactionType)) {
    throw new InvalidProfileEventError('Contact interaction type is not supported.');
  }

  if (
    (type === 'contact.request-pending' || type === 'contact.request-cancelled') &&
    payload.interactionType !== ContactInteractionType.OutboundRequest
  ) {
    throw new InvalidProfileEventError('Only an outbound request can be pending or cancelled.');
  }

  assertText(payload[authorKey], 'Contact interaction author', 100);

  if (!sameTimestamp(payload[timestampKey], occurredAt)) {
    throw new InvalidProfileEventError(
      'Contact interaction time does not match its event envelope.',
    );
  }
}

function assertObservedFieldShape(value: unknown, label: string): void {
  const field = requireRecord(value, `Observation field "${label}"`);

  if (!isObservationFieldAvailability(field.availability)) {
    throw new InvalidProfileEventError(`Observation field "${label}" has an invalid availability.`);
  }

  assertKeys(
    field,
    field.availability === 'available' ? ['availability', 'value'] : ['availability'],
    [],
    `Observation field "${label}"`,
  );
}

function assertIdentity(value: unknown): asserts value is ProfileIdentity {
  if (!(value instanceof ProfileIdentity) || !(value.platform instanceof SocialPlatform)) {
    throw new InvalidProfileEventError('Event identity is invalid.');
  }

  try {
    const platform = SocialPlatform.create(value.platform.value);
    const reconstructed =
      value.kind === 'external-id'
        ? ProfileIdentity.create(platform, { externalId: value.identifier })
        : value.kind === 'canonical-url'
          ? ProfileIdentity.create(platform, { canonicalUrl: value.identifier })
          : undefined;

    if (reconstructed === undefined || !reconstructed.equals(value)) {
      throw new InvalidProfileEventError('Event identity is invalid.');
    }
  } catch {
    throw new InvalidProfileEventError('Event identity is invalid.');
  }
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  ) {
    throw new InvalidProfileEventError(`${label} must be a plain object.`);
  }

  return value as Record<string, unknown>;
}

function assertKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): void {
  const allowed = new Set([...required, ...optional]);
  const keys = Reflect.ownKeys(value);

  if (
    keys.some((key) => typeof key !== 'string' || !allowed.has(key)) ||
    required.some((key) => !Object.hasOwn(value, key))
  ) {
    throw new InvalidProfileEventError(`${label} has an invalid structure.`);
  }
}

function requireText(value: unknown, label: string, maxLength = 500): string {
  const normalized = normalizeRequiredText(value as string, maxLength);

  if (normalized === undefined) {
    throw new InvalidProfileEventError(`${label} is invalid.`);
  }

  return normalized;
}

function assertText(value: unknown, label: string, maxLength: number): void {
  requireText(value, label, maxLength);
}

function assertTimestamp(value: unknown, label: string): void {
  if (normalizeIsoTimestamp(value as string) === undefined) {
    throw new InvalidProfileEventError(`${label} is invalid.`);
  }
}

function sameTimestamp(left: unknown, right: unknown): boolean {
  const normalizedLeft = normalizeIsoTimestamp(left as string);
  const normalizedRight = normalizeIsoTimestamp(right as string);
  return normalizedLeft !== undefined && normalizedLeft === normalizedRight;
}

export interface LegacyProfileEventInput {
  readonly identity: ProfileIdentity;
  readonly idempotencyKey: string;
  readonly type: string;
  readonly occurredAt: string;
  readonly statusAfter?: ProfileStatus;
}

/** @deprecated Use explicit typed event input types. Kept as an alias for the legacy adapter bridge. */
export type ProfileEventInput = LegacyProfileEventInput;

export interface ProfileRegisteredEventInput {
  readonly identity: ProfileIdentity;
  readonly idempotencyKey: string;
  readonly profileId: string;
  readonly occurredAt: string;
}

export interface ProfileAliasRecordedEventInput {
  readonly identity: ProfileIdentity;
  readonly idempotencyKey: string;
  readonly profileId: string;
  readonly alias: ProfileAlias;
}

export interface ProfileAssociationConfirmedEventInput {
  readonly identity: ProfileIdentity;
  readonly idempotencyKey: string;
  readonly association: ProfileAssociation;
}

export interface ProfileObservationRecordedEventInput {
  readonly identity: ProfileIdentity;
  readonly idempotencyKey: string;
  readonly observation: ProfileObservation;
}

export interface ReviewDecisionRecordedEventInput {
  readonly identity: ProfileIdentity;
  readonly idempotencyKey: string;
  readonly decision: ReviewDecision;
}

export interface ContactInteractionEventInput {
  readonly identity: ProfileIdentity;
  readonly idempotencyKey: string;
  readonly interaction: ContactInteraction;
}

interface NormalizedEnvelope {
  readonly identity: ProfileIdentity;
  readonly idempotencyKey: string;
  readonly occurredAt: string;
}

export function createProfileRegisteredEvent(
  input: ProfileRegisteredEventInput,
): ProfileRegisteredEvent {
  const profileId = normalizeRequiredText(input.profileId, 200);

  if (profileId === undefined) {
    throw new InvalidProfileEventError('Profile registration event requires a valid profile ID.');
  }

  const envelope = createEnvelope(input.identity, input.idempotencyKey, input.occurredAt);

  return Object.freeze({
    ...envelope,
    type: 'profile.registered',
    payload: Object.freeze({ profileId }),
  });
}

export function createProfileAliasRecordedEvent(
  input: ProfileAliasRecordedEventInput,
): ProfileAliasRecordedEvent {
  const profileId = normalizeRequiredText(input.profileId, 200);

  if (profileId === undefined) {
    throw new InvalidProfileEventError('Profile alias event requires a valid profile ID.');
  }

  if (!(input.alias instanceof ProfileAlias)) {
    throw new InvalidProfileEventError('Profile alias event requires a valid ProfileAlias.');
  }

  const envelope = createEnvelope(input.identity, input.idempotencyKey, input.alias.recordedAt);

  if (!input.alias.platform.equals(envelope.identity.platform)) {
    throw new InvalidProfileEventError(
      'Profile alias event platform must match the event identity platform.',
    );
  }

  return Object.freeze({
    ...envelope,
    type: 'profile.alias-recorded',
    payload: Object.freeze({
      profileId,
      platform: input.alias.platform.value,
      aliasType: input.alias.type,
      aliasValue: input.alias.value,
      source: input.alias.source,
      recordedAt: input.alias.recordedAt,
    }),
  });
}

export function createProfileAssociationConfirmedEvent(
  input: ProfileAssociationConfirmedEventInput,
): ProfileAssociationConfirmedEvent {
  if (!(input.association instanceof ProfileAssociation)) {
    throw new InvalidProfileEventError(
      'Profile association event requires a valid ProfileAssociation.',
    );
  }

  const { association } = input;
  const envelope = createEnvelope(input.identity, input.idempotencyKey, association.confirmedAt);

  if (!association.sourcePlatform.equals(envelope.identity.platform)) {
    throw new InvalidProfileEventError(
      'Profile association event identity must match the association source platform.',
    );
  }

  return Object.freeze({
    ...envelope,
    type: 'profile.association-confirmed',
    payload: Object.freeze({
      associationId: association.id,
      sourceProfileId: association.sourceProfileId,
      sourcePlatform: association.sourcePlatform.value,
      targetProfileId: association.targetProfileId,
      targetPlatform: association.targetPlatform.value,
      evidenceKind: association.evidenceKind,
      evidenceReference: association.evidenceReference,
      confirmedBy: association.confirmedBy,
      confirmedAt: association.confirmedAt,
    }),
  });
}

export function createProfileObservationRecordedEvent(
  input: ProfileObservationRecordedEventInput,
): ProfileObservationRecordedEvent {
  if (!(input.observation instanceof ProfileObservation)) {
    throw new InvalidProfileEventError(
      'Profile observation event requires a valid ProfileObservation.',
    );
  }

  const { observation } = input;
  const envelope = createEnvelope(input.identity, input.idempotencyKey, observation.observedAt);

  if (!observation.platform.equals(envelope.identity.platform)) {
    throw new InvalidProfileEventError(
      'Profile observation event platform must match the event identity platform.',
    );
  }

  return Object.freeze({
    ...envelope,
    type: 'profile.observation-recorded',
    payload: Object.freeze({
      observationId: observation.id,
      profileId: observation.profileId,
      platform: observation.platform.value,
      observedAt: observation.observedAt,
      source: observation.source,
      provenance: observation.provenance,
      location: copyObservedField(observation.location),
      followersCount: copyObservedField(observation.followersCount),
      accountType: copyObservedField(observation.accountType),
      categories: copyObservedField(observation.categories),
      languages: copyObservedField(observation.languages),
    }),
  });
}

export function createReviewDecisionRecordedEvent(
  input: ReviewDecisionRecordedEventInput,
): ReviewDecisionRecordedEvent {
  if (!(input.decision instanceof ReviewDecision)) {
    throw new InvalidProfileEventError('Review event requires a valid ReviewDecision.');
  }

  const { decision } = input;
  const envelope = createEnvelope(input.identity, input.idempotencyKey, decision.decidedAt);
  const payload: ReviewDecisionRecordedPayload = {
    decisionId: decision.id,
    profileId: decision.profileId,
    decision: decision.decision,
    reasonCode: decision.reasonCode,
    ...(decision.note === undefined ? {} : { note: decision.note }),
    decidedBy: decision.decidedBy,
    decidedAt: decision.decidedAt,
    provenance: decision.provenance,
  };

  return Object.freeze({
    ...envelope,
    type: 'review.decision-recorded',
    payload: Object.freeze(payload),
  });
}

export function createContactRequestPendingEvent(
  input: ContactInteractionEventInput,
): ContactRequestPendingEvent {
  const interaction = requireContactInteraction(input);
  const envelope = createInteractionEnvelope(input, interaction);

  if (
    interaction.status !== ContactInteractionStatus.RequestPending ||
    interaction.type !== ContactInteractionType.OutboundRequest
  ) {
    throw new InvalidProfileEventError(
      'contact.request-pending requires an outbound interaction in RequestPending status.',
    );
  }

  return Object.freeze({
    ...envelope,
    type: 'contact.request-pending',
    payload: Object.freeze({
      interactionId: interaction.id,
      profileId: interaction.profileId,
      interactionType: interaction.type,
      initiatedBy: interaction.initiatedBy,
      requestedAt: interaction.startedAt,
    }),
  });
}

export function createContactRequestCancelledEvent(
  input: ContactInteractionEventInput,
): ContactRequestCancelledEvent {
  const interaction = requireContactInteraction(input);
  const envelope = createInteractionEnvelope(input, interaction);

  if (interaction.status !== ContactInteractionStatus.RequestCancelled) {
    throw new InvalidProfileEventError(
      'contact.request-cancelled requires an interaction in RequestCancelled status.',
    );
  }

  const change = requireLastStatusChange(interaction);

  return Object.freeze({
    ...envelope,
    type: 'contact.request-cancelled',
    payload: Object.freeze({
      interactionId: interaction.id,
      profileId: interaction.profileId,
      interactionType: interaction.type,
      cancelledAt: change.occurredAt,
      recordedBy: change.recordedBy,
    }),
  });
}

export function createContactConnectionEstablishedEvent(
  input: ContactInteractionEventInput,
): ContactConnectionEstablishedEvent {
  const interaction = requireContactInteraction(input);
  const envelope = createInteractionEnvelope(input, interaction);

  if (interaction.status !== ContactInteractionStatus.ConnectionEstablished) {
    throw new InvalidProfileEventError(
      'contact.connection-established requires an interaction in ConnectionEstablished status.',
    );
  }

  const change = requireLastStatusChange(interaction);

  return Object.freeze({
    ...envelope,
    type: 'contact.connection-established',
    payload: Object.freeze({
      interactionId: interaction.id,
      profileId: interaction.profileId,
      interactionType: interaction.type,
      connectedAt: change.occurredAt,
      recordedBy: change.recordedBy,
    }),
  });
}

export function createContactConversationStartedEvent(
  input: ContactInteractionEventInput,
): ContactConversationStartedEvent {
  const interaction = requireContactInteraction(input);
  const envelope = createInteractionEnvelope(input, interaction);

  if (interaction.status !== ContactInteractionStatus.ConversationStarted) {
    throw new InvalidProfileEventError(
      'contact.conversation-started requires an interaction in ConversationStarted status.',
    );
  }

  const change = requireLastStatusChange(interaction);

  return Object.freeze({
    ...envelope,
    type: 'contact.conversation-started',
    payload: Object.freeze({
      interactionId: interaction.id,
      profileId: interaction.profileId,
      interactionType: interaction.type,
      conversationStartedAt: change.occurredAt,
      recordedBy: change.recordedBy,
    }),
  });
}

/**
 * Compatibility bridge for the existing SQLite adapter and its legacy projection tests.
 * New domain flows must use the typed factories above.
 */
export function createLegacyProfileEvent(input: LegacyProfileEventInput): LegacyProfileEvent {
  const legacyType = input.type.trim();

  if (!/^[a-z][a-z0-9.-]*$/.test(legacyType)) {
    throw new InvalidProfileEventError('Event type must be a lowercase dotted or hyphenated key.');
  }

  if (input.statusAfter !== undefined && !isProfileStatus(input.statusAfter)) {
    throw new InvalidProfileEventError('Event contains an unsupported profile status.');
  }

  const envelope = createEnvelope(input.identity, input.idempotencyKey, input.occurredAt);

  return Object.freeze({
    ...envelope,
    type: 'legacy.profile-event',
    payload: Object.freeze({ legacyType }),
    ...(input.statusAfter === undefined ? {} : { statusAfter: input.statusAfter }),
  });
}

export const ProfileEvent = {
  create: createLegacyProfileEvent,
  profileRegistered: createProfileRegisteredEvent,
  profileAliasRecorded: createProfileAliasRecordedEvent,
  profileAssociationConfirmed: createProfileAssociationConfirmedEvent,
  profileObservationRecorded: createProfileObservationRecordedEvent,
  reviewDecisionRecorded: createReviewDecisionRecordedEvent,
  contactRequestPending: createContactRequestPendingEvent,
  contactRequestCancelled: createContactRequestCancelledEvent,
  contactConnectionEstablished: createContactConnectionEstablishedEvent,
  contactConversationStarted: createContactConversationStartedEvent,
} as const;

function createEnvelope(
  identity: ProfileIdentity,
  idempotencyKey: string,
  occurredAt: string,
): NormalizedEnvelope {
  if (!(identity instanceof ProfileIdentity)) {
    throw new InvalidProfileEventError('Event identity must be a valid ProfileIdentity.');
  }

  const normalizedKey = normalizeRequiredText(idempotencyKey, 200);

  if (normalizedKey === undefined) {
    throw new InvalidProfileEventError(
      'Event idempotency key must contain 1 to 200 printable characters.',
    );
  }

  const normalizedTimestamp = normalizeIsoTimestamp(occurredAt);

  if (normalizedTimestamp === undefined) {
    throw new InvalidProfileEventError('Event timestamp must be a valid date and time.');
  }

  return {
    identity,
    idempotencyKey: normalizedKey,
    occurredAt: normalizedTimestamp,
  };
}

function requireContactInteraction(input: ContactInteractionEventInput): ContactInteraction {
  if (!(input.interaction instanceof ContactInteraction)) {
    throw new InvalidProfileEventError(
      'Contact interaction event requires a valid ContactInteraction.',
    );
  }

  return input.interaction;
}

function createInteractionEnvelope(
  input: ContactInteractionEventInput,
  interaction: ContactInteraction,
): NormalizedEnvelope {
  return createEnvelope(input.identity, input.idempotencyKey, interaction.updatedAt);
}

function requireLastStatusChange(interaction: ContactInteraction): ContactInteractionStatusChange {
  const change = interaction.history.at(-1);

  if (change === undefined) {
    throw new InvalidProfileEventError(
      'Contact interaction event requires at least one status history entry.',
    );
  }

  return change;
}

function copyObservedField<T>(field: ObservedField<T>): ObservedField<T> {
  return field.availability === 'available'
    ? { availability: 'available', value: field.value }
    : { availability: field.availability };
}
