import type { ContactInteraction } from '../../domain/entities/contact-interaction.js';
import type { ApplicationUnitOfWork } from '../ports/application-unit-of-work.js';
import {
  executeContactInteractionTransition,
  type ContactInteractionTransitionCommand,
} from './contact-interaction-transition.js';

export type EstablishContactConnectionCommand = ContactInteractionTransitionCommand;

export class EstablishContactConnection {
  public constructor(private readonly unitOfWork: ApplicationUnitOfWork) {}

  public execute(command: EstablishContactConnectionCommand): ContactInteraction {
    return executeContactInteractionTransition(this.unitOfWork, command, 'connection-established');
  }
}
