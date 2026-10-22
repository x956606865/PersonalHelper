import { randomUUID } from 'node:crypto';
import type { Result } from '../contracts/result';
import { success } from '../contracts/result';
import * as env from '../contracts/env';
import { interruptedEnv, parseEnvCoreReply, validateEnvInput } from '../contracts/env-wire';
import type { EnvCoreOperation, EnvWireOperation, EnvWireValue } from '../contracts/env-wire';

export interface EnvHostPorts {
  request(operation: EnvCoreOperation, input: unknown): Promise<unknown>;
  chooseTarget(windowId: number, mode: 'existing' | 'new', projectId: string | undefined): Promise<string | null>;
  isWindowAlive(windowId: number): boolean;
}
export class EnvHost {
  private closing = false;
  private readonly selections = new Map<string, { windowId: number; filename: string }>();
  constructor(private readonly ports: EnvHostPorts) {}
  async close(): Promise<void> { this.closing = true; this.selections.clear(); }
  releaseWindow(windowId: number): void {
    for (const [id, selection] of this.selections) if (selection.windowId === windowId) this.selections.delete(id);
  }
  async request(windowId: number, operation: EnvWireOperation, input: unknown): Promise<Result<EnvWireValue>> {
    const validated = validateEnvInput(operation, input); if (!validated.ok) return validated;
    if (this.closing || !this.ports.isWindowAlive(windowId))
      return { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '窗口已关闭。' } };
    const bound = structuredClone(validated.value);
    if (operation === 'env.chooseTarget') {
      const { mode, projectId } = env.chooseEnvTargetSchema.parse(bound);
      let filename: string | null;
      try { filename = await this.ports.chooseTarget(windowId, mode, projectId); }
      catch { return { ok: false, error: { code: 'FILE_UNAVAILABLE', writeOutcome: 'not_committed', message: '文件选择器不可用。' } }; }
      if (!filename || this.closing || !this.ports.isWindowAlive(windowId))
        return success({ canceled: true, selectionId: null, displayPath: null });
      this.releaseWindow(windowId);
      const selectionId = randomUUID();
      this.selections.set(selectionId, { windowId, filename });
      return success({ canceled: false, selectionId, displayPath: filename });
    }
    let coreOperation: EnvCoreOperation, coreInput: unknown;
    if (operation === 'env.registerTarget') {
      const value = env.registerEnvTargetSchema.parse(bound), selection = this.selections.get(value.selectionId);
      if (!selection || selection.windowId !== windowId)
        return { ok: false, error: { code: 'SELECTION_EXPIRED', writeOutcome: 'not_committed', message: '请在当前窗口重新选择目标。' } };
      this.selections.delete(value.selectionId);
      coreOperation = 'env.registerFile';
      coreInput = { id: value.id, projectId: value.projectId, sourcePath: selection.filename };
    } else { coreOperation = operation; coreInput = bound; }
    try {
      const result = parseEnvCoreReply(coreOperation, await this.ports.request(coreOperation, structuredClone(coreInput)), coreInput);
      return result ?? interruptedEnv(operation, bound);
    } catch { return interruptedEnv(operation, bound); }
  }
}
