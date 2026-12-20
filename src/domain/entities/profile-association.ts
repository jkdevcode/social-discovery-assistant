import {
  isAssociationEvidenceKind,
  type AssociationEvidenceKind,
} from '../enums/association-evidence-kind.js';
import { InvalidProfileAssociationError } from '../errors/invalid-profile-association-error.js';
import { normalizeIsoTimestamp, normalizeRequiredText } from '../validation/domain-validation.js';
import { SocialPlatform } from '../value-objects/social-platform.js';

export interface ProfileAssociationInput {
  readonly id: string;
  readonly sourceProfileId: string;
  readonly sourcePlatform: SocialPlatform;
  readonly targetProfileId: string;
  readonly targetPlatform: SocialPlatform;
  readonly evidenceKind: AssociationEvidenceKind;
  readonly evidenceReference: string;
  readonly confirmedBy: string;
  readonly confirmedAt: string;
}

/**
 * Explicit, evidenced link between two distinct platform accounts.
 * An association never merges Profile identities: each Profile remains an account of one platform.
 * There is intentionally no factory for inferred or automatic associations.
 */
export class ProfileAssociation {
  private constructor(
    public readonly id: string,
    public readonly sourceProfileId: string,
    public readonly sourcePlatform: SocialPlatform,
    public readonly targetProfileId: string,
    public readonly targetPlatform: SocialPlatform,
    public readonly evidenceKind: AssociationEvidenceKind,
    public readonly evidenceReference: string,
    public readonly confirmedBy: string,
    public readonly confirmedAt: string,
  ) {}

  public static create(input: ProfileAssociationInput): ProfileAssociation {
    const id = normalizeRequiredText(input.id, 200);
    const sourceProfileId = normalizeRequiredText(input.sourceProfileId, 200);
    const targetProfileId = normalizeRequiredText(input.targetProfileId, 200);

    if (id === undefined) {
      throw new InvalidProfileAssociationError(
        'Association ID must contain 1 to 200 printable characters.',
      );
    }

    if (sourceProfileId === undefined || targetProfileId === undefined) {
      throw new InvalidProfileAssociationError(
        'Association profiles must contain valid profile IDs.',
      );
    }

    if (sourceProfileId === targetProfileId) {
      throw new InvalidProfileAssociationError('A profile cannot be associated with itself.');
    }

    if (
      !(input.sourcePlatform instanceof SocialPlatform) ||
      !(input.targetPlatform instanceof SocialPlatform)
    ) {
      throw new InvalidProfileAssociationError('Association requires valid social platforms.');
    }

    if (input.sourcePlatform.equals(input.targetPlatform)) {
      throw new InvalidProfileAssociationError(
        'Explicit associations must link accounts on different platforms.',
      );
    }

    if (!isAssociationEvidenceKind(input.evidenceKind)) {
      throw new InvalidProfileAssociationError('Association evidence kind is not supported.');
    }

    const evidenceReference = ProfileAssociation.normalizeEvidenceReference(
      input.evidenceReference,
    );
    const confirmedBy = normalizeRequiredText(input.confirmedBy, 100);
    const confirmedAt = normalizeIsoTimestamp(input.confirmedAt);

    if (evidenceReference === undefined) {
      throw new InvalidProfileAssociationError(
        'Association requires explicit evidence without credentials, query strings, or fragments.',
      );
    }

    if (confirmedBy === undefined) {
      throw new InvalidProfileAssociationError(
        'Association confirmer must contain 1 to 100 printable characters.',
      );
    }

    if (confirmedAt === undefined) {
      throw new InvalidProfileAssociationError(
        'Association confirmedAt must be a valid date and time.',
      );
    }

    return new ProfileAssociation(
      id,
      sourceProfileId,
      input.sourcePlatform,
      targetProfileId,
      input.targetPlatform,
      input.evidenceKind,
      evidenceReference,
      confirmedBy,
      confirmedAt,
    );
  }

  private static normalizeEvidenceReference(value: string): string | undefined {
    const normalized = normalizeRequiredText(value, 500);

    if (normalized === undefined) {
      return undefined;
    }

    if (/^https?:\/\//i.test(normalized)) {
      try {
        const url = new URL(normalized);

        if (
          url.username.length > 0 ||
          url.password.length > 0 ||
          url.search.length > 0 ||
          url.hash.length > 0
        ) {
          return undefined;
        }
      } catch {
        return undefined;
      }
    }

    return normalized;
  }
}
