import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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
const PROFILE_ID = discoveredProfileId('facebook', 'facebook-account-001');
const INSTAGRAM_PROFILE_ID = discoveredProfileId('instagram', 'instagram-account-001');

describe('CLI MVP persistence workflow', () => {
  it('imports, queries, reviews, records manual contact, reads history, and survives restart', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'social-discovery-cli-mvp-'));

    try {
      expect((await runCli(directory, ['db:migrate'])).status).toBe(0);

      const imported = await runCli(directory, ['discover']);
      expect(imported.status).toBe(0);
      expect(imported.stdout).toContain('Imported 3 simulated profile snapshot(s)');
      expect(imported.stdout).toContain(PROFILE_ID);

      const queried = await runCli(
        directory,
        ['profile'],
        [['Profile ID (blank to cancel): ', PROFILE_ID]],
      );
      expect(queried.status).toBe(0);
      expect(queried.stdout).toContain('facebook:external-id:simulated-facebook-account-001');
      expect(queried.stdout).toContain('alias: facebook:username=mvp_demo_facebook');

      const reviewed = await runCli(
        directory,
        ['review'],
        [
          ['Profile ID to review (blank to cancel): ', PROFILE_ID],
          ['Decision value (validated by Application, e.g. approved): ', '  do-not-contact  '],
          ['Reason code: ', ' contact-not-desired '],
          ['Note (optional): ', 'Do not contact'],
          ['Reviewer: ', 'operator-1'],
        ],
      );
      expect(reviewed.status).toBe(0);
      expect(reviewed.stdout).toContain('Review decision recorded.');
      expect(reviewed.stdout).toContain('review=do-not-contact');

      const manualConnection = await runCli(
        directory,
        ['contacts'],
        [
          ['Choose an option: ', '2'],
          ['Profile ID (blank to cancel): ', PROFILE_ID],
          ['Initiated by: ', 'operator-1'],
          ['Choose an option: ', '0'],
        ],
      );
      expect(manualConnection.status).toBe(0);
      expect(manualConnection.stdout).toContain('Contact interaction recorded');
      expect(manualConnection.stdout).toContain('manual-connection');

      const history = await runCli(
        directory,
        ['history'],
        [['Profile ID (blank to cancel): ', PROFILE_ID]],
      );
      expect(history.status).toBe(0);
      expect(history.stdout).toContain('Contact history for');
      expect(history.stdout).toContain('connection-established');

      // A new Node process reopens the same SQLite file and sees both projections.
      const restartedProfile = await runCli(
        directory,
        ['profile'],
        [['Profile ID (blank to cancel): ', PROFILE_ID]],
      );
      const restartedHistory = await runCli(
        directory,
        ['history'],
        [['Profile ID (blank to cancel): ', PROFILE_ID]],
      );
      expect(restartedProfile.status).toBe(0);
      expect(restartedProfile.stdout).toContain('review=do-not-contact');
      expect(restartedHistory.status).toBe(0);
      expect(restartedHistory.stdout).toContain('manual-connection');
      expect(existsSync(join(directory, 'social-discovery.sqlite'))).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it('propagates nested menu failures and preserves successful menu exit codes', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'social-discovery-cli-menu-errors-'));

    try {
      expect((await runCli(directory, ['db:migrate'])).status).toBe(0);
      expect((await runCli(directory, ['discover'])).status).toBe(0);

      const mainMenuFailure = await runCli(
        directory,
        ['menu'],
        [
          ['Choose an option: ', '4'],
          ['Profile ID to review (blank to cancel): ', PROFILE_ID],
          ['Decision value (validated by Application, e.g. approved): ', 'not-a-decision'],
          ['Reason code: ', 'other'],
          ['Note (optional): ', 'intentional error-path test'],
          ['Reviewer: ', 'operator-1'],
        ],
      );
      expect(mainMenuFailure.status).toBe(1);
      expect(mainMenuFailure.stderr).toContain(
        'Action failed: The review decision or reason code is not supported.',
      );

      const contactMenuFailure = await runCli(
        directory,
        ['contacts'],
        [
          ['Choose an option: ', '1'],
          ['Profile ID (blank to cancel): ', 'profile-does-not-exist'],
          ['Initiated by: ', 'operator-1'],
        ],
      );
      expect(contactMenuFailure.status).toBe(1);
      expect(contactMenuFailure.stderr).toContain(
        'Action failed: The profile for this contact request was not found.',
      );

      const mainMenuSuccess = await runCli(
        directory,
        ['menu'],
        [
          ['Choose an option: ', '2'],
          ['Choose an option: ', '0'],
        ],
      );
      expect(mainMenuSuccess.status).toBe(0);
      expect(mainMenuSuccess.stdout).toContain('Imported 3 simulated profile snapshot(s)');
      expect(mainMenuSuccess.stderr).toBe('');

      const contactMenuSuccess = await runCli(
        directory,
        ['contacts'],
        [
          ['Choose an option: ', '2'],
          ['Profile ID (blank to cancel): ', INSTAGRAM_PROFILE_ID],
          ['Initiated by: ', 'operator-1'],
          ['Choose an option: ', '0'],
        ],
      );
      expect(contactMenuSuccess.status).toBe(0);
      expect(contactMenuSuccess.stdout).toContain('Contact interaction recorded');
      expect(contactMenuSuccess.stdout).toContain('manual-connection');
      expect(contactMenuSuccess.stderr).toBe('');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 60_000);
});

interface CliResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runCli(
  workingDirectory: string,
  arguments_: readonly string[],
  answers: readonly (readonly [prompt: string, answer: string])[] = [],
): Promise<CliResult> {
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

  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', TSX_LOADER_URL, ENTRYPOINT_PATH, ...arguments_],
      {
        cwd: workingDirectory,
        env: environment,
        windowsHide: true,
      },
    );
    let stdout = '';
    let stderr = '';
    let answerIndex = 0;
    let promptSearchOffset = 0;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      while (answerIndex < answers.length) {
        const current = answers[answerIndex];
        if (current === undefined) {
          break;
        }
        const promptIndex = stdout.indexOf(current[0], promptSearchOffset);
        if (promptIndex < 0) {
          break;
        }
        promptSearchOffset = promptIndex + current[0].length;
        answerIndex += 1;
        child.stdin.write(`${current[1]}\n`);
        if (answerIndex === answers.length) {
          child.stdin.end();
        }
      }
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));

    if (answers.length === 0) {
      child.stdin.end();
    }
  });
}

function discoveredProfileId(platform: string, sourceRecordId: string): string {
  const sourceRecordDigest = createHash('sha256')
    .update(`simulated-mvp\u0000${sourceRecordId}`, 'utf8')
    .digest('hex');
  return `discovered:${platform}:${sourceRecordDigest}`;
}
