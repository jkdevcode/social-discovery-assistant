import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import type { ImportDiscoveredProfileResult } from '../../application/dto/discovered-profile.js';
import type {
  ProfileLookupResult,
  ProfileSnapshot,
} from '../../application/dto/profile-snapshot.js';
import type { DoctorReport } from '../../application/dto/doctor-report.js';
import type {
  RegisterManualProfileCommand,
  RegisterManualProfileResult,
} from '../../application/use-cases/register-manual-profile.js';

export type CliCommand =
  | { readonly type: 'help' }
  | { readonly type: 'version' }
  | { readonly type: 'doctor' }
  | { readonly type: 'migrate' }
  | { readonly type: 'menu' }
  | { readonly type: 'register' }
  | { readonly type: 'discover' }
  | { readonly type: 'profile' }
  | { readonly type: 'review' }
  | { readonly type: 'contacts' }
  | { readonly type: 'history' }
  | { readonly type: 'unknown'; readonly input: string };

export interface CliDependencies {
  readonly version: string;
  readonly executeDoctor: () => DoctorReport;
  readonly migrate: () => number;
}

export interface CliReviewDecisionFields {
  readonly id: string;
  readonly profileId: string;
  readonly decision: string;
  readonly reasonCode: string;
  readonly note?: string;
  readonly decidedBy: string;
  readonly decidedAt: string;
}

export interface CliContactCommandFields {
  readonly profileId: string;
  readonly interactionId: string;
  readonly initiatedBy: string;
  readonly occurredAt: string;
}

/** D1 transition callbacks accept this exact application command shape. */
export interface CliContactTransitionFields {
  readonly interactionId: string;
  readonly occurredAt: string;
  readonly recordedBy?: string;
}

export interface CliContactHistoryChange {
  readonly status: string;
  readonly occurredAt: string;
  readonly recordedBy: string;
}

export interface CliContactInteractionView {
  readonly id: string;
  readonly profileId: string;
  readonly type: string;
  readonly status: string;
  readonly initiatedBy: string;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly history: readonly CliContactHistoryChange[];
}

/**
 * Application-facing callbacks for the interactive CLI.
 * Implementations stay in composition/Application; the CLI only gathers and presents fields.
 */
export interface CliInteractiveDependencies extends CliDependencies {
  readonly getProfileById: (profileId: string) => ProfileLookupResult;
  readonly registerManualProfile: (
    fields: RegisterManualProfileCommand,
  ) => RegisterManualProfileResult;
  readonly discoverSimulatedProfiles: () => readonly ImportDiscoveredProfileResult[];
  readonly recordReviewDecision: (fields: CliReviewDecisionFields) => ProfileSnapshot;
  readonly startOutboundRequest: (fields: CliContactCommandFields) => CliContactInteractionView;
  readonly recordManualConnection: (fields: CliContactCommandFields) => CliContactInteractionView;
  readonly cancelContactRequest: (fields: CliContactTransitionFields) => CliContactInteractionView;
  readonly establishContactConnection: (
    fields: CliContactTransitionFields,
  ) => CliContactInteractionView;
  readonly startContactConversation: (
    fields: CliContactTransitionFields,
  ) => CliContactInteractionView;
  readonly getContactHistory: (profileId: string) => readonly CliContactInteractionView[];
}

export interface CliIo {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
  readonly errorOutput: NodeJS.WritableStream;
}

const HELP_TEXT = `Social Discovery Assistant

Usage:
  social-discovery-assistant [--help] [--version]
  social-discovery-assistant doctor
  social-discovery-assistant db:migrate
  social-discovery-assistant menu
  social-discovery-assistant register
  social-discovery-assistant discover
  social-discovery-assistant profile
  social-discovery-assistant review
  social-discovery-assistant contacts
  social-discovery-assistant history

Commands:
  doctor       Check Node.js, configuration, data path, SQLite and migrations
  db:migrate   Apply pending local SQLite migrations
  menu         Open the interactive main menu
  register     Register a profile manually
  discover     Import the offline simulated discovery fixtures
  profile      Look up a profile by its local ID
  review       Review a profile by its local ID
  contacts     Start or update a contact interaction
  history      Show contact history for a profile

Options:
  -h, --help      Show this help
  -v, --version   Show the application version
`;

export function parseCliCommand(arguments_: readonly string[]): CliCommand {
  if (arguments_.length === 0 || arguments_[0] === '--help' || arguments_[0] === '-h') {
    return { type: 'help' };
  }

  if (arguments_.length === 1 && (arguments_[0] === '--version' || arguments_[0] === '-v')) {
    return { type: 'version' };
  }

  if (arguments_.length === 1 && arguments_[0] === 'doctor') {
    return { type: 'doctor' };
  }

  if (arguments_.length === 1 && arguments_[0] === 'db:migrate') {
    return { type: 'migrate' };
  }

  if (arguments_.length === 1 && arguments_[0] === 'menu') {
    return { type: 'menu' };
  }

  if (arguments_.length === 1 && arguments_[0] === 'register') {
    return { type: 'register' };
  }

  if (arguments_.length === 1 && arguments_[0] === 'discover') {
    return { type: 'discover' };
  }

  if (arguments_.length === 1 && arguments_[0] === 'profile') {
    return { type: 'profile' };
  }

  if (arguments_.length === 1 && arguments_[0] === 'review') {
    return { type: 'review' };
  }

  if (arguments_.length === 1 && arguments_[0] === 'contacts') {
    return { type: 'contacts' };
  }

  if (arguments_.length === 1 && arguments_[0] === 'history') {
    return { type: 'history' };
  }

  return { type: 'unknown', input: arguments_.join(' ') };
}

export function runCli(command: CliCommand, dependencies: CliDependencies): number {
  switch (command.type) {
    case 'help':
      process.stdout.write(HELP_TEXT);
      return 0;
    case 'version':
      process.stdout.write(`${dependencies.version}\n`);
      return 0;
    case 'doctor': {
      const report = dependencies.executeDoctor();
      process.stdout.write(formatDoctorReport(report));
      return report.hasFailures ? 1 : 0;
    }
    case 'migrate': {
      const applied = dependencies.migrate();
      process.stdout.write(
        applied === 0 ? 'No pending migrations.\n' : `Applied ${applied} migration(s).\n`,
      );
      return 0;
    }
    case 'menu':
    case 'register':
    case 'discover':
    case 'profile':
    case 'review':
    case 'contacts':
    case 'history':
      process.stderr.write(
        `The "${command.type}" command requires the asynchronous runInteractiveCli entry point.\n`,
      );
      return 2;
    case 'unknown':
      process.stderr.write(`Unknown command: ${command.input}\n\n${HELP_TEXT}`);
      return 2;
  }
}

/**
 * Asynchronous entry point for terminal workflows. The existing synchronous runCli API remains
 * available for help, version, doctor, and migration commands.
 */
export async function runInteractiveCli(
  command: CliCommand,
  dependencies: CliInteractiveDependencies,
  io: CliIo = {
    input: process.stdin,
    output: process.stdout,
    errorOutput: process.stderr,
  },
): Promise<number> {
  if (
    command.type !== 'menu' &&
    command.type !== 'register' &&
    command.type !== 'discover' &&
    command.type !== 'profile' &&
    command.type !== 'review' &&
    command.type !== 'contacts' &&
    command.type !== 'history'
  ) {
    return runCli(command, dependencies);
  }

  const prompts = createInterface({ input: io.input, output: io.output, terminal: false });

  try {
    switch (command.type) {
      case 'menu':
        return await runMainMenu(prompts, dependencies, io);
      case 'register':
        return await runAction(() => registerManualProfile(prompts, dependencies, io), io);
      case 'discover':
        return await runAction(() => importSimulatedProfiles(dependencies, io), io);
      case 'profile':
        return await runAction(() => showProfile(prompts, dependencies, io), io);
      case 'review':
        return await runAction(() => reviewProfile(prompts, dependencies, io), io);
      case 'contacts':
        return await runContactMenu(prompts, dependencies, io);
      case 'history':
        return await runAction(() => showContactHistory(prompts, dependencies, io), io);
      default:
        return 2;
    }
  } catch (error) {
    writeLine(io.errorOutput, `CLI error: ${errorMessage(error)}`);
    return 1;
  } finally {
    prompts.close();
  }
}

async function runMainMenu(
  prompts: ReturnType<typeof createInterface>,
  dependencies: CliInteractiveDependencies,
  io: CliIo,
): Promise<number> {
  while (true) {
    writeLine(
      io.output,
      `\nMain menu
  1. Register a profile manually
  2. Import simulated profiles
  3. Look up a profile
  4. Review a profile
  5. Contact interactions
  6. Contact history
  0. Exit`,
    );
    const choice = (await prompts.question('Choose an option: ')).trim();

    switch (choice) {
      case '1':
        {
          const actionExitCode = await runAction(
            () => registerManualProfile(prompts, dependencies, io),
            io,
          );
          if (actionExitCode !== 0) {
            return actionExitCode;
          }
        }
        break;
      case '2':
        {
          const actionExitCode = await runAction(
            () => importSimulatedProfiles(dependencies, io),
            io,
          );
          if (actionExitCode !== 0) {
            return actionExitCode;
          }
        }
        break;
      case '3':
        {
          const actionExitCode = await runAction(() => showProfile(prompts, dependencies, io), io);
          if (actionExitCode !== 0) {
            return actionExitCode;
          }
        }
        break;
      case '4':
        {
          const actionExitCode = await runAction(
            () => reviewProfile(prompts, dependencies, io),
            io,
          );
          if (actionExitCode !== 0) {
            return actionExitCode;
          }
        }
        break;
      case '5':
        {
          const actionExitCode = await runContactMenu(prompts, dependencies, io);
          if (actionExitCode !== 0) {
            return actionExitCode;
          }
        }
        break;
      case '6':
        {
          const actionExitCode = await runAction(
            () => showContactHistory(prompts, dependencies, io),
            io,
          );
          if (actionExitCode !== 0) {
            return actionExitCode;
          }
        }
        break;
      case '0':
      case '':
        return 0;
      default:
        writeLine(io.output, 'Choose 1, 2, 3, 4, 5, 6, or 0.');
    }
  }
}

async function reviewProfile(
  prompts: ReturnType<typeof createInterface>,
  dependencies: CliInteractiveDependencies,
  io: CliIo,
): Promise<void> {
  const profileId = (await prompts.question('Profile ID to review (blank to cancel): ')).trim();

  if (profileId.length === 0) {
    writeLine(io.output, 'Review cancelled.');
    return;
  }

  const lookup = dependencies.getProfileById(profileId);
  if (lookup.kind === 'not-found') {
    writeLine(io.output, 'No profile was found for that ID.');
    return;
  }
  if (lookup.kind === 'state-unavailable') {
    writeLine(io.output, 'The profile exists but its current state is unavailable.');
    return;
  }

  writeLine(io.output, `\n${formatProfile(lookup.snapshot)}`);

  const decision = (
    await prompts.question('Decision value (validated by Application, e.g. approved): ')
  ).trim();
  const reasonCode = (await prompts.question('Reason code: ')).trim();
  const note = await prompts.question('Note (optional): ');
  const decidedBy = await prompts.question('Reviewer: ');
  const updated = dependencies.recordReviewDecision({
    id: randomUUID(),
    profileId: lookup.snapshot.profile.id,
    decision,
    reasonCode,
    ...(note.trim().length > 0 ? { note } : {}),
    decidedBy,
    decidedAt: new Date().toISOString(),
  });

  writeLine(io.output, `Review decision recorded. ${formatProfile(updated)}`);
}

async function registerManualProfile(
  prompts: ReturnType<typeof createInterface>,
  dependencies: CliInteractiveDependencies,
  io: CliIo,
): Promise<void> {
  const platform = (await prompts.question('Platform (facebook/instagram/threads): ')).trim();
  const kind = (
    await prompts.question('Stable identity kind (external-id/canonical-url): ')
  ).trim();
  const value = (await prompts.question('Stable identity value: ')).trim();
  const username = (await prompts.question('Username alias (optional): ')).trim();
  if (kind !== 'external-id' && kind !== 'canonical-url') {
    throw new Error('Stable identity kind must be external-id or canonical-url.');
  }

  const command: RegisterManualProfileCommand = {
    profileId: `manual:${randomUUID()}`,
    platform,
    identity: { kind, value },
    ...(username.length === 0 ? {} : { username }),
    occurredAt: new Date().toISOString(),
  };
  const result = dependencies.registerManualProfile(command);

  writeLine(
    io.output,
    `Profile ${result.identityResolution === 'created' ? 'registered' : 'already existed'}: ${formatProfile(result.profile)}`,
  );
}

async function importSimulatedProfiles(
  dependencies: CliInteractiveDependencies,
  io: CliIo,
): Promise<void> {
  const results = dependencies.discoverSimulatedProfiles();

  if (results.length === 0) {
    writeLine(io.output, 'The simulated source returned no profiles.');
    return;
  }

  writeLine(io.output, `Imported ${results.length} simulated profile snapshot(s):`);
  for (const result of results) {
    writeLine(
      io.output,
      `  ${result.change} (${result.identityResolution}) — ${formatProfile(result.profile)}`,
    );
  }
}

async function showProfile(
  prompts: ReturnType<typeof createInterface>,
  dependencies: CliInteractiveDependencies,
  io: CliIo,
): Promise<void> {
  const profileId = (await prompts.question('Profile ID (blank to cancel): ')).trim();

  if (profileId.length === 0) {
    writeLine(io.output, 'Profile lookup cancelled.');
    return;
  }

  const lookup = dependencies.getProfileById(profileId);
  if (lookup.kind === 'not-found') {
    writeLine(io.output, 'No profile was found for that ID.');
    return;
  }
  if (lookup.kind === 'state-unavailable') {
    writeLine(io.output, 'The profile exists but its current state is unavailable.');
    return;
  }

  writeLine(io.output, formatProfile(lookup.snapshot));
}

async function runContactMenu(
  prompts: ReturnType<typeof createInterface>,
  dependencies: CliInteractiveDependencies,
  io: CliIo,
): Promise<number> {
  while (true) {
    writeLine(
      io.output,
      `\nContact interactions
  1. Record manually initiated outbound request
  2. Record manual connection
  3. Cancel contact request
  4. Establish connection
  5. Start conversation
  0. Back`,
    );
    const choice = (await prompts.question('Choose an option: ')).trim();

    switch (choice) {
      case '1':
        {
          const actionExitCode = await runAction(
            () => startContact(prompts, dependencies, io, 'outbound'),
            io,
          );
          if (actionExitCode !== 0) {
            return actionExitCode;
          }
        }
        break;
      case '2':
        {
          const actionExitCode = await runAction(
            () => startContact(prompts, dependencies, io, 'manual'),
            io,
          );
          if (actionExitCode !== 0) {
            return actionExitCode;
          }
        }
        break;
      case '3':
        {
          const actionExitCode = await runAction(
            () => transitionContact(prompts, dependencies, io, 'cancelContactRequest'),
            io,
          );
          if (actionExitCode !== 0) {
            return actionExitCode;
          }
        }
        break;
      case '4':
        {
          const actionExitCode = await runAction(
            () => transitionContact(prompts, dependencies, io, 'establishContactConnection'),
            io,
          );
          if (actionExitCode !== 0) {
            return actionExitCode;
          }
        }
        break;
      case '5':
        {
          const actionExitCode = await runAction(
            () => transitionContact(prompts, dependencies, io, 'startContactConversation'),
            io,
          );
          if (actionExitCode !== 0) {
            return actionExitCode;
          }
        }
        break;
      case '0':
      case '':
        return 0;
      default:
        writeLine(io.output, 'Choose 1, 2, 3, 4, 5, or 0.');
    }
  }
}

async function startContact(
  prompts: ReturnType<typeof createInterface>,
  dependencies: CliInteractiveDependencies,
  io: CliIo,
  kind: 'outbound' | 'manual',
): Promise<void> {
  const profileId = (await prompts.question('Profile ID (blank to cancel): ')).trim();

  if (profileId.length === 0) {
    writeLine(io.output, 'Contact action cancelled.');
    return;
  }

  const initiatedBy = await prompts.question('Initiated by: ');
  const fields: CliContactCommandFields = {
    profileId,
    interactionId: randomUUID(),
    initiatedBy,
    occurredAt: new Date().toISOString(),
  };
  const interaction =
    kind === 'outbound'
      ? dependencies.startOutboundRequest(fields)
      : dependencies.recordManualConnection(fields);

  writeLine(io.output, `Contact interaction recorded: ${formatContactInteraction(interaction)}`);
}

async function transitionContact(
  prompts: ReturnType<typeof createInterface>,
  dependencies: CliInteractiveDependencies,
  io: CliIo,
  transition: 'cancelContactRequest' | 'establishContactConnection' | 'startContactConversation',
): Promise<void> {
  const interactionId = (await prompts.question('Interaction ID (blank to cancel): ')).trim();

  if (interactionId.length === 0) {
    writeLine(io.output, 'Contact transition cancelled.');
    return;
  }

  const occurredAtInput = (
    await prompts.question('Occurred at (ISO timestamp, blank for now): ')
  ).trim();
  const recordedBy = await prompts.question('Recorded by (optional): ');
  const fields: CliContactTransitionFields = {
    interactionId,
    occurredAt: occurredAtInput.length > 0 ? occurredAtInput : new Date().toISOString(),
    ...(recordedBy.trim().length > 0 ? { recordedBy } : {}),
  };
  const interaction = dependencies[transition](fields);

  writeLine(io.output, `Contact interaction updated: ${formatContactInteraction(interaction)}`);
}

async function showContactHistory(
  prompts: ReturnType<typeof createInterface>,
  dependencies: CliInteractiveDependencies,
  io: CliIo,
): Promise<void> {
  const profileId = (await prompts.question('Profile ID (blank to cancel): ')).trim();

  if (profileId.length === 0) {
    writeLine(io.output, 'History lookup cancelled.');
    return;
  }

  const history = dependencies.getContactHistory(profileId);

  if (history.length === 0) {
    writeLine(io.output, 'No contact history was found for that profile.');
    return;
  }

  writeLine(io.output, `\nContact history for ${profileId}:`);
  for (const interaction of history) {
    writeLine(io.output, formatContactInteraction(interaction));
  }
}

async function runAction(action: () => void | Promise<void>, io: CliIo): Promise<number> {
  try {
    await action();
    return 0;
  } catch (error) {
    writeLine(io.errorOutput, `Action failed: ${errorMessage(error)}`);
    return 1;
  }
}

function formatProfile(snapshot: ProfileSnapshot): string {
  const { profile } = snapshot;
  const identity = profile.identity;
  const lines = [
    `${profile.id} — ${identity.platform.value}:${identity.kind}:${identity.identifier} — review=${profile.reviewStatus}`,
  ];
  const decisions =
    snapshot.reviewHistory.kind === 'complete'
      ? profile.review.history
      : snapshot.reviewHistory.kind === 'incomplete'
        ? snapshot.reviewHistory.availableDecisions
        : [];

  if (snapshot.reviewHistory.kind === 'projection-restored') {
    lines.push('  review history: unavailable (projection restored)');
  } else {
    lines.push(`  review history: ${snapshot.reviewHistory.kind}`);
    for (const decision of decisions) {
      lines.push(
        `  ${decision.decidedAt} ${decision.decision} (${decision.reasonCode}) by ${decision.decidedBy}`,
      );
    }
  }

  for (const alias of profile.aliases) {
    lines.push(`  alias: ${alias.platform.value}:${alias.type}=${alias.value}`);
  }

  return lines.join('\n');
}

function formatContactInteraction(interaction: CliContactInteractionView): string {
  const lines = [
    `${interaction.id} — profile=${interaction.profileId} — ${interaction.type} — ${interaction.status}`,
  ];

  for (const change of interaction.history) {
    lines.push(`  ${change.occurredAt} ${change.status} (by ${change.recordedBy})`);
  }

  return lines.join('\n');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function writeLine(output: NodeJS.WritableStream, value = ''): void {
  output.write(`${value}\n`);
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = ['Social Discovery Assistant — Doctor'];

  for (const check of report.checks) {
    const marker =
      check.status === 'ok' ? '[OK]' : check.status === 'warning' ? '[WARN]' : '[FAIL]';
    lines.push(`${marker} ${check.name}: ${check.detail}`);
  }

  return `${lines.join('\n')}\n`;
}
