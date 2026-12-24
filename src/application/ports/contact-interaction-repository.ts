import type { ContactInteraction } from '../../domain/entities/contact-interaction.js';

/**
 * Persists contact interactions independently from profile review state.
 * Instances supplied by a transaction are bound to that same UoW. Returned
 * interactions must be reconstructed from validated persisted history; a
 * partial history must not be presented as a complete Domain interaction.
 */
export interface ContactInteractionRepository {
  /**
   * Returns `undefined` only when the interaction does not exist. If persisted
   * data cannot be restored as a validated ContactInteraction, the read must
   * fail explicitly rather than report the interaction as missing.
   */
  findById(interactionId: string): ContactInteraction | undefined;

  /**
   * Returns an empty list only when the profile has no interactions. If any
   * persisted row or history cannot be restored as a validated
   * ContactInteraction, the read must fail explicitly rather than omit it.
   */
  findByProfileId(profileId: string): readonly ContactInteraction[];

  /**
   * Inserts an interaction. An identical existing interaction is an
   * idempotent no-op; reuse of its ID with different content is a conflict.
   */
  insert(interaction: ContactInteraction): 'inserted' | 'already-present' | 'conflict';

  /**
   * Applies a Domain-produced transition only if the persisted interaction
   * still matches `expected`.
   */
  saveTransition(expected: ContactInteraction, next: ContactInteraction): 'updated' | 'conflict';
}
