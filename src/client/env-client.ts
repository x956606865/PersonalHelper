import { envChangedSchema } from '../contracts/env';
import type { EnvClient } from '../contracts/env';
import { isEnvMutation, parseEnvReply, validateEnvInput } from '../contracts/env-wire';
import type { EnvWireOperation } from '../contracts/env-wire';
import type { Result } from '../contracts/result';

export function createEnvClient(transport: {
  invoke(operation: EnvWireOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (event: unknown) => void): () => void;
}): EnvClient {
  async function request<T>(operation: EnvWireOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateEnvInput(operation, input);
    if (!parsed.ok) return parsed;
    const bound = structuredClone(parsed.value);
    const operationId = operation === 'env.commit' ? (bound as { operationId: string }).operationId : undefined;
    const interrupted = (): Result<T> => isEnvMutation(operation)
      ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown',
        message: '无法确认 Env 修改结果，请按原 ID 重新读取，不要直接重发。',
        ...(operationId === undefined ? {} : { operationId }),
      } }
      : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed',
        message: 'Env 能力暂不可用。' } };
    try {
      const result = parseEnvReply(operation, await transport.invoke(operation, structuredClone(bound)), bound);
      if (!result) return interrupted();
      if (!result.ok && result.error.code === 'OUTCOME_UNKNOWN' && operationId !== undefined)
        return { ok: false, error: { ...result.error, operationId } };
      return result as Result<T>;
    } catch { return interrupted(); }
  }
  return {
    chooseTarget: input => request('env.chooseTarget', input),
    registerTarget: input => request('env.registerTarget', input),
    listTargets: input => request('env.listTargets', input),
    getTarget: input => request('env.getTarget', input),
    listPresets: input => request('env.listPresets', input),
    savePreset: input => request('env.savePreset', input),
    deletePreset: input => request('env.deletePreset', input),
    listConfigs: input => request('env.listConfigs', input),
    createConfig: input => request('env.createConfig', input),
    updateConfig: input => request('env.updateConfig', input),
    deleteConfig: input => request('env.deleteConfig', input),
    getPreferences: () => request('env.getPreferences', {}),
    setPreferences: input => request('env.setPreferences', input),
    prepareApply: input => request('env.prepareApply', input),
    prepareRestore: input => request('env.prepareRestore', input),
    commit: input => request('env.commit', input),
    observe: input => request('env.observe', input),
    importObserved: input => request('env.importObserved', input),
    ignoreObserved: input => request('env.ignoreObserved', input),
    getOperation: input => request('env.getOperation', input),
    subscribe: listener => transport.onChanged(raw => {
      const event = envChangedSchema.safeParse(raw);
      if (!event.success) return;
      try { listener(event.data); } catch {}
    }),
  };
}
