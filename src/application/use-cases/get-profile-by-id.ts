import { ApplicationError } from '../errors/application-error.js';
import type { ProfileLookupResult } from '../dto/profile-snapshot.js';
import type { ApplicationUnitOfWork } from '../ports/application-unit-of-work.js';
import { normalizeRequiredText } from '../../domain/validation/domain-validation.js';

export class GetProfileById {
  public constructor(private readonly unitOfWork: ApplicationUnitOfWork) {}

  public execute(profileId: string): ProfileLookupResult {
    const normalizedProfileId = normalizeRequiredText(profileId, 200);

    if (normalizedProfileId === undefined) {
      throw new ApplicationError(
        'Profile ID must contain 1 to 200 printable characters.',
        'INVALID_PROFILE_ID',
      );
    }

    return this.unitOfWork.execute((transaction) =>
      transaction.profiles.findById(normalizedProfileId),
    );
  }
}
