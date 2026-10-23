import { envAppliedSchema, getEnvAppliedSchema } from '../contracts/env-applied';
import type { EnvAppliedClient } from '../contracts/env-applied';
import { resultSchema, validate } from '../contracts/result';
import type { Result } from '../contracts/result';

export function createEnvAppliedClient(invoke: (input: unknown) => Promise<unknown>): EnvAppliedClient {
  const unavailable: Result<never> = { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: 'env 应用记录暂不可用。' } };
  return {
    get: async (input) => {
      const parsed = validate(getEnvAppliedSchema, input); if (!parsed.ok) return parsed;
      try {
        const reply = resultSchema(envAppliedSchema.nullable()).safeParse(await invoke(structuredClone(parsed.value)));
        return reply.success ? reply.data : unavailable;
      } catch { return unavailable; }
    },
  };
}
