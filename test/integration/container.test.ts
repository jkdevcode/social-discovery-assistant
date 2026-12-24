import { describe, expect, it } from 'vitest';
import { createContainer } from '../../src/bootstrap/container.js';
import { ReviewDecision } from '../../src/domain/entities/review-decision.js';
import { ContactInteractionType } from '../../src/domain/enums/contact-interaction-type.js';
import { ReviewReasonCode } from '../../src/domain/enums/review-reason-code.js';
import { ReviewStatus } from '../../src/domain/enums/review-status.js';
import { loadConfig } from '../../src/infrastructure/config/config.js';
import { createProfileEvent } from '../fixtures/profile-event-fixtures.js';

describe('application container', () => {
  it('wires SQLite persistence, migrations, and the doctor use case', () => {
    const container = createContainer(
      loadConfig({
        DATABASE_PATH: ':memory:',
        LOG_LEVEL: 'silent',
      }),
    );

    try {
      expect(container.migrations.migrateUp()).toBe(3);
      expect(container.migrations.getStatus()).toMatchObject({
        applied: 3,
        pending: 0,
        total: 3,
      });

      const event = createProfileEvent({
        idempotencyKey: 'container-event-01',
        occurredAt: '2026-06-01T12:00:00.000Z',
      });
      const result = container.profileEventStore.append(event);
      const report = container.doctor.execute();

      expect(result.inserted).toBe(true);
      expect(container.profileEventStore.findByIdentity(event.identity)?.id).toBe(result.profileId);
      expect(report.hasFailures).toBe(!process.versions.node.startsWith('26.'));
      expect(report.checks.at(-1)?.status).toBe('ok');

      const decision = ReviewDecision.create({
        id: 'container-approved-review',
        profileId: result.profileId,
        decision: ReviewStatus.Approved,
        reasonCode: ReviewReasonCode.Relevant,
        decidedBy: 'container-test-operator',
        decidedAt: '2026-06-02T12:00:00.000Z',
      });
      const reviewed = container.recordReviewDecision.execute(decision);
      expect(reviewed.profile.reviewStatus).toBe(ReviewStatus.Approved);

      const outbound = container.startOutboundRequest.execute({
        profileId: result.profileId,
        interactionId: 'container-outbound-request-01',
        initiatedBy: 'container-test-operator',
        occurredAt: '2026-06-03T12:00:00.000Z',
      });
      expect(outbound.profileId).toBe(result.profileId);

      const manualConnection = container.recordManualConnection.execute({
        profileId: result.profileId,
        interactionId: 'container-manual-connection-01',
        initiatedBy: 'container-test-operator',
        occurredAt: '2026-06-04T12:00:00.000Z',
      });
      expect(manualConnection.type).toBe(ContactInteractionType.ManualConnection);

      expect(
        container.database
          .prepare<[string], { readonly count: number }>(
            'SELECT COUNT(*) AS count FROM review_decisions WHERE profile_id = ?',
          )
          .get(result.profileId)?.count,
      ).toBe(1);
      expect(
        container.database
          .prepare<[string], { readonly count: number }>(
            'SELECT COUNT(*) AS count FROM contact_interactions WHERE profile_id = ?',
          )
          .get(result.profileId)?.count,
      ).toBe(2);
      expect(
        container.database
          .prepare<[string], { readonly count: number }>(
            'SELECT COUNT(*) AS count FROM profile_events WHERE profile_id = ?',
          )
          .get(result.profileId)?.count,
      ).toBe(4);
      expect(
        container.unitOfWork.execute((transaction) =>
          transaction.profiles.findById(result.profileId),
        ).kind,
      ).toBe('found');
    } finally {
      container.close();
    }
  });
});
