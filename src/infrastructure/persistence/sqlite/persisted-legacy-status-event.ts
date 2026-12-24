import { isProfileStatus, type ProfileStatus } from '../../../domain/enums/profile-status.js';
import { normalizeIsoTimestamp } from '../../../domain/validation/domain-validation.js';

const TYPED_PROFILE_EVENT_TYPES = new Set([
  'profile.registered',
  'profile.alias-recorded',
  'profile.association-confirmed',
  'profile.observation-recorded',
  'review.decision-recorded',
  'contact.request-pending',
  'contact.request-cancelled',
  'contact.connection-established',
  'contact.conversation-started',
]);

export interface PersistedStatusEventEnvelope {
  readonly eventId: string;
  readonly idempotencyKey: string;
  readonly eventType: string;
  readonly occurredAt: string;
  readonly statusAfter: string;
  readonly eventSchemaVersion: number;
  readonly payloadJson: string | null;
}

export interface PersistedLegacyStatusEvent extends PersistedStatusEventEnvelope {
  readonly occurredAt: string;
  readonly statusAfter: ProfileStatus;
}

/**
 * Recognizes only persisted envelopes that prove they came from the supported
 * legacy event shape. Other non-null status_after rows remain opaque evidence.
 */
export function restorePersistedLegacyStatusEvent(
  row: PersistedStatusEventEnvelope,
): PersistedLegacyStatusEvent | undefined {
  const occurredAt = normalizeIsoTimestamp(row.occurredAt);

  if (
    occurredAt === undefined ||
    occurredAt !== row.occurredAt ||
    !isProfileStatus(row.statusAfter) ||
    TYPED_PROFILE_EVENT_TYPES.has(row.eventType)
  ) {
    return undefined;
  }

  if (row.eventSchemaVersion === 0 && row.payloadJson === null) {
    return isLegacyEventType(row.eventType)
      ? { ...row, occurredAt, statusAfter: row.statusAfter }
      : undefined;
  }

  if (row.eventSchemaVersion !== 1 || row.payloadJson === null) {
    return undefined;
  }

  let payload: unknown;

  try {
    payload = JSON.parse(row.payloadJson) as unknown;
  } catch {
    return undefined;
  }

  if (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    (Object.getPrototypeOf(payload) !== Object.prototype && Object.getPrototypeOf(payload) !== null)
  ) {
    return undefined;
  }

  const record = payload as Record<string, unknown>;
  const keys = Reflect.ownKeys(record);
  const legacyType = record.legacyType;

  if (
    keys.length !== 1 ||
    keys[0] !== 'legacyType' ||
    typeof legacyType !== 'string' ||
    !isLegacyEventType(legacyType) ||
    (row.eventType !== 'legacy.profile-event' && row.eventType !== legacyType)
  ) {
    return undefined;
  }

  return { ...row, occurredAt, statusAfter: row.statusAfter };
}

function isLegacyEventType(value: string): boolean {
  return (
    value === 'legacy.profile-event' ||
    (value === value.trim() &&
      /^[a-z][a-z0-9.-]*$/.test(value) &&
      !TYPED_PROFILE_EVENT_TYPES.has(value))
  );
}
