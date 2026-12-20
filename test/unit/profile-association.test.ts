import { describe, expect, it } from 'vitest';
import { ProfileAssociation } from '../../src/domain/entities/profile-association.js';
import { AssociationEvidenceKind } from '../../src/domain/enums/association-evidence-kind.js';
import { InvalidProfileAssociationError } from '../../src/domain/errors/invalid-profile-association-error.js';
import { EXAMPLE_PLATFORM, OTHER_PLATFORM } from '../fixtures/domain-fixtures.js';

const BASE_INPUT = {
  id: 'association-01',
  sourceProfileId: 'profile-01',
  sourcePlatform: EXAMPLE_PLATFORM,
  targetProfileId: 'profile-02',
  targetPlatform: OTHER_PLATFORM,
  evidenceKind: AssociationEvidenceKind.OfficialCrossLink,
  evidenceReference: 'https://example-network.test/profile-01/links',
  confirmedBy: 'operator-01',
  confirmedAt: '2026-06-01T07:00:00-05:00',
} as const;

describe('ProfileAssociation', () => {
  it('creates an explicit evidenced association between accounts on different platforms', () => {
    const association = ProfileAssociation.create({
      ...BASE_INPUT,
      id: '  association-01  ',
      evidenceReference: '  https://example-network.test/profile-01/links  ',
    });

    expect(association.id).toBe('association-01');
    expect(association.sourceProfileId).toBe('profile-01');
    expect(association.targetProfileId).toBe('profile-02');
    expect(association.sourcePlatform.value).toBe('example-network');
    expect(association.targetPlatform.value).toBe('other-network');
    expect(association.evidenceKind).toBe(AssociationEvidenceKind.OfficialCrossLink);
    expect(association.evidenceReference).toBe('https://example-network.test/profile-01/links');
    expect(association.confirmedBy).toBe('operator-01');
    expect(association.confirmedAt).toBe('2026-06-01T12:00:00.000Z');
  });

  it('accepts manual evidence references and verified ownership evidence', () => {
    const manual = ProfileAssociation.create({
      ...BASE_INPUT,
      evidenceKind: AssociationEvidenceKind.ManualConfirmation,
      evidenceReference: 'Checked official press page',
    });
    const verified = ProfileAssociation.create({
      ...BASE_INPUT,
      evidenceKind: AssociationEvidenceKind.VerifiedOwnership,
      evidenceReference: 'ownership-proof-42',
    });

    expect(manual.evidenceKind).toBe(AssociationEvidenceKind.ManualConfirmation);
    expect(verified.evidenceKind).toBe(AssociationEvidenceKind.VerifiedOwnership);
  });

  it('rejects self-associations and same-platform associations', () => {
    expect(() =>
      ProfileAssociation.create({ ...BASE_INPUT, targetProfileId: 'profile-01' }),
    ).toThrow(InvalidProfileAssociationError);
    expect(() =>
      ProfileAssociation.create({ ...BASE_INPUT, targetPlatform: EXAMPLE_PLATFORM }),
    ).toThrow(InvalidProfileAssociationError);
  });

  it('rejects missing, unsupported, or unsafe evidence and malformed metadata', () => {
    expect(() => ProfileAssociation.create({ ...BASE_INPUT, id: ' ' })).toThrow(
      InvalidProfileAssociationError,
    );
    expect(() => ProfileAssociation.create({ ...BASE_INPUT, sourceProfileId: ' ' })).toThrow(
      InvalidProfileAssociationError,
    );
    expect(() => ProfileAssociation.create({ ...BASE_INPUT, targetProfileId: '' })).toThrow(
      InvalidProfileAssociationError,
    );
    expect(() =>
      ProfileAssociation.create({
        ...BASE_INPUT,
        sourcePlatform: {} as unknown as typeof EXAMPLE_PLATFORM,
      }),
    ).toThrow(InvalidProfileAssociationError);
    expect(() =>
      ProfileAssociation.create({
        ...BASE_INPUT,
        evidenceKind: 'bogus' as AssociationEvidenceKind,
      }),
    ).toThrow(InvalidProfileAssociationError);
    expect(() => ProfileAssociation.create({ ...BASE_INPUT, evidenceReference: ' ' })).toThrow(
      InvalidProfileAssociationError,
    );
    expect(() =>
      ProfileAssociation.create({
        ...BASE_INPUT,
        evidenceReference: 'https://user:pass@example.test/evidence',
      }),
    ).toThrow(InvalidProfileAssociationError);
    expect(() =>
      ProfileAssociation.create({
        ...BASE_INPUT,
        evidenceReference: 'https://example.test/evidence?token=secret',
      }),
    ).toThrow(InvalidProfileAssociationError);
    expect(() =>
      ProfileAssociation.create({
        ...BASE_INPUT,
        evidenceReference: 'https://example.test/evidence#section',
      }),
    ).toThrow(InvalidProfileAssociationError);
    expect(() =>
      ProfileAssociation.create({
        ...BASE_INPUT,
        evidenceReference: 'https://[invalid',
      }),
    ).toThrow(InvalidProfileAssociationError);
    expect(() =>
      ProfileAssociation.create({ ...BASE_INPUT, evidenceReference: 'a'.repeat(501) }),
    ).toThrow(InvalidProfileAssociationError);
    expect(() => ProfileAssociation.create({ ...BASE_INPUT, confirmedBy: ' ' })).toThrow(
      InvalidProfileAssociationError,
    );
    expect(() => ProfileAssociation.create({ ...BASE_INPUT, confirmedAt: 'not-a-date' })).toThrow(
      InvalidProfileAssociationError,
    );
  });
});
