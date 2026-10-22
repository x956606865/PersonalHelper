import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { Project, ProjectDirectory, ProjectDirectorySelection } from '../contracts/organization';
import { interruptedProjectDirectory, parseProjectDirectoryCoreReply, validateProjectDirectoryInput } from '../contracts/project-directory-wire';
import type { ProjectDirectoryCoreOperation, ProjectDirectoryOperation, ProjectDirectoryValue, StoredProjectDirectory } from '../contracts/project-directory-wire';

export interface ProjectDirectoryHostPorts {
  request(operation: ProjectDirectoryCoreOperation, input: unknown): Promise<unknown>;
  chooseDirectory(windowId: number, defaultPath: string | undefined): Promise<string | null>;
  isWindowAlive(windowId: number): boolean;
}

const expired = <T>(): Result<T> =>
  ({ ok: false, error: { code: 'SELECTION_EXPIRED', writeOutcome: 'not_committed', message: '请在当前窗口重新选择项目目录。' } });

/** PROJECT-R34: a directory that is gone (or is now a file) keeps the setting and reports `missing`. */
export async function isDirectory(directory: string): Promise<boolean> {
  try { return (await stat(directory)).isDirectory(); } catch { return false; }
}

/** IPC boundary for project home directories (PROJECT-R31): window-bound dialog tokens; the Worker only stores paths. */
export class ProjectDirectoryHost {
  private closing = false;
  private readonly selections = new Map<string, { windowId: number; directory: string }>();

  constructor(private readonly ports: ProjectDirectoryHostPorts) {}

  close(): void { this.closing = true; this.selections.clear(); }

  releaseWindow(windowId: number): void {
    for (const [id, selection] of this.selections) if (selection.windowId === windowId) this.selections.delete(id);
  }

  /** PROJECT-R32: the directory other dialogs open at, or undefined when unset or gone. Never fails. */
  async startingPoint(projectId: string | undefined): Promise<string | undefined> {
    if (!projectId || this.closing) return undefined;
    const stored = await this.read(projectId);
    return stored.ok && stored.value.directory && await isDirectory(stored.value.directory) ? stored.value.directory : undefined;
  }

  async request(windowId: number, operation: ProjectDirectoryOperation, input: unknown): Promise<Result<ProjectDirectoryValue>> {
    const validated = validateProjectDirectoryInput(operation, input); if (!validated.ok) return validated;
    if (this.closing || !this.ports.isWindowAlive(windowId))
      return { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '窗口已关闭。' } };
    const value = structuredClone(validated.value) as Record<string, unknown>;
    try {
      switch (operation) {
        case 'projects.chooseDirectory': return await this.choose(windowId, value.projectId as string | undefined);
        case 'projects.getDirectory': {
          const stored = await this.read(value.id as string); if (!stored.ok) return stored;
          const directory = stored.value.directory;
          return success<ProjectDirectory>({ projectId: stored.value.projectId, directory,
            state: directory === null ? 'none' : await isDirectory(directory) ? 'ok' : 'missing' });
        }
        case 'projects.setDirectory': {
          let directory: string | null = null;
          if (value.selectionId !== null) {
            const selection = this.selections.get(value.selectionId as string);
            if (!selection || selection.windowId !== windowId) return expired();
            this.selections.delete(value.selectionId as string);
            directory = selection.directory;
          }
          return await this.core<Project>('projects.storeDirectory', { id: value.id, expectedRevision: value.expectedRevision, directory });
        }
      }
    } catch (error) { console.error('Project directory request failed:', error); return interruptedProjectDirectory(operation); }
  }

  private async choose(windowId: number, projectId: string | undefined): Promise<Result<ProjectDirectorySelection>> {
    let directory: string | null;
    try { directory = await this.ports.chooseDirectory(windowId, await this.startingPoint(projectId)); }
    catch { return { ok: false, error: { code: 'FILE_UNAVAILABLE', writeOutcome: 'not_committed', message: '目录选择器不可用。' } }; }
    if (!directory || !path.isAbsolute(directory) || directory.includes('\0') || this.closing || !this.ports.isWindowAlive(windowId))
      return success({ canceled: true, selectionId: null, displayPath: null });
    this.releaseWindow(windowId);
    const selectionId = randomUUID();
    this.selections.set(selectionId, { windowId, directory: path.normalize(directory) });
    return success({ canceled: false, selectionId, displayPath: path.normalize(directory) });
  }

  private read(projectId: string): Promise<Result<StoredProjectDirectory>> { return this.core('projects.readDirectory', { id: projectId }); }

  private async core<T>(operation: ProjectDirectoryCoreOperation, input: unknown): Promise<Result<T>> {
    try {
      const reply = parseProjectDirectoryCoreReply(operation, await this.ports.request(operation, structuredClone(input)), input);
      if (reply) return reply as Result<T>;
    } catch { /* fall through */ }
    return operation === 'projects.storeDirectory' ? interruptedProjectDirectory('projects.setDirectory')
      : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '任务核心暂不可用。' } };
  }
}
