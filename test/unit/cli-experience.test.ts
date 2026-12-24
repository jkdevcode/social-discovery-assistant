import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { ProfileLookupResult } from '../../src/application/dto/profile-snapshot.js';
import {
  runInteractiveCli,
  type CliInteractiveDependencies,
  type CliIo,
} from '../../src/presentation/cli/cli.js';

describe('interactive CLI experience', () => {
  it('registers a manually entered stable profile identity through the injected callback', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const errorOutput = new PassThrough();
    const registered: unknown[] = [];
    const dependencies: CliInteractiveDependencies = {
      ...createDependencies(),
      registerManualProfile: (command) => {
        registered.push(command);
        return {
          identityResolution: 'created',
          profile: {
            profile: {
              id: command.profileId,
              identity: {
                platform: { value: command.platform },
                kind: command.identity.kind,
                identifier: command.identity.value,
              },
              reviewStatus: 'pending-review',
              aliases: [],
            },
            reviewHistory: { kind: 'projection-restored' },
          } as never,
        };
      },
    };
    const outputText = capture(output);
    const errorText = capture(errorOutput);
    answerPrompts(input, output, [
      ['Platform (facebook/instagram/threads): ', 'threads'],
      ['Stable identity kind (external-id/canonical-url): ', 'external-id'],
      ['Stable identity value: ', 'stable-thread-id'],
      ['Username alias (optional): ', 'manual_alias'],
    ]);
    const io: CliIo = { input, output, errorOutput };
    const run = runInteractiveCli({ type: 'register' }, dependencies, io);

    expect(await run).toBe(0);
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({
      platform: 'threads',
      identity: { kind: 'external-id', value: 'stable-thread-id' },
      username: 'manual_alias',
    });
    expect(outputText()).toContain('Profile registered');
    expect(errorText()).toBe('');
  });

  it('reviews a profile by ID without assuming a global profile list', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const errorOutput = new PassThrough();
    const decisions: unknown[] = [];
    const dependencies: CliInteractiveDependencies = {
      ...createDependencies(),
      getProfileById: (profileId) =>
        profileId === 'profile-for-review' ? createFoundProfile(profileId) : { kind: 'not-found' },
      recordReviewDecision: (fields) => {
        decisions.push(fields);
        return createFoundProfile(fields.profileId).snapshot;
      },
    };
    const outputText = capture(output);
    answerPrompts(input, output, [
      ['Profile ID to review (blank to cancel): ', 'profile-for-review'],
      ['Decision value (validated by Application, e.g. approved): ', '  approved  '],
      ['Reason code: ', ' relevant '],
      ['Note (optional): ', 'Looks appropriate'],
      ['Reviewer: ', 'reviewer-1'],
    ]);
    const io: CliIo = { input, output, errorOutput };
    const run = runInteractiveCli({ type: 'review' }, dependencies, io);

    expect(await run).toBe(0);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      profileId: 'profile-for-review',
      decision: 'approved',
      reasonCode: 'relevant',
    });
    expect(outputText()).toContain('Review decision recorded.');
  });

  it('returns a failed action code from the main menu', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const errorOutput = new PassThrough();
    const dependencies: CliInteractiveDependencies = {
      ...createDependencies(),
      discoverSimulatedProfiles: () => {
        throw new Error('discovery failed');
      },
    };
    const errorText = capture(errorOutput);
    answerPrompts(input, output, [['Choose an option: ', '2']]);

    const exitCode = await runInteractiveCli({ type: 'menu' }, dependencies, {
      input,
      output,
      errorOutput,
    });

    expect(exitCode).toBe(1);
    expect(errorText()).toContain('Action failed: discovery failed');
  });

  it('keeps successful main-menu actions at exit code 0', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const errorOutput = new PassThrough();
    const dependencies: CliInteractiveDependencies = {
      ...createDependencies(),
      discoverSimulatedProfiles: () => [],
    };
    const outputText = capture(output);
    const errorText = capture(errorOutput);
    answerPrompts(input, output, [
      ['Choose an option: ', '2'],
      ['Choose an option: ', '0'],
    ]);

    const exitCode = await runInteractiveCli({ type: 'menu' }, dependencies, {
      input,
      output,
      errorOutput,
    });

    expect(exitCode).toBe(0);
    expect(outputText()).toContain('The simulated source returned no profiles.');
    expect(errorText()).toBe('');
  });

  it('returns a failed action code from the contact menu', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const errorOutput = new PassThrough();
    const dependencies: CliInteractiveDependencies = {
      ...createDependencies(),
      startOutboundRequest: () => {
        throw new Error('outbound request failed');
      },
    };
    const errorText = capture(errorOutput);
    answerPrompts(input, output, [
      ['Choose an option: ', '1'],
      ['Profile ID (blank to cancel): ', 'profile-for-contact'],
      ['Initiated by: ', 'operator-1'],
    ]);

    const exitCode = await runInteractiveCli({ type: 'contacts' }, dependencies, {
      input,
      output,
      errorOutput,
    });

    expect(exitCode).toBe(1);
    expect(errorText()).toContain('Action failed: outbound request failed');
  });

  it('keeps successful contact-menu actions at exit code 0', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const errorOutput = new PassThrough();
    const dependencies: CliInteractiveDependencies = {
      ...createDependencies(),
      recordManualConnection: (fields) => ({
        id: fields.interactionId,
        profileId: fields.profileId,
        type: 'manual-connection',
        status: 'connection-established',
        initiatedBy: fields.initiatedBy,
        startedAt: fields.occurredAt,
        updatedAt: fields.occurredAt,
        history: [
          {
            status: 'connection-established',
            occurredAt: fields.occurredAt,
            recordedBy: fields.initiatedBy,
          },
        ],
      }),
    };
    const outputText = capture(output);
    const errorText = capture(errorOutput);
    answerPrompts(input, output, [
      ['Choose an option: ', '2'],
      ['Profile ID (blank to cancel): ', 'profile-for-contact'],
      ['Initiated by: ', 'operator-1'],
      ['Choose an option: ', '0'],
    ]);

    const exitCode = await runInteractiveCli({ type: 'contacts' }, dependencies, {
      input,
      output,
      errorOutput,
    });

    expect(exitCode).toBe(0);
    expect(outputText()).toContain('Contact interaction recorded:');
    expect(errorText()).toBe('');
  });
});

function createDependencies(): CliInteractiveDependencies {
  const unavailable = (): never => {
    throw new Error('Unexpected callback invocation.');
  };

  return {
    version: 'test',
    executeDoctor: unavailable,
    migrate: unavailable,
    getProfileById: unavailable,
    registerManualProfile: unavailable,
    discoverSimulatedProfiles: unavailable,
    recordReviewDecision: unavailable,
    startOutboundRequest: unavailable,
    recordManualConnection: unavailable,
    cancelContactRequest: unavailable,
    establishContactConnection: unavailable,
    startContactConversation: unavailable,
    getContactHistory: unavailable,
  };
}

function createFoundProfile(profileId: string): Extract<ProfileLookupResult, { kind: 'found' }> {
  return {
    kind: 'found',
    snapshot: {
      profile: {
        id: profileId,
        identity: {
          platform: { value: 'instagram' },
          kind: 'external-id',
          identifier: 'stable-id',
        },
        reviewStatus: 'pending-review',
        aliases: [],
      },
      reviewHistory: { kind: 'projection-restored' },
    } as never,
  };
}

function capture(stream: PassThrough): () => string {
  let value = '';
  stream.on('data', (chunk: Buffer) => {
    value += chunk.toString('utf8');
  });
  return () => value;
}

function answerPrompts(
  input: PassThrough,
  output: PassThrough,
  responses: readonly (readonly [prompt: string, answer: string])[],
): void {
  const answered = new Set<number>();
  let outputSoFar = '';
  let promptSearchOffset = 0;

  output.on('data', (chunk: Buffer) => {
    outputSoFar += chunk.toString('utf8');
    while (answered.size < responses.length) {
      const index = answered.size;
      const response = responses[index];
      if (response === undefined) {
        return;
      }
      const promptIndex = outputSoFar.indexOf(response[0], promptSearchOffset);
      if (promptIndex < 0) {
        return;
      }
      promptSearchOffset = promptIndex + response[0].length;
      answered.add(index);
      input.write(`${response[1]}\n`);
    }
  });
}
