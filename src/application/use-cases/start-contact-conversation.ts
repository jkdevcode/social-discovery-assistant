import type { ContactInteraction } from '../../domain/entities/contact-interaction.js';
import type { ApplicationUnitOfWork } from '../ports/application-unit-of-work.js';
import {
  executeContactInteractionTransition,
  type ContactInteractionTransitionCommand,
} from './contact-interaction-transition.js';

export type StartContactConversationCommand = ContactInteractionTransitionCommand;

export class StartContactConversation {
  public constructor(private readonly unitOfWork: ApplicationUnitOfWork) {}

  public execute(command: StartContactConversationCommand): ContactInteraction {
    return executeContactInteractionTransition(this.unitOfWork, command, 'conversation-started');
  }
}
