import type { DoctorReport } from '../../application/dto/doctor-report.js';

export type CliCommand =
  | { readonly type: 'help' }
  | { readonly type: 'version' }
  | { readonly type: 'doctor' }
  | { readonly type: 'migrate' }
  | { readonly type: 'unknown'; readonly input: string };

export interface CliDependencies {
  readonly version: string;
  readonly executeDoctor: () => DoctorReport;
  readonly migrate: () => number;
}

const HELP_TEXT = `Social Discovery Assistant

Usage:
  social-discovery-assistant [--help] [--version]
  social-discovery-assistant doctor
  social-discovery-assistant db:migrate

Commands:
  doctor       Check Node.js, configuration, data path, SQLite and migrations
  db:migrate   Apply pending local SQLite migrations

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
    case 'unknown':
      process.stderr.write(`Unknown command: ${command.input}\n\n${HELP_TEXT}`);
      return 2;
  }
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
