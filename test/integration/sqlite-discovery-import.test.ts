import { describe, expect, it } from 'vitest';
import { ImportDiscoveredProfile } from '../../src/application/use-cases/import-discovered-profile.js';
import { SimulatedDiscoveryAdapter } from '../../src/infrastructure/discovery/simulated-discovery-adapter.js';
import { SqliteUnitOfWork } from '../../src/infrastructure/persistence/sqlite/sqlite-unit-of-work.js';
import { createSqliteTestContext } from '../helpers/sqlite-test-context.js';

describe('SQLite discovery import', () => {
  it('keeps reused cross-platform source IDs separate and deduplicates retries and other sources', () => {
    const context = createSqliteTestContext();

    try {
      const importer = new ImportDiscoveredProfile(new SqliteUnitOfWork(context.database));
      const facebookFixture = new SimulatedDiscoveryAdapter().discover()[0];

      if (facebookFixture === undefined) {
        throw new Error('The simulated fixture is missing.');
      }

      const facebook = importer.execute(facebookFixture);
      const instagram = importer.execute({
        ...facebookFixture,
        platform: 'instagram',
        identity: { kind: 'external-id', value: 'sqlite-instagram-stable-account' },
        username: 'sqlite_instagram_account',
      });

      expect(facebook.identityResolution).toBe('created');
      expect(instagram.identityResolution).toBe('created');
      expect(facebook.profile.profile.id).not.toBe(instagram.profile.profile.id);
      expect(facebook.profile.profile.identity.platform.value).toBe('facebook');
      expect(instagram.profile.profile.identity.platform.value).toBe('instagram');

      const retry = importer.execute(facebookFixture);
      expect(retry.change).toBe('unchanged');
      expect(retry.profile.profile.id).toBe(facebook.profile.profile.id);
      expect(countRows(context.database, 'profiles')).toBe(2);
      expect(countRows(context.database, 'profile_events')).toBe(6);

      const sameIdentityFromAnotherSource = importer.execute({
        ...facebookFixture,
        source: 'sqlite-alternate-source',
        sourceRecordId: 'facebook-account-from-another-source',
        username: 'sqlite_facebook_account_alt',
      });
      expect(sameIdentityFromAnotherSource.identityResolution).toBe('existing');
      expect(sameIdentityFromAnotherSource.profile.profile.id).toBe(facebook.profile.profile.id);
      expect(countRows(context.database, 'profiles')).toBe(2);
      expect(countRows(context.database, 'profile_events')).toBe(8);
    } finally {
      context.dispose();
    }
  });
});

function countRows(database: { prepare(sql: string): { get(): unknown } }, table: string): number {
  const row = database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as
    { readonly count: number } | undefined;
  return row?.count ?? 0;
}
