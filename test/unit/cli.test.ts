import { describe, expect, it } from 'vitest';
import { formatDoctorReport, parseCliCommand } from '../../src/presentation/cli/cli.js';

describe('CLI command parsing', () => {
  it('supports help, version, and doctor', () => {
    expect(parseCliCommand([])).toEqual({ type: 'help' });
    expect(parseCliCommand(['--help'])).toEqual({ type: 'help' });
    expect(parseCliCommand(['--version'])).toEqual({ type: 'version' });
    expect(parseCliCommand(['doctor'])).toEqual({ type: 'doctor' });
  });

  it('returns an explicit unknown command for unsupported input', () => {
    expect(parseCliCommand(['discover'])).toEqual({ type: 'unknown', input: 'discover' });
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
