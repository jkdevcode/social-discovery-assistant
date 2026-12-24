import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import packageJson from '../package.json' with { type: 'json' };
import { ReviewDecision } from './domain/entities/review-decision.js';
import { isReviewReasonCode } from './domain/enums/review-reason-code.js';
import { isReviewStatus } from './domain/enums/review-status.js';
import { createContainer } from './bootstrap/container.js';
import { loadConfig } from './infrastructure/config/config.js';
import { ConfigurationError } from './infrastructure/errors/configuration-error.js';
import { InfrastructureError } from './infrastructure/errors/infrastructure-error.js';
import {
  parseCliCommand,
  runCli,
  runInteractiveCli,
  type CliInteractiveDependencies,
} from './presentation/cli/cli.js';

function loadOptionalEnvironmentFile(): void {
  const envFilePath = resolve(process.cwd(), '.env');

  if (!existsSync(envFilePath)) {
    return;
  }

  try {
    loadEnvFile(envFilePath);
  } catch (error) {
    throw new ConfigurationError('Unable to load the optional .env file.', {
      cause: error,
    });
  }
}

async function main(arguments_: readonly string[]): Promise<number> {
  const command = parseCliCommand(arguments_);
  const baseDependencies = {
    version: packageJson.version,
    executeDoctor: () => {
      throw new Error('Doctor command was not initialized.');
    },
    migrate: () => {
      throw new Error('Migration command was not initialized.');
    },
  };

  if (command.type === 'help' || command.type === 'version' || command.type === 'unknown') {
    return runCli(command, baseDependencies);
  }

  let container: ReturnType<typeof createContainer> | undefined;
  let exitCode = 1;

  try {
    loadOptionalEnvironmentFile();
    const activeContainer = createContainer(loadConfig());
    container = activeContainer;

    if (isInteractiveCommand(command.type)) {
      exitCode = await runInteractiveCli(command, createInteractiveDependencies(activeContainer));
    } else {
      exitCode = runCli(command, {
        version: packageJson.version,
        executeDoctor: () => activeContainer.doctor.execute(),
        migrate: () => activeContainer.migrations.migrateUp(),
      });
    }
  } catch (error) {
    const code = error instanceof InfrastructureError ? error.code : 'UNEXPECTED_ERROR';
    const message =
      error instanceof Error
        ? error.message
        : 'An unexpected error occurred while running the CLI.';

    if (container !== undefined && !(error instanceof ConfigurationError)) {
      container.logger.error({ errorCode: code, err: error }, 'CLI command failed.');
    }

    process.stderr.write(`${code}: ${message}\n`);
  } finally {
    try {
      container?.close();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'An unknown database close failure occurred.';
      process.stderr.write(`PERSISTENCE_ERROR: Unable to close SQLite cleanly: ${message}\n`);
      exitCode = 1;
    }
  }

  return exitCode;
}

function isInteractiveCommand(
  type: ReturnType<typeof parseCliCommand>['type'],
): type is 'menu' | 'register' | 'discover' | 'profile' | 'review' | 'contacts' | 'history' {
  return (
    type === 'menu' ||
    type === 'register' ||
    type === 'discover' ||
    type === 'profile' ||
    type === 'review' ||
    type === 'contacts' ||
    type === 'history'
  );
}

function createInteractiveDependencies(
  container: ReturnType<typeof createContainer>,
): CliInteractiveDependencies {
  return {
    version: packageJson.version,
    executeDoctor: () => container.doctor.execute(),
    migrate: () => container.migrations.migrateUp(),
    getProfileById: (profileId) => container.getProfileById.execute(profileId),
    registerManualProfile: (command) => container.registerManualProfile.execute(command),
    discoverSimulatedProfiles: () =>
      container.discoverySource
        .discover()
        .map((command) => container.importDiscoveredProfile.execute(command)),
    recordReviewDecision: (fields) => {
      if (!isReviewStatus(fields.decision) || !isReviewReasonCode(fields.reasonCode)) {
        throw new Error('The review decision or reason code is not supported.');
      }

      return container.recordReviewDecision.execute(
        ReviewDecision.create({
          id: fields.id,
          profileId: fields.profileId,
          decision: fields.decision,
          reasonCode: fields.reasonCode,
          ...(fields.note === undefined ? {} : { note: fields.note }),
          decidedBy: fields.decidedBy,
          decidedAt: fields.decidedAt,
        }),
      );
    },
    startOutboundRequest: (command) => container.startOutboundRequest.execute(command),
    recordManualConnection: (command) => container.recordManualConnection.execute(command),
    cancelContactRequest: (command) => container.cancelContactRequest.execute(command),
    establishContactConnection: (command) => container.establishContactConnection.execute(command),
    startContactConversation: (command) => container.startContactConversation.execute(command),
    getContactHistory: (profileId) => container.getContactHistory.execute(profileId),
  };
}

process.exitCode = await main(process.argv.slice(2));
