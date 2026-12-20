import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import packageJson from '../package.json' with { type: 'json' };
import { createContainer } from './bootstrap/container.js';
import { loadConfig } from './infrastructure/config/config.js';
import { ConfigurationError } from './infrastructure/errors/configuration-error.js';
import { InfrastructureError } from './infrastructure/errors/infrastructure-error.js';
import { runCli, parseCliCommand } from './presentation/cli/cli.js';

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

function main(arguments_: readonly string[]): number {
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

  if (command.type !== 'doctor' && command.type !== 'migrate') {
    return runCli(command, baseDependencies);
  }

  let container: ReturnType<typeof createContainer> | undefined;
  let exitCode = 1;

  try {
    loadOptionalEnvironmentFile();
    const activeContainer = createContainer(loadConfig());
    container = activeContainer;

    exitCode = runCli(command, {
      version: packageJson.version,
      executeDoctor: () => activeContainer.doctor.execute(),
      migrate: () => activeContainer.migrations.migrateUp(),
    });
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

process.exitCode = main(process.argv.slice(2));
