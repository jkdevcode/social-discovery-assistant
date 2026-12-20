import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ENTRYPOINT_PATH = fileURLToPath(new URL('../../src/main.ts', import.meta.url));
const TSX_LOADER_URL = import.meta.resolve('tsx');
const SAFE_INHERITED_ENVIRONMENT_KEYS = [
  'PATH',
  'Path',
  'SYSTEMROOT',
  'SystemRoot',
  'WINDIR',
  'windir',
  'TEMP',
  'TMP',
  'TMPDIR',
] as const;

function createProcessEnvironment(
  workingDirectory: string,
  overrides: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};

  for (const key of SAFE_INHERITED_ENVIRONMENT_KEYS) {
    const value = process.env[key];

    if (value !== undefined) {
      environment[key] = value;
    }
  }

  environment.NODE_ENV = 'test';
  environment.LOG_LEVEL = 'silent';
  environment.DATABASE_PATH = join(workingDirectory, 'social-discovery.sqlite');

  for (const [key, value] of Object.entries(overrides)) {
    environment[key] = value;
  }

  return environment;
}

function runCliProcess(
  workingDirectory: string,
  arguments_: readonly string[],
  overrides: Readonly<Record<string, string>> = {},
): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, ['--import', TSX_LOADER_URL, ENTRYPOINT_PATH, ...arguments_], {
    cwd: workingDirectory,
    env: createProcessEnvironment(workingDirectory, overrides),
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  });
}

function withTemporaryWorkingDirectory(run: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'social-discovery-cli-process-'));

  try {
    run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function expectExit(result: SpawnSyncReturns<string>, expectedStatus: number): void {
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(expectedStatus);
}

describe('CLI process integration', () => {
  it('runs help and version without validating configuration or opening SQLite', () => {
    withTemporaryWorkingDirectory((directory) => {
      const help = runCliProcess(directory, ['--help'], {
        LOG_LEVEL: 'invalid-level',
      });
      const version = runCliProcess(directory, ['--version'], {
        LOG_LEVEL: 'invalid-level',
      });

      expectExit(help, 0);
      expect(help.stdout).toContain('Usage:');
      expect(help.stderr).toBe('');
      expectExit(version, 0);
      expect(version.stdout.trim()).toBe('0.1.0');
      expect(version.stderr).toBe('');
      expect(existsSync(join(directory, 'social-discovery.sqlite'))).toBe(false);
    });
  }, 30_000);

  it('runs doctor and migrations against an isolated database and releases it on exit', () => {
    withTemporaryWorkingDirectory((directory) => {
      const doctorBeforeMigration = runCliProcess(directory, ['doctor']);
      expectExit(doctorBeforeMigration, process.versions.node.startsWith('26.') ? 0 : 1);
      expect(doctorBeforeMigration.stdout).toContain('[WARN] Migrations:');

      const migrate = runCliProcess(directory, ['db:migrate']);
      expectExit(migrate, 0);
      expect(migrate.stdout).toContain('Applied 1 migration(s).');

      const doctorAfterMigration = runCliProcess(directory, ['doctor']);
      expectExit(doctorAfterMigration, process.versions.node.startsWith('26.') ? 0 : 1);
      expect(doctorAfterMigration.stdout).toContain('1/1 migration(s) applied and verified.');

      // The temporary directory is removed in the helper's finally block. On Windows this also
      // verifies that each child released its SQLite handles before exiting.
      expect(existsSync(join(directory, 'social-discovery.sqlite'))).toBe(true);
    });
  }, 30_000);

  it('returns a concise configuration error and non-zero status', () => {
    withTemporaryWorkingDirectory((directory) => {
      const result = runCliProcess(directory, ['doctor'], {
        LOG_LEVEL: 'invalid-level',
      });

      expectExit(result, 1);
      expect(result.stderr).toContain('CONFIGURATION_ERROR: Invalid application configuration');
      expect(result.stderr).not.toMatch(/^\s+at\s/m);
    });
  }, 30_000);

  it('catches a failure while loading a synthetic .env path', () => {
    withTemporaryWorkingDirectory((directory) => {
      mkdirSync(join(directory, '.env'));

      const result = runCliProcess(directory, ['doctor']);

      expectExit(result, 1);
      expect(result.stderr).toContain(
        'CONFIGURATION_ERROR: Unable to load the optional .env file.',
      );
      expect(result.stderr).not.toMatch(/^\s+at\s/m);
      expect(existsSync(join(directory, 'social-discovery.sqlite'))).toBe(false);
    });
  }, 30_000);

  it('reports an inaccessible SQLite path without leaking a stack trace', () => {
    withTemporaryWorkingDirectory((directory) => {
      const blockerPath = join(directory, 'not-a-directory');
      writeFileSync(blockerPath, 'safe test fixture', 'utf8');

      const result = runCliProcess(directory, ['doctor'], {
        DATABASE_PATH: join(blockerPath, 'database.sqlite'),
      });

      expectExit(result, 1);
      expect(result.stderr).toContain(
        'PERSISTENCE_ERROR: Unable to open or configure the SQLite database.',
      );
      expect(result.stderr).not.toMatch(/^\s+at\s/m);
    });
  }, 30_000);

  it('returns status 2 and usage text for an unknown command', () => {
    withTemporaryWorkingDirectory((directory) => {
      const result = runCliProcess(directory, ['not-a-command']);

      expectExit(result, 2);
      expect(result.stderr).toContain('Unknown command: not-a-command');
      expect(result.stderr).toContain('Usage:');
      expect(existsSync(join(directory, 'social-discovery.sqlite'))).toBe(false);
    });
  }, 30_000);
});
