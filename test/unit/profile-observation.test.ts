import { describe, expect, it } from 'vitest';
import {
  availableField,
  unavailableField,
  unknownField,
  type ProfileObservationInput,
} from '../../src/domain/entities/profile-observation.js';
import { AccountType, ObservationProvenance } from '../../src/domain/enums/observation.js';
import { InvalidProfileObservationError } from '../../src/domain/errors/invalid-profile-observation-error.js';
import {
  createAvailableObservation,
  EXAMPLE_PLATFORM,
  OTHER_PLATFORM,
} from '../fixtures/domain-fixtures.js';

describe('ProfileObservation', () => {
  it('normalizes observed public fields and timestamps', () => {
    const observation = createAvailableObservation({
      id: '  observation-01  ',
      observedAt: '2026-06-01T07:00:00-05:00',
      source: '  public-profile  ',
      location: availableField('  Madrid,   España  '),
      categories: availableField(['Technology', ' design ', 'technology']),
      languages: availableField(['en-US', 'ES', 'es']),
    });

    expect(observation.id).toBe('observation-01');
    expect(observation.observedAt).toBe('2026-06-01T12:00:00.000Z');
    expect(observation.source).toBe('public-profile');
    expect(observation.provenance).toBe(ObservationProvenance.PublicDeclared);
    expect(observation.location).toEqual({ availability: 'available', value: 'madrid, españa' });
    expect(observation.followersCount).toEqual({ availability: 'available', value: 1500 });
    expect(observation.accountType).toEqual({
      availability: 'available',
      value: AccountType.Creator,
    });
    expect(observation.categories).toEqual({
      availability: 'available',
      value: ['design', 'technology'],
    });
    expect(observation.languages).toEqual({ availability: 'available', value: ['en-us', 'es'] });
  });

  it('keeps a known zero follower count distinct from unknown and unavailable', () => {
    const zero = createAvailableObservation({ followersCount: availableField(0) });
    const unknown = createAvailableObservation({ followersCount: unknownField<number>() });
    const unavailable = createAvailableObservation({
      followersCount: unavailableField<number>(),
    });

    expect(zero.followersCount).toEqual({ availability: 'available', value: 0 });
    expect(unknown.followersCount).toEqual({ availability: 'unknown' });
    expect(unavailable.followersCount).toEqual({ availability: 'unavailable' });
  });

  it('accepts explicit unknown and unavailable availability for every field', () => {
    const observation = createAvailableObservation({
      location: unknownField<string>(),
      followersCount: unavailableField<number>(),
      accountType: unknownField<AccountType>(),
      categories: unavailableField<readonly string[]>(),
      languages: unknownField<readonly string[]>(),
    });

    expect(observation.location).toEqual({ availability: 'unknown' });
    expect(observation.followersCount).toEqual({ availability: 'unavailable' });
    expect(observation.accountType).toEqual({ availability: 'unknown' });
    expect(observation.categories).toEqual({ availability: 'unavailable' });
    expect(observation.languages).toEqual({ availability: 'unknown' });
  });

  it('accepts known empty category and language lists without confusing them with unknown', () => {
    const observation = createAvailableObservation({
      categories: availableField([]),
      languages: availableField([]),
    });

    expect(observation.categories).toEqual({ availability: 'available', value: [] });
    expect(observation.languages).toEqual({ availability: 'available', value: [] });
  });

  it('rejects invalid observation metadata', () => {
    expect(() => createAvailableObservation({ id: ' ' })).toThrow(InvalidProfileObservationError);
    expect(() => createAvailableObservation({ profileId: ' ' })).toThrow(
      InvalidProfileObservationError,
    );
    expect(() =>
      createAvailableObservation({ platform: {} as unknown as typeof EXAMPLE_PLATFORM }),
    ).toThrow(InvalidProfileObservationError);
    expect(() => createAvailableObservation({ observedAt: 'not-a-date' })).toThrow(
      InvalidProfileObservationError,
    );
    expect(() => createAvailableObservation({ source: ' ' })).toThrow(
      InvalidProfileObservationError,
    );
    expect(() =>
      createAvailableObservation({ provenance: 'bogus' as ObservationProvenance }),
    ).toThrow(InvalidProfileObservationError);
  });

  it('rejects malformed field availability and available values', () => {
    expect(() =>
      createAvailableObservation({
        location: null as unknown as ProfileObservationInput['location'],
      }),
    ).toThrow(InvalidProfileObservationError);
    expect(() =>
      createAvailableObservation({
        location: { availability: 'maybe' } as unknown as ProfileObservationInput['location'],
      }),
    ).toThrow(InvalidProfileObservationError);
    expect(() =>
      createAvailableObservation({
        location: { availability: 'UNKNOWN' } as unknown as ProfileObservationInput['location'],
      }),
    ).toThrow(InvalidProfileObservationError);
    expect(() => createAvailableObservation({ location: availableField('  ') })).toThrow(
      InvalidProfileObservationError,
    );
    expect(() =>
      createAvailableObservation({ location: availableField('bad\u0000place') }),
    ).toThrow(InvalidProfileObservationError);
    expect(() =>
      createAvailableObservation({ location: availableField(42 as unknown as string) }),
    ).toThrow(InvalidProfileObservationError);
    expect(() => createAvailableObservation({ location: availableField('a'.repeat(201)) })).toThrow(
      InvalidProfileObservationError,
    );
    expect(() => createAvailableObservation({ followersCount: availableField(-1) })).toThrow(
      InvalidProfileObservationError,
    );
    expect(() => createAvailableObservation({ followersCount: availableField(1.5) })).toThrow(
      InvalidProfileObservationError,
    );
    expect(() =>
      createAvailableObservation({ followersCount: availableField(Number.NaN) }),
    ).toThrow(InvalidProfileObservationError);
    expect(() =>
      createAvailableObservation({ followersCount: availableField('1500' as unknown as number) }),
    ).toThrow(InvalidProfileObservationError);
    expect(() =>
      createAvailableObservation({
        accountType: availableField('bogus' as AccountType),
      }),
    ).toThrow(InvalidProfileObservationError);
    expect(() =>
      createAvailableObservation({
        categories: availableField('technology' as unknown as readonly string[]),
      }),
    ).toThrow(InvalidProfileObservationError);
    expect(() => createAvailableObservation({ categories: availableField(['']) })).toThrow(
      InvalidProfileObservationError,
    );
    expect(() =>
      createAvailableObservation({ categories: availableField(['bad\u0000category']) }),
    ).toThrow(InvalidProfileObservationError);
    expect(() =>
      createAvailableObservation({ categories: availableField(['a'.repeat(101)]) }),
    ).toThrow(InvalidProfileObservationError);
    expect(() =>
      createAvailableObservation({
        categories: availableField(
          Array.from({ length: 51 }, (_, index) => `cat-${String(index)}`),
        ),
      }),
    ).toThrow(InvalidProfileObservationError);
    expect(() => createAvailableObservation({ languages: availableField(['not a tag']) })).toThrow(
      InvalidProfileObservationError,
    );
    expect(() =>
      createAvailableObservation({
        languages: availableField(Array.from({ length: 51 }, (_, index) => `l${String(index)}`)),
      }),
    ).toThrow(InvalidProfileObservationError);
  });

  it('does not share the input platform reference identity beyond validation', () => {
    const observation = createAvailableObservation({ platform: OTHER_PLATFORM });

    expect(observation.platform).toBe(OTHER_PLATFORM);
    expect(observation.platform.value).toBe('other-network');
  });
});
