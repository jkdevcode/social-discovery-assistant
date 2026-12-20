import { describe, expect, it } from 'vitest';
import type { DoctorDiagnosticsPort } from '../../src/application/ports/doctor-diagnostics.js';
import { Doctor } from '../../src/application/use-cases/doctor.js';

function createDiagnostics(overrides: Partial<DoctorDiagnosticsPort> = {}): DoctorDiagnosticsPort {
  return {
    checkDataDirectory: () => undefined,
    checkDatabaseConnection: () => undefined,
    getMigrationStatus: () => ({
      applied: 1,
      pending: 0,
      total: 1,
      pendingNames: [],
      unverified: 0,
      unverifiedNames: [],
    }),
    ...overrides,
  };
}

describe('Doctor', () => {
  it('reports runtime and infrastructure checks without failing on pending migrations', () => {
    const doctor = new Doctor(
      { databasePath: 'test.sqlite', runtimeVersion: '26.15.1' },
      createDiagnostics({
        getMigrationStatus: () => ({
          applied: 0,
          pending: 1,
          total: 1,
          pendingNames: ['initial-schema'],
          unverified: 0,
          unverifiedNames: [],
        }),
      }),
    );

    const report = doctor.execute();

    expect(report.hasFailures).toBe(false);
    expect(report.checks.map((check) => check.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'warning']);
  });

  it('marks an unsupported runtime and failed dependencies as errors', () => {
    const doctor = new Doctor(
      { databasePath: 'test.sqlite', runtimeVersion: '22.14.0' },
      createDiagnostics({
        checkDatabaseConnection: () => {
          throw new Error('database unavailable');
        },
      }),
    );

    const report = doctor.execute();

    expect(report.hasFailures).toBe(true);
    expect(report.checks[0]?.detail).toMatch(/Node.js 26 is required/);
    expect(report.checks[3]?.detail).toBe('database unavailable');
  });

  it('warns when applied legacy migrations have no historical checksum', () => {
    const doctor = new Doctor(
      { databasePath: 'test.sqlite', runtimeVersion: '26.15.1' },
      createDiagnostics({
        getMigrationStatus: () => ({
          applied: 1,
          pending: 0,
          total: 1,
          pendingNames: [],
          unverified: 1,
          unverifiedNames: ['legacy-schema'],
        }),
      }),
    );

    const report = doctor.execute();

    expect(report.hasFailures).toBe(false);
    expect(report.checks.at(-1)?.status).toBe('warning');
    expect(report.checks.at(-1)?.detail).toContain('cannot be verified retroactively');
  });
});
