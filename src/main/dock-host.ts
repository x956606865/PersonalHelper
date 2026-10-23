import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { DockDirectoryTarget, DockPins } from '../contracts/dock';
import { DOCK_CHANGED_CHANNEL, validateDockInput } from '../contracts/dock-wire';
import type { DockOperation, DockValue } from '../contracts/dock-wire';
import { readDockPins, writeDockPins } from './dock-store';

export interface DockHostPorts {
  file: string;
  isActiveProject(projectId: string): Promise<boolean>;
  broadcast(channel: string, payload: unknown): void;
  /** Called with the narrowed pins after every change; main creates or destroys the dock window from it. */
  onPinsChanged(projectIds: string[]): void;
  setMouseThrough(windowId: number, through: boolean): void;
  /** The target's directory when it is set and still exists on disk. */
  directoryOf(windowId: number, target: DockDirectoryTarget): Promise<string | undefined>;
  /** `shell.openPath`: resolves to an error message, or '' on success. */
  openPath(directory: string): Promise<string>;
  showProject(projectId: string): Promise<void>;
}

/** PROJECT-R35—R37: owns `project-dock.json`; pins of archived or missing projects stay on disk but are not shown. */
export class DockHost {
  private stored: Promise<string[]> | undefined;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly ports: DockHostPorts) {}

  async initialize(): Promise<void> { await this.refresh(); }

  /** Re-reads project states and tells every window; cheap enough to run on each project change. */
  async refresh(): Promise<void> {
    const pins = await this.activePins();
    this.ports.broadcast(DOCK_CHANGED_CHANNEL, pins);
    this.ports.onPinsChanged(pins.projectIds);
  }

  async request(windowId: number, fromDock: boolean, operation: DockOperation, input: unknown): Promise<Result<DockValue>> {
    const validated = validateDockInput(operation, input); if (!validated.ok) return validated;
    const value = validated.value as Record<string, unknown>;
    switch (operation) {
      case 'dock.getPins': return success(await this.activePins());
      case 'dock.setPinned': return this.setPinned(value.projectId as string, value.pinned as boolean);
      case 'dock.setMouseThrough': {
        if (!fromDock) return { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '只有边缘面板可以调用。' } };
        this.ports.setMouseThrough(windowId, value.through as boolean);
        return success({ through: value.through as boolean });
      }
      case 'dock.openDirectory': {
        const directory = await this.ports.directoryOf(windowId, value as DockDirectoryTarget);
        if (!directory) return { ok: false, error: { code: 'FILE_UNAVAILABLE', writeOutcome: 'not_committed', message: '目录不存在或还没有设置。' } };
        const failure = await this.ports.openPath(directory);
        if (failure) return { ok: false, error: { code: 'FILE_OPERATION_FAILED', writeOutcome: 'not_committed', message: `没能打开目录：${failure}` } };
        return success({ opened: true as const });
      }
      case 'dock.openInMain':
        await this.ports.showProject(value.projectId as string);
        return success({ projectId: value.projectId as string });
    }
  }

  private load(): Promise<string[]> { return this.stored ??= readDockPins(this.ports.file); }

  private async activePins(): Promise<DockPins> {
    const stored = await this.load();
    const active = await Promise.all(stored.map(id => this.ports.isActiveProject(id)));
    return { projectIds: stored.filter((_, index) => active[index]) };
  }

  private async setPinned(projectId: string, pinned: boolean): Promise<Result<DockPins>> {
    if (pinned && !await this.ports.isActiveProject(projectId))
      return { ok: false, error: { code: 'PROJECT_NOT_FOUND', projectId, writeOutcome: 'not_committed', message: '只能固定未归档的项目。' } };
    // Serialized so two quick toggles never write from the same stale list.
    const write = this.writes.then(async () => {
      const current = await this.load();
      const next = pinned ? (current.includes(projectId) ? current : [...current, projectId]) : current.filter(id => id !== projectId);
      if (next !== current) { await writeDockPins(this.ports.file, next); this.stored = Promise.resolve(next); }
    });
    this.writes = write.catch(() => undefined);
    try { await write; } catch (error) {
      console.error('Dock pins write failed:', error);
      return { ok: false, error: { code: 'FILE_OPERATION_FAILED', writeOutcome: 'not_committed', message: '固定状态没有保存，请稍后再试。' } };
    }
    await this.refresh();
    return success(await this.activePins());
  }
}
