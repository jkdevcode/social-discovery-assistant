import { AccountType, ObservationProvenance } from '../../domain/enums/observation.js';
import {
  availableField,
  unknownField,
  type ObservedField,
} from '../../domain/entities/profile-observation.js';
import type { DiscoverySource } from '../../application/ports/discovery-source.js';
import type {
  DiscoveredProfileMetadata,
  ImportDiscoveredProfileCommand,
} from '../../application/dto/discovered-profile.js';

export type SimulatedDiscoveryFixture = Omit<ImportDiscoveredProfileCommand, 'source'>;

/**
 * Fully offline source adapter backed only by caller-supplied or built-in
 * fictional fixtures. It has no network client or remote interaction path.
 */
export class SimulatedDiscoveryAdapter implements DiscoverySource {
  private readonly source: string;
  private readonly fixtures: readonly SimulatedDiscoveryFixture[];

  public constructor(
    source = 'simulated-mvp',
    fixtures: readonly SimulatedDiscoveryFixture[] = MVP_SIMULATED_DISCOVERY_FIXTURES,
  ) {
    this.source = source;
    this.fixtures = Object.freeze(fixtures.map(copyFixture));
  }

  public discover(): readonly ImportDiscoveredProfileCommand[] {
    return this.fixtures.map((fixture) =>
      Object.freeze({
        ...copyFixture(fixture),
        source: this.source,
      }),
    );
  }
}

/**
 * Independent, fictional account identities for MVP demonstrations. Identical
 * profile names or real-world relationships are intentionally not inferred.
 */
export const MVP_SIMULATED_DISCOVERY_FIXTURES: readonly SimulatedDiscoveryFixture[] = Object.freeze(
  [
    Object.freeze({
      sourceRecordId: 'facebook-account-001',
      platform: 'facebook',
      identity: Object.freeze({
        kind: 'external-id' as const,
        value: 'simulated-facebook-account-001',
      }),
      username: 'mvp_demo_facebook',
      observedAt: '2025-01-15T12:00:00.000Z',
      provenance: ObservationProvenance.PublicDeclared,
      metadata: createMetadata('Fictional Facebook demo account', AccountType.Organization),
    }),
    Object.freeze({
      sourceRecordId: 'instagram-account-001',
      platform: 'instagram',
      identity: Object.freeze({
        kind: 'external-id' as const,
        value: 'simulated-instagram-account-001',
      }),
      username: 'mvp_demo_instagram',
      observedAt: '2025-01-15T12:00:00.000Z',
      provenance: ObservationProvenance.PublicDeclared,
      metadata: createMetadata('Fictional Instagram demo account', AccountType.Creator),
    }),
    Object.freeze({
      sourceRecordId: 'threads-account-001',
      platform: 'threads',
      identity: Object.freeze({
        kind: 'external-id' as const,
        value: 'simulated-threads-account-001',
      }),
      username: 'mvp_demo_threads',
      observedAt: '2025-01-15T12:00:00.000Z',
      provenance: ObservationProvenance.PublicDeclared,
      metadata: createMetadata('Fictional Threads demo account', AccountType.Personal),
    }),
  ],
);

function createMetadata(location: string, accountType: AccountType): DiscoveredProfileMetadata {
  return Object.freeze({
    location: availableField(location),
    followersCount: unknownField<number>(),
    accountType: availableField(accountType),
    categories: availableField<readonly string[]>(['fictional-demo']),
    languages: availableField<readonly string[]>(['en']),
  });
}

function copyFixture(fixture: SimulatedDiscoveryFixture): SimulatedDiscoveryFixture {
  return Object.freeze({
    sourceRecordId: fixture.sourceRecordId,
    platform: fixture.platform,
    identity: Object.freeze({ ...fixture.identity }),
    ...(fixture.username === undefined ? {} : { username: fixture.username }),
    observedAt: fixture.observedAt,
    provenance: fixture.provenance,
    metadata: copyMetadata(fixture.metadata),
  });
}

function copyMetadata(metadata: DiscoveredProfileMetadata): DiscoveredProfileMetadata {
  return Object.freeze({
    location: copyObservedField(metadata.location),
    followersCount: copyObservedField(metadata.followersCount),
    accountType: copyObservedField(metadata.accountType),
    categories: copyObservedField(metadata.categories),
    languages: copyObservedField(metadata.languages),
  });
}

function copyObservedField<T>(field: ObservedField<T>): ObservedField<T> {
  if (field.availability !== 'available') {
    return Object.freeze({ availability: field.availability });
  }

  const value = Array.isArray(field.value) ? (Object.freeze([...field.value]) as T) : field.value;

  return Object.freeze({ availability: 'available', value });
}
