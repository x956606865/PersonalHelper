/** Spike-only contract. This is not the future task/domain API. */
export const diagnosticChannels = {
  read: 'spike:diagnostics:read',
  rendered: 'spike:diagnostics:rendered',
} as const;

export interface DiagnosticCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface CoreReport {
  checks: DiagnosticCheck[];
  sqliteVersion: string;
  driverVersion: string;
  threadId: number;
  databasePath: string;
  schemaVersion: number;
  journalMode: string;
  launchNumber: number;
  persistenceToken: string;
  nativeModules: string[];
}

export interface DiagnosticReport extends CoreReport {
  checkedAt: string;
  environment: {
    electron: string;
    node: string;
    chrome: string;
    platform: string;
    arch: string;
    packaged: boolean;
    userData: string;
  };
}

export type DiagnosticResult =
  | { ok: true; report: DiagnosticReport }
  | { ok: false; error: { code: 'CORE_UNAVAILABLE'; message: string } };

export interface DiagnosticsClient {
  /** Returns the cached result of this launch's validation; does not rerun writes. */
  read(): Promise<DiagnosticResult>;
  /** Called after React commits the report/error to the DOM. */
  rendered(): Promise<void>;
}

export type WorkerMessage =
  | { kind: 'report'; report: CoreReport }
  | { kind: 'failed'; message: string };
