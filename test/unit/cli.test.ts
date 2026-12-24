import { describe, expect, it } from 'vitest';
import { formatDoctorReport, parseCliCommand } from '../../src/presentation/cli/cli.js';

describe('CLI command parsing', () => {
  it('supports help, version, and doctor', () => {
    expect(parseCliCommand([])).toEqual({ type: 'help' });
    expect(parseCliCommand(['--help'])).toEqual({ type: 'help' });
    expect(parseCliCommand(['--version'])).toEqual({ type: 'version' });
    expect(parseCliCommand(['doctor'])).toEqual({ type: 'doctor' });
  });

  it('recognizes the MVP workflow commands and rejects unsupported input', () => {
    expect(parseCliCommand(['register'])).toEqual({ type: 'register' });
    expect(parseCliCommand(['discover'])).toEqual({ type: 'discover' });
    expect(parseCliCommand(['profile'])).toEqual({ type: 'profile' });
    expect(parseCliCommand(['not-a-command'])).toEqual({
      type: 'unknown',
      input: 'not-a-command',
    });
  });

  it('formats the doctor status without performing CLI I/O', () => {
    expect(
      formatDoctorReport({
        checks: [{ name: 'SQLite', status: 'ok', detail: 'Check passed.' }],
        hasFailures: false,
      }),
    ).toContain('[OK] SQLite: Check passed.');
  });
});
