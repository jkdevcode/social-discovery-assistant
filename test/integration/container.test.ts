import { describe, expect, it } from 'vitest';
import { createContainer } from '../../src/bootstrap/container.js';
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
    } finally {
      container.close();
    }
  });
});
