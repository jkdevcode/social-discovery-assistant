import type { DoctorReport, DiagnosticCheck } from '../dto/doctor-report.js';
import type { DoctorDiagnosticsPort } from '../ports/doctor-diagnostics.js';

export interface DoctorInput {
  readonly databasePath: string;
  readonly runtimeVersion: string;
}

export class Doctor {
  public constructor(
    private readonly input: DoctorInput,
    private readonly diagnostics: DoctorDiagnosticsPort,
  ) {}

  public execute(): DoctorReport {
    const checks: DiagnosticCheck[] = [
      this.checkNodeVersion(),
      { name: 'Configuration', status: 'ok', detail: 'Configuration parsed successfully.' },
      this.runCheck('Data directory', () =>
        this.diagnostics.checkDataDirectory(this.input.databasePath),
      ),
      this.runCheck('SQLite', () => this.diagnostics.checkDatabaseConnection()),
      this.checkMigrations(),
    ];

    return {
      checks,
      hasFailures: checks.some((check) => check.status === 'error'),
    };
  }

  private checkNodeVersion(): DiagnosticCheck {
    const major = Number(/^(\d+)\./.exec(this.input.runtimeVersion)?.[1]);

    return major === 26
      ? {
          name: 'Node.js',
          status: 'ok',
          detail: `${this.input.runtimeVersion} is in the required Node.js 26 major line.`,
        }
      : {
          name: 'Node.js',
          status: 'error',
          detail: `Node.js 26 is required; detected ${this.input.runtimeVersion}.`,
        };
  }

  private checkMigrations(): DiagnosticCheck {
    try {
      const status = this.diagnostics.getMigrationStatus();

      if (status.pending === 0 && status.unverified === 0) {
        return {
          name: 'Migrations',
          status: 'ok',
          detail: `${status.applied}/${status.total} migration(s) applied and verified.`,
        };
      }

      const details: string[] = [];

      if (status.pending > 0) {
        details.push(
          `${status.pending} pending (${status.pendingNames.join(', ')}); run npm run db:migrate`,
        );
      }

      if (status.unverified > 0) {
        details.push(
          `${status.unverified} legacy migration(s) have no recorded checksum and cannot be verified retroactively (${status.unverifiedNames.join(
            ', ',
          )})`,
        );
      }

      return {
        name: 'Migrations',
        status: 'warning',
        detail: details.join('; '),
      };
    } catch (error) {
      return this.failure('Migrations', error);
    }
  }

  private runCheck(name: string, check: () => void): DiagnosticCheck {
    try {
      check();
      return { name, status: 'ok', detail: 'Check passed.' };
    } catch (error) {
      return this.failure(name, error);
    }
  }

  private failure(name: string, error: unknown): DiagnosticCheck {
    const detail =
      error instanceof Error ? error.message : 'An unknown diagnostic failure occurred.';

    return { name, status: 'error', detail };
  }
}
