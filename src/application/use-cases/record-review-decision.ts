import { ApplicationError } from '../errors/application-error.js';
import { IdempotencyConflictError } from '../errors/idempotency-conflict-error.js';
import type { ApplicationUnitOfWork } from '../ports/application-unit-of-work.js';
import type { ProfileSnapshot } from '../dto/profile-snapshot.js';
import type { ReviewDecision } from '../../domain/entities/review-decision.js';
import { ProfileEvent } from '../../domain/entities/profile-event.js';

export class RecordReviewDecision {
  public constructor(private readonly unitOfWork: ApplicationUnitOfWork) {}

  public execute(decision: ReviewDecision): ProfileSnapshot {
    return this.unitOfWork.execute((transaction) => {
      const lookup = transaction.profiles.findById(decision.profileId);

      if (lookup.kind === 'not-found') {
        throw new ApplicationError(
          'The profile for this review decision was not found.',
          'PROFILE_NOT_FOUND',
        );
      }

      if (lookup.kind === 'state-unavailable') {
        throw new ApplicationError(
          'The current profile state is unavailable; the review decision cannot be recorded safely.',
          'PROFILE_STATE_UNAVAILABLE',
        );
      }

      const { snapshot } = lookup;
      const profile = snapshot.profile;

      if (profile.id !== decision.profileId) {
        throw new ApplicationError(
          'The profile lookup returned a different profile than the review decision.',
          'PROFILE_IDENTITY_MISMATCH',
        );
      }

      // The snapshot's provenance is intentionally preserved. Domain transitions
      // use its reliable current projection; missing history is never replayed or
      // synthesized from the available-decision side list.
      const event = ProfileEvent.reviewDecisionRecorded({
        identity: profile.identity,
        idempotencyKey: decision.id,
        decision,
      });
      const appendResult = transaction.profileEvents.append(event);

      if (appendResult.profileId !== profile.id) {
        throw new IdempotencyConflictError();
      }

      // An identical event is the complete idempotent retry signal. Do not
      // repeat either the append-only history write or the projection update.
      if (!appendResult.inserted) {
        return snapshot;
      }

      const nextReview = profile.review.record(decision);
      const nextProfile = profile.applyReview(nextReview);
      const recordResult = transaction.reviewDecisions.record(decision);

      if (recordResult === 'conflict') {
        throw new IdempotencyConflictError();
      }

      if (recordResult === 'already-present') {
        throw new ApplicationError(
          'A review decision exists without its matching profile event.',
          'REVIEW_HISTORY_CONFLICT',
        );
      }

      if (transaction.profiles.update(snapshot, nextProfile) === 'conflict') {
        throw new ApplicationError(
          'The profile changed while its review decision was being recorded.',
          'PROFILE_UPDATE_CONFLICT',
        );
      }

      // Event append owns the monotonic firstSeenAt/lastEventAt projection.
      // The persistence adapter permits the timestamps changed by this UoW's
      // append while still checking the rest of the expected profile state.
      // Read back the committed-in-transaction projection so the command result
      // includes those event-time bounds instead of applyReview's older values.
      const updatedLookup = transaction.profiles.findById(nextProfile.id);

      if (updatedLookup.kind !== 'found' || updatedLookup.snapshot.profile.id !== nextProfile.id) {
        throw new ApplicationError(
          'The profile could not be reloaded after recording its review decision.',
          'PROFILE_STATE_UNAVAILABLE',
        );
      }

      const persistedProfile = updatedLookup.snapshot.profile;
      const decisionTime = Date.parse(decision.decidedAt);
      const expectedFirstSeenAt = new Date(
        Math.min(Date.parse(profile.firstSeenAt), decisionTime),
      ).toISOString();
      const expectedLastEventAt = new Date(
        Math.max(Date.parse(profile.lastEventAt), decisionTime),
      ).toISOString();

      if (
        persistedProfile.firstSeenAt !== expectedFirstSeenAt ||
        persistedProfile.lastEventAt !== expectedLastEventAt
      ) {
        throw new ApplicationError(
          'The persisted profile timestamps do not include the newly recorded review event.',
          'PROFILE_UPDATE_CONFLICT',
        );
      }

      return updatedLookup.snapshot;
    });
  }
}
