import type Database from 'better-sqlite3';
import type { ContactInteractionRepository } from '../../../application/ports/contact-interaction-repository.js';
import { ContactInteraction } from '../../../domain/entities/contact-interaction.js';
import {
  ContactInteractionStatus,
  type ContactInteractionStatus as ContactInteractionStatusValue,
} from '../../../domain/enums/contact-interaction-status.js';
import {
  isContactInteractionType,
  type ContactInteractionType,
} from '../../../domain/enums/contact-interaction-type.js';
import { DomainError } from '../../../domain/errors/domain-error.js';
import { normalizeIsoTimestamp } from '../../../domain/validation/domain-validation.js';
import {
  ProfileIdentity,
  type ProfileIdentityKind,
} from '../../../domain/value-objects/profile-identity.js';
import { SocialPlatform } from '../../../domain/value-objects/social-platform.js';
import { PersistenceError } from '../../errors/persistence-error.js';
import { assertSqliteTransaction, SqliteTransactionScope } from './sqlite-transaction.js';

interface InteractionRow {
  readonly interactionId: string;
  readonly profileId: string;
  readonly interactionType: string;
  readonly currentStatus: string;
  readonly initiatedBy: string;
  readonly startedAt: string;
  readonly updatedAt: string;
}

interface InteractionHistoryRow {
  readonly historyOrder: number;
  readonly status: string;
  readonly occurredAt: string;
  readonly recordedBy: string;
}

interface InteractionIdRow {
  readonly interactionId: string;
}

interface EventSchemaColumn {
  readonly name: string;
}

interface ContactEventRow {
  readonly eventId: string;
  readonly profileId: string;
  readonly eventType: string;
  readonly occurredAt: string;
  readonly eventSchemaVersion: number;
  readonly payloadJson: string | null;
  readonly eventPlatform: string | null;
  readonly eventIdentityKind: string | null;
  readonly eventIdentifier: string | null;
}

interface ContactEventFact {
  readonly eventId: string;
  readonly profileId: string;
  readonly interactionId: string;
  readonly interactionType: ContactInteractionType;
  readonly status: ContactInteractionStatusValue;
  readonly occurredAt: string;
  readonly recordedBy: string;
}

export class SqliteContactInteractionRepository implements ContactInteractionRepository {
  private readonly eventIdentityColumns: boolean;

  public constructor(
    private readonly database: Database.Database,
    private readonly transactionScope: SqliteTransactionScope,
  ) {
    const columns = this.database
      .prepare<[], EventSchemaColumn>('PRAGMA table_info(profile_events)')
      .all();
    const names = new Set(columns.map((column) => column.name));
    const identityColumnNames = ['event_platform', 'event_identity_kind', 'event_identifier'];
    const hasAnyIdentityColumn = identityColumnNames.some((name) => names.has(name));
    const hasAllIdentityColumns = identityColumnNames.every((name) => names.has(name));

    if (hasAnyIdentityColumn && !hasAllIdentityColumns) {
      throw new PersistenceError('Profile event identity columns are only partially installed.');
    }

    this.eventIdentityColumns = hasAllIdentityColumns;
  }

  public findById(interactionId: string): ContactInteraction | undefined {
    assertSqliteTransaction(this.database, this.transactionScope);

    try {
      const materialized = this.readInteraction(interactionId);

      if (materialized !== undefined) {
        this.readEventInteractions(
          materialized.profileId,
          new Map([[materialized.id, materialized]]),
        );
        return materialized;
      }

      return this.readEventInteractions().find((interaction) => interaction.id === interactionId);
    } catch (error) {
      throw this.toPersistenceError('Unable to restore contact interaction.', error);
    }
  }

  public findByProfileId(profileId: string): readonly ContactInteraction[] {
    assertSqliteTransaction(this.database, this.transactionScope);

    try {
      const rows = this.database
        .prepare<[string], InteractionIdRow>(
          `SELECT interaction_id AS interactionId
           FROM contact_interactions
           WHERE profile_id = ?
           ORDER BY started_at, interaction_id`,
        )
        .all(profileId);
      const materialized = rows.map((row) => {
        const interaction = this.readInteraction(row.interactionId);

        if (interaction === undefined) {
          throw new PersistenceError(
            'A contact interaction disappeared during a transaction-scoped read.',
          );
        }

        return interaction;
      });
      const restored = [...materialized];
      const materializedById = new Map(
        materialized.map((interaction) => [interaction.id, interaction]),
      );

      for (const eventInteraction of this.readEventInteractions(profileId, materializedById)) {
        restored.push(eventInteraction);
      }

      restored.sort(
        (left, right) =>
          left.startedAt.localeCompare(right.startedAt) || left.id.localeCompare(right.id),
      );
      return Object.freeze(restored);
    } catch (error) {
      throw this.toPersistenceError(
        'Unable to restore all contact interactions for the profile.',
        error,
      );
    }
  }

  public insert(interaction: ContactInteraction): 'inserted' | 'already-present' | 'conflict' {
    assertSqliteTransaction(this.database, this.transactionScope);

    try {
      const validated = this.validateInteraction(interaction);
      const existing = this.readInteraction(validated.id);

      if (existing !== undefined) {
        return sameInteraction(existing, validated) ? 'already-present' : 'conflict';
      }

      const eventOnly = this.readEventInteractions().find(
        (restored) => restored.id === validated.id,
      );

      if (eventOnly !== undefined && !sameInteraction(eventOnly, validated)) {
        return 'conflict';
      }

      this.insertMaterialization(validated);
      return 'inserted';
    } catch (error) {
      throw this.toPersistenceError('Unable to insert contact interaction.', error);
    }
  }

  public saveTransition(
    expected: ContactInteraction,
    next: ContactInteraction,
  ): 'updated' | 'conflict' {
    assertSqliteTransaction(this.database, this.transactionScope);

    try {
      const previous = this.validateInteraction(expected);
      const transition = this.validateInteraction(next);

      if (!isSingleTransition(previous, transition)) {
        return 'conflict';
      }

      const persisted = this.readInteraction(previous.id);

      if (persisted !== undefined && !sameInteraction(persisted, previous)) {
        return 'conflict';
      }

      if (persisted === undefined) {
        const eventOnly = this.readEventInteractions().find(
          (restored) => restored.id === previous.id,
        );

        if (eventOnly === undefined) {
          return 'conflict';
        }

        if (!sameInteraction(eventOnly, previous) && !sameInteraction(eventOnly, transition)) {
          return 'conflict';
        }

        // The event history may be the expected state or the exact next state
        // already appended in this UoW. In either case the validated stream
        // proves the expected prefix; materialization and its CAS transition
        // are grouped under one savepoint.
        return this.materializeAndApplyTransition(previous, transition);
      }

      this.readEventInteractions(
        persisted.profileId,
        new Map([[persisted.id, persisted]]),
        transition,
      );

      return this.applyTransition(previous, transition);
    } catch (error) {
      throw this.toPersistenceError('Unable to save contact interaction transition.', error);
    }
  }

  private applyTransition(
    previous: ContactInteraction,
    transition: ContactInteraction,
  ): 'updated' | 'conflict' {
    const lastChange = transition.history.at(-1);

    if (lastChange === undefined) {
      throw new PersistenceError('Contact interaction transition has no history tail.');
    }

    const update = this.database
      .prepare(
        `UPDATE contact_interactions
           SET current_status = ?, updated_at = ?
           WHERE interaction_id = ?
             AND profile_id = ?
             AND interaction_type = ?
             AND current_status = ?
             AND initiated_by = ?
             AND started_at = ?
             AND updated_at = ?`,
      )
      .run(
        transition.status,
        transition.updatedAt,
        previous.id,
        previous.profileId,
        previous.type,
        previous.status,
        previous.initiatedBy,
        previous.startedAt,
        previous.updatedAt,
      );

    if (update.changes !== 1) {
      return 'conflict';
    }

    this.database
      .prepare(
        `INSERT INTO contact_interaction_history
             (interaction_id, history_order, status, occurred_at, recorded_by)
           VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        transition.id,
        previous.history.length + 1,
        lastChange.status,
        lastChange.occurredAt,
        lastChange.recordedBy,
      );

    return 'updated';
  }

  private materializeAndApplyTransition(
    previous: ContactInteraction,
    transition: ContactInteraction,
  ): 'updated' | 'conflict' {
    const savepoint = 'contact_interaction_materialization';
    this.database.exec(`SAVEPOINT ${savepoint}`);

    try {
      this.insertMaterialization(previous);
      const result = this.applyTransition(previous, transition);

      if (result === 'conflict') {
        this.database.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      }

      this.database.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      try {
        this.database.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      } finally {
        this.database.exec(`RELEASE SAVEPOINT ${savepoint}`);
      }

      throw error;
    }
  }

  private readInteraction(interactionId: string): ContactInteraction | undefined {
    const row = this.database
      .prepare<[string], InteractionRow>(
        `SELECT
           interaction_id AS interactionId,
           profile_id AS profileId,
           interaction_type AS interactionType,
           current_status AS currentStatus,
           initiated_by AS initiatedBy,
           started_at AS startedAt,
           updated_at AS updatedAt
         FROM contact_interactions
         WHERE interaction_id = ?`,
      )
      .get(interactionId);

    if (row === undefined) {
      return undefined;
    }

    const history = this.database
      .prepare<[string], InteractionHistoryRow>(
        `SELECT
           history_order AS historyOrder,
           status,
           occurred_at AS occurredAt,
           recorded_by AS recordedBy
         FROM contact_interaction_history
         WHERE interaction_id = ?
         ORDER BY history_order`,
      )
      .all(row.interactionId);

    if (history.length === 0 || !hasContiguousHistory(history)) {
      throw new PersistenceError('Persisted contact interaction history is missing or has a gap.');
    }

    let interaction: ContactInteraction;

    try {
      interaction = ContactInteraction.restore({
        id: row.interactionId,
        profileId: row.profileId,
        type: row.interactionType as ContactInteractionType,
        initiatedBy: row.initiatedBy,
        history: history.map((change) => ({
          status: change.status as ContactInteractionStatus,
          occurredAt: change.occurredAt,
          recordedBy: change.recordedBy,
        })),
      });
    } catch (error) {
      throw new PersistenceError('Persisted contact interaction history is invalid.', {
        cause: error,
      });
    }

    if (
      interaction.status !== row.currentStatus ||
      interaction.startedAt !== row.startedAt ||
      interaction.updatedAt !== row.updatedAt
    ) {
      throw new PersistenceError(
        'Contact interaction projection does not match its persisted history.',
      );
    }

    return interaction;
  }

  private readEventInteractions(
    profileId?: string,
    materializedInteractions: ReadonlyMap<string, ContactInteraction> = new Map(),
    allowedTransition?: ContactInteraction,
  ): readonly ContactInteraction[] {
    const eventIdentitySelection = this.eventIdentityColumns
      ? `event.event_platform AS eventPlatform,
         event.event_identity_kind AS eventIdentityKind,
         event.event_identifier AS eventIdentifier`
      : `NULL AS eventPlatform,
         NULL AS eventIdentityKind,
         NULL AS eventIdentifier`;
    const selectEvents = `SELECT
       event.event_id AS eventId,
       event.profile_id AS profileId,
       event.event_type AS eventType,
       event.occurred_at AS occurredAt,
       event.event_schema_version AS eventSchemaVersion,
       event.payload_json AS payloadJson,
       ${eventIdentitySelection}
     FROM profile_events AS event
     WHERE event.event_type IN (
       'contact.request-pending',
       'contact.request-cancelled',
       'contact.connection-established',
       'contact.conversation-started'
     )`;
    let rows: readonly ContactEventRow[];

    try {
      rows =
        profileId === undefined
          ? this.database
              .prepare<[], ContactEventRow>(
                `${selectEvents}
                 ORDER BY event.occurred_at, event.event_id`,
              )
              .all()
          : this.database
              .prepare<[string], ContactEventRow>(
                `${selectEvents}
                 AND event.profile_id = ?
                 ORDER BY event.occurred_at, event.event_id`,
              )
              .all(profileId);
    } catch (error) {
      throw new PersistenceError('Unable to read typed contact interaction events.', {
        cause: error,
      });
    }

    const eventsByInteractionId = new Map<string, ContactEventFact[]>();
    const matchedMaterializedHistory = new Map<string, Set<number>>();
    let matchedAllowedTransition = false;

    for (const row of rows) {
      const fact = this.restoreContactEventFact(row);
      const materialized =
        materializedInteractions.get(fact.interactionId) ??
        this.readInteraction(fact.interactionId);

      if (materialized !== undefined) {
        const historyIndex = this.findEventHistoryIndex(fact, materialized);

        if (historyIndex < 0) {
          const allowedChange = allowedTransition?.history.at(-1);
          const isAllowedTransitionEvent =
            allowedTransition !== undefined &&
            allowedTransition.id === materialized.id &&
            allowedTransition.profileId === materialized.profileId &&
            allowedTransition.type === materialized.type &&
            allowedChange !== undefined &&
            fact.interactionId === allowedTransition.id &&
            fact.profileId === allowedTransition.profileId &&
            fact.interactionType === allowedTransition.type &&
            fact.status === allowedChange.status &&
            fact.occurredAt === allowedChange.occurredAt &&
            fact.recordedBy === allowedChange.recordedBy;

          if (!isAllowedTransitionEvent || matchedAllowedTransition) {
            throw new PersistenceError(
              'Typed contact event does not match the materialized interaction history or its pending transition.',
            );
          }

          matchedAllowedTransition = true;
          continue;
        }

        const matchedIndexes = matchedMaterializedHistory.get(fact.interactionId) ?? new Set();

        if (matchedIndexes.has(historyIndex)) {
          throw new PersistenceError(
            'Multiple typed contact events claim the same materialized history transition.',
          );
        }

        matchedIndexes.add(historyIndex);
        matchedMaterializedHistory.set(fact.interactionId, matchedIndexes);
        continue;
      }

      const events = eventsByInteractionId.get(fact.interactionId) ?? [];
      events.push(fact);
      eventsByInteractionId.set(fact.interactionId, events);
    }

    const interactions: ContactInteraction[] = [];

    for (const events of eventsByInteractionId.values()) {
      const first = events[0];

      if (first === undefined) {
        continue;
      }

      if (
        events.some(
          (event) =>
            event.profileId !== first.profileId || event.interactionType !== first.interactionType,
        )
      ) {
        throw new PersistenceError(
          'Typed contact events disagree about an interaction profile or type.',
        );
      }

      const ordered = [...events].sort(
        (left, right) =>
          left.occurredAt.localeCompare(right.occurredAt) ||
          contactEventStatusOrder(left.status) - contactEventStatusOrder(right.status) ||
          left.eventId.localeCompare(right.eventId),
      );

      try {
        interactions.push(
          ContactInteraction.restore({
            id: first.interactionId,
            profileId: first.profileId,
            type: first.interactionType,
            initiatedBy: ordered[0]?.recordedBy ?? '',
            history: ordered.map((event) => ({
              status: event.status,
              occurredAt: event.occurredAt,
              recordedBy: event.recordedBy,
            })),
          }),
        );
      } catch (error) {
        throw new PersistenceError(
          'Typed contact event history is incomplete or contains an invalid transition.',
          { cause: error },
        );
      }
    }

    return interactions;
  }

  private findEventHistoryIndex(fact: ContactEventFact, interaction: ContactInteraction): number {
    if (fact.profileId !== interaction.profileId || fact.interactionType !== interaction.type) {
      throw new PersistenceError(
        'Typed contact event profile or type does not match its materialized interaction.',
      );
    }

    const historyIndex = interaction.history.findIndex((change) =>
      sameHistoryEntry(change, {
        status: fact.status,
        occurredAt: fact.occurredAt,
        recordedBy: fact.recordedBy,
      }),
    );

    return historyIndex;
  }

  private restoreContactEventFact(row: ContactEventRow): ContactEventFact {
    if (row.eventSchemaVersion !== 1 || row.payloadJson === null) {
      throw new PersistenceError(
        'A typed contact event has an unavailable or unsupported payload schema.',
      );
    }

    let payload: unknown;

    try {
      payload = JSON.parse(row.payloadJson) as unknown;
    } catch (error) {
      throw new PersistenceError('A typed contact event payload is not valid JSON.', {
        cause: error,
      });
    }

    if (
      payload === null ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      (Object.getPrototypeOf(payload) !== Object.prototype &&
        Object.getPrototypeOf(payload) !== null)
    ) {
      throw new PersistenceError('A typed contact event payload is not an object.');
    }

    const record = payload as Record<string, unknown>;
    let expectedKeys: readonly string[];
    let timestampKey: string;
    let authorKey: string;
    let status: ContactInteractionStatusValue;

    switch (row.eventType) {
      case 'contact.request-pending':
        expectedKeys = [
          'interactionId',
          'profileId',
          'interactionType',
          'initiatedBy',
          'requestedAt',
        ];
        timestampKey = 'requestedAt';
        authorKey = 'initiatedBy';
        status = ContactInteractionStatus.RequestPending;
        break;
      case 'contact.request-cancelled':
        expectedKeys = [
          'interactionId',
          'profileId',
          'interactionType',
          'cancelledAt',
          'recordedBy',
        ];
        timestampKey = 'cancelledAt';
        authorKey = 'recordedBy';
        status = ContactInteractionStatus.RequestCancelled;
        break;
      case 'contact.connection-established':
        expectedKeys = [
          'interactionId',
          'profileId',
          'interactionType',
          'connectedAt',
          'recordedBy',
        ];
        timestampKey = 'connectedAt';
        authorKey = 'recordedBy';
        status = ContactInteractionStatus.ConnectionEstablished;
        break;
      case 'contact.conversation-started':
        expectedKeys = [
          'interactionId',
          'profileId',
          'interactionType',
          'conversationStartedAt',
          'recordedBy',
        ];
        timestampKey = 'conversationStartedAt';
        authorKey = 'recordedBy';
        status = ContactInteractionStatus.ConversationStarted;
        break;
      default:
        throw new PersistenceError('A contact event uses an unsupported event type.');
    }

    const interactionId = record.interactionId;
    const eventProfileId = record.profileId;
    const interactionType = record.interactionType;
    const rawOccurredAt = record[timestampKey];
    const recordedBy = record[authorKey];

    if (
      !hasExactKeys(record, expectedKeys) ||
      typeof interactionId !== 'string' ||
      typeof eventProfileId !== 'string' ||
      !isContactInteractionType(interactionType) ||
      typeof rawOccurredAt !== 'string' ||
      typeof recordedBy !== 'string' ||
      eventProfileId !== row.profileId
    ) {
      throw new PersistenceError('A typed contact event payload has an invalid shape.');
    }

    if (
      (status === ContactInteractionStatus.RequestPending ||
        status === ContactInteractionStatus.RequestCancelled) &&
      interactionType !== 'outbound-request'
    ) {
      throw new PersistenceError('A contact event type is incompatible with its interaction type.');
    }

    const occurredAt = normalizeIsoTimestamp(rawOccurredAt);
    const eventOccurredAt = normalizeIsoTimestamp(row.occurredAt);

    if (occurredAt === undefined || occurredAt !== eventOccurredAt) {
      throw new PersistenceError('A typed contact event time does not match its envelope.');
    }

    this.assertEventIdentityBelongsToProfile(row);

    return {
      eventId: row.eventId,
      profileId: row.profileId,
      interactionId,
      interactionType,
      status,
      occurredAt,
      recordedBy,
    };
  }

  private assertEventIdentityBelongsToProfile(row: ContactEventRow): void {
    const identityValues = [row.eventPlatform, row.eventIdentityKind, row.eventIdentifier];
    const hasAnyIdentity = identityValues.some((value) => value !== null);

    if (!hasAnyIdentity) {
      return;
    }

    if (identityValues.some((value) => value === null)) {
      throw new PersistenceError('A typed contact event has a partial envelope identity.');
    }

    try {
      const platform = SocialPlatform.create(row.eventPlatform as string);
      const identityKind = row.eventIdentityKind as ProfileIdentityKind;
      const identifier = row.eventIdentifier as string;
      const identity = ProfileIdentity.create(
        platform,
        identityKind === 'external-id'
          ? { externalId: identifier }
          : identityKind === 'canonical-url'
            ? { canonicalUrl: identifier }
            : {},
      );

      if (
        identity.platform.value !== row.eventPlatform ||
        identity.identifier !== row.eventIdentifier
      ) {
        throw new Error('The event identity is not canonical.');
      }

      const persisted = this.database
        .prepare<[string, string, string, string], { readonly found: number }>(
          `SELECT 1 AS found
           FROM profile_identities
           WHERE profile_id = ?
             AND platform = ?
             AND identity_kind = ?
             AND identifier = ?`,
        )
        .get(row.profileId, identity.platform.value, identity.kind, identity.identifier);

      if (persisted === undefined) {
        throw new Error('The event identity is not assigned to its profile.');
      }
    } catch (error) {
      throw new PersistenceError('A typed contact event has an invalid profile identity.', {
        cause: error,
      });
    }
  }

  private validateInteraction(interaction: ContactInteraction): ContactInteraction {
    if (!(interaction instanceof ContactInteraction)) {
      throw new PersistenceError('Contact interaction repository received an invalid entity.');
    }

    try {
      return ContactInteraction.restore({
        id: interaction.id,
        profileId: interaction.profileId,
        type: interaction.type,
        initiatedBy: interaction.initiatedBy,
        history: interaction.history,
      });
    } catch (error) {
      throw new PersistenceError('Contact interaction entity is not restorable.', {
        cause: error,
      });
    }
  }

  private insertHistory(interactionId: string, history: ContactInteraction['history']): void {
    const insert = this.database.prepare(
      `INSERT INTO contact_interaction_history
         (interaction_id, history_order, status, occurred_at, recorded_by)
       VALUES (?, ?, ?, ?, ?)`,
    );

    history.forEach((change, index) => {
      insert.run(interactionId, index + 1, change.status, change.occurredAt, change.recordedBy);
    });
  }

  private insertMaterialization(interaction: ContactInteraction): void {
    this.database
      .prepare(
        `INSERT INTO contact_interactions
           (
             interaction_id,
             profile_id,
             interaction_type,
             current_status,
             initiated_by,
             started_at,
             updated_at
           )
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        interaction.id,
        interaction.profileId,
        interaction.type,
        interaction.status,
        interaction.initiatedBy,
        interaction.startedAt,
        interaction.updatedAt,
      );

    this.insertHistory(interaction.id, interaction.history);
  }

  private toPersistenceError(message: string, error: unknown): Error {
    if (error instanceof PersistenceError || error instanceof DomainError) {
      return error instanceof PersistenceError
        ? error
        : new PersistenceError(message, { cause: error });
    }

    return new PersistenceError(message, { cause: error });
  }
}

function hasContiguousHistory(history: readonly InteractionHistoryRow[]): boolean {
  return history.every((change, index) => change.historyOrder === index + 1);
}

function isSingleTransition(previous: ContactInteraction, next: ContactInteraction): boolean {
  return (
    previous.id === next.id &&
    previous.profileId === next.profileId &&
    previous.type === next.type &&
    previous.initiatedBy === next.initiatedBy &&
    previous.startedAt === next.startedAt &&
    next.history.length === previous.history.length + 1 &&
    previous.history.every((change, index) => sameHistoryEntry(change, next.history[index])) &&
    next.history.at(-1)?.status === next.status &&
    next.updatedAt === next.history.at(-1)?.occurredAt
  );
}

function sameInteraction(left: ContactInteraction, right: ContactInteraction): boolean {
  return (
    left.id === right.id &&
    left.profileId === right.profileId &&
    left.type === right.type &&
    left.status === right.status &&
    left.initiatedBy === right.initiatedBy &&
    left.startedAt === right.startedAt &&
    left.updatedAt === right.updatedAt &&
    left.history.length === right.history.length &&
    left.history.every((change, index) => sameHistoryEntry(change, right.history[index]))
  );
}

function sameHistoryEntry(
  left: ContactInteraction['history'][number],
  right: ContactInteraction['history'][number] | undefined,
): boolean {
  return (
    right !== undefined &&
    left.status === right.status &&
    left.occurredAt === right.occurredAt &&
    left.recordedBy === right.recordedBy
  );
}

function hasExactKeys(record: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Reflect.ownKeys(record);
  const expectedKeys = new Set(expected);

  return (
    actual.length === expected.length &&
    actual.every((key) => typeof key === 'string' && expectedKeys.has(key)) &&
    expected.every((key) => Object.hasOwn(record, key))
  );
}

function contactEventStatusOrder(status: ContactInteractionStatusValue): number {
  switch (status) {
    case ContactInteractionStatus.RequestPending:
      return 0;
    case ContactInteractionStatus.RequestCancelled:
    case ContactInteractionStatus.ConnectionEstablished:
      return 1;
    case ContactInteractionStatus.ConversationStarted:
      return 2;
  }
}
