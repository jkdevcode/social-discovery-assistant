export const AssociationEvidenceKind = {
  OfficialCrossLink: 'official-cross-link',
  VerifiedOwnership: 'verified-ownership',
  ManualConfirmation: 'manual-confirmation',
} as const;

export type AssociationEvidenceKind =
  (typeof AssociationEvidenceKind)[keyof typeof AssociationEvidenceKind];

export function isAssociationEvidenceKind(value: unknown): value is AssociationEvidenceKind {
  return Object.values(AssociationEvidenceKind).some((kind) => kind === value);
}
