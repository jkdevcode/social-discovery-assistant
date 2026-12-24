import type { ContactInteraction } from '../../domain/entities/contact-interaction.js';
import { InvalidContactInteractionError } from '../../domain/errors/invalid-contact-interaction-error.js';
import { normalizeRequiredText } from '../../domain/validation/domain-validation.js';
import type { ApplicationUnitOfWork } from '../ports/application-unit-of-work.js';

export class GetContactHistory {
  public constructor(private readonly unitOfWork: ApplicationUnitOfWork) {}

  public execute(profileId: string): readonly ContactInteraction[] {
    return this.unitOfWork.execute((transaction) => {
      const normalizedProfileId = normalizeRequiredText(profileId, 200);

      if (normalizedProfileId === undefined) {
        throw new InvalidContactInteractionError(
          'Contact interaction profile ID must contain 1 to 200 printable characters.',
        );
      }

      return transaction.contactInteractions.findByProfileId(normalizedProfileId);
    });
  }
}
