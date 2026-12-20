export type DiagnosticStatus = 'ok' | 'warning' | 'error';

export interface DiagnosticCheck {
  readonly name: string;
  readonly status: DiagnosticStatus;
  readonly detail: string;
}

export interface DoctorReport {
  readonly checks: readonly DiagnosticCheck[];
  readonly hasFailures: boolean;
}
