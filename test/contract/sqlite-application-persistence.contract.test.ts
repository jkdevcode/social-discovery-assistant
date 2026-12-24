import { registerApplicationPersistenceContracts } from './application-persistence.contract.js';
import { ContactInteractionStatus } from '../../src/domain/enums/contact-interaction-status.js';
import { ContactInteractionType } from '../../src/domain/enums/contact-interaction-type.js';
import { ProfileStatus } from '../../src/domain/enums/profile-status.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { SqliteUnitOfWork } from '../../src/infrastructure/persistence/sqlite/sqlite-unit-of-work.js';
import { createSqliteTestContext } from '../helpers/sqlite-test-context.js';

registerApplicationPersistenceContracts(() => {
  const context = createSqliteTestContext();
  const unitOfWork = new SqliteUnitOfWork(context.database);

  return {
    unitOfWork,
    isTransactionActive: () => context.database.inTransaction,
    seedProfile: (snapshot) => {
      context.database
        .prepare(
          `INSERT INTO profiles
             (
               profile_id,
               current_status,
               first_seen_at,
               last_event_at,
               review_status,
               review_history_state,
               existence_status
             )
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          snapshot.profile.id,
          snapshot.profile.status,
          snapshot.profile.firstSeenAt,
          snapshot.profile.lastEventAt,
          snapshot.profile.reviewStatus,
          snapshot.reviewHistory.kind,
          snapshot.profile.existenceStatus,
        );
      context.database
        .prepare(
          `INSERT INTO profile_identities
             (profile_id, platform, identity_kind, identifier, is_primary)
           VALUES (?, ?, ?, ?, 1)`,
        )
        .run(
          snapshot.profile.id,
          snapshot.profile.identity.platform.value,
          snapshot.profile.identity.kind,
          snapshot.profile.identity.identifier,
        );

      for (const [index, alias] of snapshot.profile.aliases.entries()) {
        context.database
          .prepare(
            `INSERT INTO profile_aliases
               (alias_id, profile_id, alias_platform, alias_type, alias, source, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            `contract-alias-${snapshot.profile.id}-${String(index + 1)}`,
            snapshot.profile.id,
            alias.platform.value,
            alias.type,
            alias.value,
            alias.source,
            alias.recordedAt,
          );
      }

      const decisions =
        snapshot.reviewHistory.kind === 'complete'
          ? snapshot.profile.review.history
          : snapshot.reviewHistory.kind === 'incomplete'
            ? snapshot.reviewHistory.availableDecisions
            : [];
      const insertDecision = context.database.prepare(
        `INSERT INTO review_decisions
           (
             decision_id,
             profile_id,
             decision,
             reason_code,
             note,
             decided_by,
             decided_at,
             provenance,
             decision_order
           )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const [index, decision] of decisions.entries()) {
        insertDecision.run(
          decision.id,
          decision.profileId,
          decision.decision,
          decision.reasonCode,
          decision.note ?? null,
          decision.decidedBy,
          decision.decidedAt,
          decision.provenance,
          index + 1,
        );
      }
    },
    seedUnrestorableContactInteraction: (profileId, interactionId) => {
      const exists = context.database
        .prepare<[string], { readonly profileId: string }>(
          'SELECT profile_id AS profileId FROM profiles WHERE profile_id = ?',
        )
        .get(profileId);
      if (exists === undefined) {
        const identity = {
          platform: 'contract-contact-platform',
          kind: 'external-id',
          identifier: `seed-${profileId}`,
        } as const;
        context.database
          .prepare(
            `INSERT INTO profiles
               (
                 profile_id,
                 current_status,
                 first_seen_at,
                 last_event_at,
                 review_status,
                 review_history_state,
                 existence_status
               )
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            profileId,
            ProfileStatus.Unreviewed,
            '2026-01-01T00:00:00.000Z',
            '2026-01-01T00:00:00.000Z',
            ReviewStatus.PendingReview,
            'projection-restored',
            'active',
          );
        context.database
          .prepare(
            `INSERT INTO profile_identities
               (profile_id, platform, identity_kind, identifier, is_primary)
             VALUES (?, ?, ?, ?, 1)`,
          )
          .run(profileId, identity.platform, identity.kind, identity.identifier);
      }

      context.database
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
          interactionId,
          profileId,
          ContactInteractionType.ManualConnection,
          ContactInteractionStatus.ConnectionEstablished,
          'contract-operator',
          '2026-06-01T12:00:00.000Z',
          '2026-06-01T12:00:00.000Z',
        );
    },
    dispose: context.dispose,
  };
});
