import type { ContactInteraction } from '../../domain/entities/contact-interaction.js';
import type { ApplicationUnitOfWork } from '../ports/application-unit-of-work.js';
import {
  executeContactInteractionTransition,
  type ContactInteractionTransitionCommand,
} from './contact-interaction-transition.js';

export type CancelContactRequestCommand = ContactInteractionTransitionCommand;

export class CancelContactRequest {
  public constructor(private readonly unitOfWork: ApplicationUnitOfWork) {}

  public execute(command: CancelContactRequestCommand): ContactInteraction {
    return executeContactInteractionTransition(this.unitOfWork, command, 'request-cancelled');
  }
}
