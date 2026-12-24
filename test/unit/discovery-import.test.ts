import { describe, expect, it } from 'vitest';
import { ImportDiscoveredProfile } from '../../src/application/use-cases/import-discovered-profile.js';
import { RegisterManualProfile } from '../../src/application/use-cases/register-manual-profile.js';
import { SimulatedDiscoveryAdapter } from '../../src/infrastructure/discovery/simulated-discovery-adapter.js';
import { B4ApplicationPersistenceFake } from '../helpers/b4-application-persistence-fake.js';

describe('offline discovery and profile registration', () => {
  it('provides independent fictional Facebook, Instagram, and Threads identities', () => {
    const source = new SimulatedDiscoveryAdapter();
    const discovered = source.discover();

    expect(discovered.map((item) => item.platform)).toEqual(['facebook', 'instagram', 'threads']);
    expect(new Set(discovered.map((item) => item.identity.value)).size).toBe(3);
    expect(discovered.every((item) => item.source === 'simulated-mvp')).toBe(true);
  });

  it('imports observations and aliases, and treats an exact source retry idempotently', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const importer = new ImportDiscoveredProfile(persistence);
    const source = new SimulatedDiscoveryAdapter();
    const command = source.discover()[0];

    if (command === undefined) {
      throw new Error('The simulated fixture is missing.');
    }

    const first = importer.execute(command);
    const writesAfterFirstImport = { ...persistence.writes };
    const retry = importer.execute(command);

    expect(first.identityResolution).toBe('created');
    expect(first.change).toBe('created');
    expect(first.profile.profile.aliases.map((alias) => alias.value)).toEqual([
      'mvp_demo_facebook',
    ]);
    expect(retry.identityResolution).toBe('existing');
    expect(retry.change).toBe('unchanged');
    expect(retry.profile.profile.id).toBe(first.profile.profile.id);
    expect(persistence.writes).toEqual(writesAfterFirstImport);
    expect(persistence.committedEventTypes()).toHaveLength(3);
  });

  it('deduplicates only the same platform identity and never merges accounts across platforms', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const importer = new ImportDiscoveredProfile(persistence);
    const source = new SimulatedDiscoveryAdapter();
    const commands = source.discover();
    const imported = commands.map((command) => importer.execute(command));
    const duplicateFacebook = commands[0];

    if (duplicateFacebook === undefined) {
      throw new Error('The simulated Facebook fixture is missing.');
    }

    const sameFacebookIdentityWithNewSourceRecord = importer.execute({
      ...duplicateFacebook,
      sourceRecordId: 'facebook-account-001-second-source',
      username: 'mvp_demo_facebook_alt',
    });

    expect(imported).toHaveLength(3);
    expect(new Set(imported.map((item) => item.profile.profile.id)).size).toBe(3);
    expect(sameFacebookIdentityWithNewSourceRecord.identityResolution).toBe('existing');
    expect(sameFacebookIdentityWithNewSourceRecord.profile.profile.id).toBe(
      imported[0]?.profile.profile.id,
    );
    expect(sameFacebookIdentityWithNewSourceRecord.profile.profile.aliases).toHaveLength(2);
  });

  it('keeps profile IDs and idempotency keys distinct when platforms reuse a source record ID', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const importer = new ImportDiscoveredProfile(persistence);
    const fixture = new SimulatedDiscoveryAdapter().discover()[0];

    if (fixture === undefined) {
      throw new Error('The simulated fixture is missing.');
    }

    const facebook = importer.execute(fixture);
    const instagram = importer.execute({
      ...fixture,
      platform: 'instagram',
      identity: { kind: 'external-id', value: 'same-source-record-instagram-account' },
    });

    expect(facebook.identityResolution).toBe('created');
    expect(instagram.identityResolution).toBe('created');
    expect(facebook.profile.profile.id).not.toBe(instagram.profile.profile.id);
    expect(facebook.profile.profile.identity.platform.value).toBe('facebook');
    expect(instagram.profile.profile.identity.platform.value).toBe('instagram');
    expect(persistence.writes.profileEventInserts).toBe(6);
  });

  it('prefers stable identity to usernames and deduplicates the same platform identity across sources', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const importer = new ImportDiscoveredProfile(persistence);
    const fixture = new SimulatedDiscoveryAdapter().discover()[0];

    if (fixture === undefined) {
      throw new Error('The simulated fixture is missing.');
    }

    const original = importer.execute(fixture);
    const sameIdentityFromAnotherSource = importer.execute({
      ...fixture,
      source: 'alternate-source',
      sourceRecordId: 'facebook-account-from-alternate-source',
      username: 'mvp_demo_facebook_alt',
    });
    const sameUsernameForDifferentIdentity = importer.execute({
      ...fixture,
      sourceRecordId: 'different-facebook-account',
      identity: { kind: 'external-id', value: 'different-stable-facebook-id' },
    });

    expect(sameIdentityFromAnotherSource.identityResolution).toBe('existing');
    expect(sameIdentityFromAnotherSource.profile.profile.id).toBe(original.profile.profile.id);
    expect(sameIdentityFromAnotherSource.profile.profile.aliases).toHaveLength(2);
    expect(sameUsernameForDifferentIdentity.identityResolution).toBe('created');
    expect(sameUsernameForDifferentIdentity.profile.profile.id).not.toBe(
      original.profile.profile.id,
    );
    expect(sameUsernameForDifferentIdentity.profile.profile.identity.identifier).toBe(
      'different-stable-facebook-id',
    );
  });

  it('accepts maximum-length source keys and platform names without exceeding persistence limits', () => {
    const importer = new ImportDiscoveredProfile(new B4ApplicationPersistenceFake());
    const fixture = new SimulatedDiscoveryAdapter().discover()[0];

    if (fixture === undefined) {
      throw new Error('The simulated fixture is missing.');
    }

    const imported = importer.execute({
      ...fixture,
      source: 's'.repeat(48),
      sourceRecordId: 'r'.repeat(100),
      platform: 'p'.repeat(64),
      identity: { kind: 'external-id', value: 'maximum-length-key-account' },
    });

    expect(imported.identityResolution).toBe('created');
    expect(imported.profile.profile.id).toMatch(/^discovered:p{64}:[a-f0-9]{64}$/);
  });

  it('registers a manual stable account identity without inventing an observation', () => {
    const persistence = new B4ApplicationPersistenceFake();
    const register = new RegisterManualProfile(persistence);
    const command = {
      profileId: 'manual-profile-account-01',
      platform: 'threads',
      identity: { kind: 'external-id' as const, value: 'stable-account-01' },
      username: 'manual_account',
      occurredAt: '2026-06-10T12:00:00.000Z',
    };

    const created = register.execute(command);
    const duplicate = register.execute({
      ...command,
      profileId: 'manual-profile-duplicate-id',
    });

    expect(created.identityResolution).toBe('created');
    expect(created.profile.profile.id).toBe('manual-profile-account-01');
    expect(created.profile.profile.aliases.map((alias) => alias.value)).toEqual(['manual_account']);
    expect(duplicate.identityResolution).toBe('existing');
    expect(duplicate.profile.profile.id).toBe('manual-profile-account-01');
    expect(persistence.committedEventTypes()).toEqual([
      'profile.registered',
      'profile.alias-recorded',
    ]);

    const threadsFixture = new SimulatedDiscoveryAdapter()
      .discover()
      .find((discovered) => discovered.platform === 'threads');
    if (threadsFixture === undefined) {
      throw new Error('The simulated Threads fixture is missing.');
    }

    const discoveredExistingManualProfile = new ImportDiscoveredProfile(persistence).execute({
      ...threadsFixture,
      sourceRecordId: 'threads-manual-account-01',
      identity: { kind: 'external-id', value: 'stable-account-01' },
      username: 'discovered_manual_account',
    });

    expect(discoveredExistingManualProfile.identityResolution).toBe('existing');
    expect(discoveredExistingManualProfile.profile.profile.id).toBe('manual-profile-account-01');
    expect(discoveredExistingManualProfile.profile.profile.aliases).toHaveLength(2);
    expect(persistence.committedEventTypes()).toEqual([
      'profile.registered',
      'profile.alias-recorded',
      'profile.alias-recorded',
      'profile.observation-recorded',
    ]);
  });
});
