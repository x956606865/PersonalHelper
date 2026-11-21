// KTD8 / SERVICE-R35—R37: every quit entry (window close, ⌘Q, Dock, menu bar) ends up here once.
export const QUIT_STOP_DEADLINE_MS = 10_000;

export interface OwnedProcessSummary { projectName: string; name: string; orphan: boolean }
export interface QuitCoordinatorPorts {
  /** Live runs, running actions and unresolved orphans, read when quitting starts. */
  owned(): Promise<OwnedProcessSummary[]>;
  /** Only an explicit stop-and-quit choice returns true. */
  confirm(owned: OwnedProcessSummary[]): Promise<boolean>;
  setQuitting(quitting: boolean): void;
  stopAll(deadlineMs: number): Promise<void>;
  /** The pre-existing shutdown: hosts, Worker and database. */
  close(): Promise<number>;
  exit(code: number): void;
}

export class QuitCoordinator {
  private phase: 'idle' | 'confirming' | 'closing' = 'idle';
  private systemShutdown = false;
  constructor(private readonly ports: QuitCoordinatorPorts, private readonly deadlineMs = QUIT_STOP_DEADLINE_MS) {}

  /** Shutdown or logout must not wait on a dialog nobody may answer (SERVICE-R36). */
  markSystemShutdown(): void { this.systemShutdown = true; }

  get closing(): boolean { return this.phase === 'closing'; }

  /** Called from `before-quit` after preventDefault. Re-entrant calls during a dialog or shutdown are ignored. */
  async request(): Promise<void> {
    if (this.phase !== 'idle') return;
    this.phase = 'confirming';
    // New starts are refused from the moment the question is asked.
    this.ports.setQuitting(true);
    try {
      if (!this.systemShutdown) {
        const owned = await this.ports.owned();
        if (owned.length && !this.systemShutdown && !await this.ports.confirm(owned)) {
          this.cancel();
          return;
        }
      }
    } catch (error) {
      console.error('Could not confirm quit:', error);
      this.cancel();
      return;
    }
    let code = 0;
    try {
      this.phase = 'closing';
      // The live set is re-read inside stopAll, so a start that raced the dialog is stopped too.
      await this.ports.stopAll(this.deadlineMs);
    } catch (error) {
      console.error('Stopping services before quit failed:', error);
      code = 1;
      this.phase = 'closing';
    }
    try { code = Math.max(code, await this.ports.close()); }
    catch (error) { console.error('Shutdown failed:', error); code = 1; }
    this.ports.exit(code);
  }

  private cancel(): void {
    this.ports.setQuitting(false);
    this.phase = 'idle';
  }
}

/** Groups names by project for the dialog detail text. */
export function describeOwned(owned: readonly OwnedProcessSummary[]): string {
  const groups = new Map<string, string[]>();
  for (const item of owned) {
    const names = groups.get(item.projectName) ?? [];
    names.push(item.orphan ? `${item.name}（上次运行遗留）` : item.name);
    groups.set(item.projectName, names);
  }
  return [...groups].map(([project, names]) => `${project}\n${names.map(name => `  • ${name}`).join('\n')}`).join('\n');
}
