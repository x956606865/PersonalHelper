import { randomUUID } from 'node:crypto';
import type { Result } from '../contracts/result';
import { success } from '../contracts/result';
import * as env from '../contracts/env';
import { interruptedEnv, parseEnvCoreReply, validateEnvInput } from '../contracts/env-wire';
import type { EnvCoreOperation, EnvWireOperation, EnvWireValue } from '../contracts/env-wire';

export interface EnvWritten { kind: 'apply' | 'restore'; configs: { id: string; revision: number }[] }
export interface EnvHostPorts {
  request(operation: EnvCoreOperation, input: unknown): Promise<unknown>;
  chooseTarget(windowId: number, mode: 'existing' | 'new', projectId: string | undefined): Promise<string | null>;
  isWindowAlive(windowId: number): boolean;
  /** ENV-R20: called once an apply or restore is committed and the target holds what was written. */
  written?(targetId: string, written: EnvWritten): Promise<void>;
}
export class EnvHost {
  private closing = false;
  private readonly selections = new Map<string, { windowId: number; filename: string }>();
  /** The core keeps no record of which configs a preparation merged, so remember them until it is committed. */
  private readonly preparations = new Map<string, EnvWritten & { targetId: string }>();
  constructor(private readonly ports: EnvHostPorts) {}
  async close(): Promise<void> { this.closing = true; this.selections.clear(); this.preparations.clear(); }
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
    let result: Result<EnvWireValue> | undefined;
    try { result = parseEnvCoreReply(coreOperation, await this.ports.request(coreOperation, structuredClone(coreInput)), coreInput); }
    catch { return interruptedEnv(operation, bound); }
    if (!result) return interruptedEnv(operation, bound);
    if (result.ok) await this.track(operation, bound, result.value);
    return result;
  }

  private async track(operation: EnvWireOperation, input: unknown, value: EnvWireValue): Promise<void> {
    if (operation === 'env.prepareApply' || operation === 'env.prepareRestore') {
      const preparation = value as env.EnvPreparation;
      // A new preparation supersedes earlier ones for the same target, as it does in the core.
      for (const [id, prior] of this.preparations) if (prior.targetId === preparation.targetId) this.preparations.delete(id);
      const configs = operation === 'env.prepareApply' ? env.prepareEnvApplySchema.parse(input).configs : [];
      this.preparations.set(preparation.id, { targetId: preparation.targetId, kind: preparation.kind, configs });
    } else if (operation === 'env.commit' || operation === 'env.getOperation') {
      const result = value as env.EnvOperation;
      const prepared = this.preparations.get(result.preparationId);
      if (!prepared || result.outcome !== 'committed' || result.current !== 'matchesIntended') return;
      this.preparations.delete(result.preparationId);
      try { await this.ports.written?.(prepared.targetId, { kind: prepared.kind, configs: prepared.configs }); }
      catch (error) { console.error('Recording the applied env failed:', error); }
    }
  }
}
