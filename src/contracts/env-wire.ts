import { z } from 'zod';
import { resultSchema, taskIdSchema, validate } from './result';
import type { Result } from './result';
import * as env from './env';

export const envInputSchemas = {
  'env.chooseTarget': env.chooseEnvTargetSchema,
  'env.registerTarget': env.registerEnvTargetSchema,
  'env.listTargets': env.listEnvTargetsSchema,
  'env.getTarget': env.envTargetLookupSchema,
  'env.listPresets': env.envTargetLookupSchema,
  'env.savePreset': env.saveEnvPresetSchema,
  'env.deletePreset': env.deleteEnvPresetSchema,
  'env.listConfigs': env.envTargetLookupSchema,
  'env.createConfig': env.createEnvConfigSchema,
  'env.updateConfig': env.updateEnvConfigSchema,
  'env.deleteConfig': env.deleteEnvConfigSchema,
  'env.getPreferences': z.strictObject({}),
  'env.setPreferences': env.setEnvPreferencesSchema,
  'env.prepareApply': env.prepareEnvApplySchema,
  'env.prepareRestore': env.prepareEnvRestoreSchema,
  'env.commit': env.commitEnvSchema,
  'env.observe': env.envTargetLookupSchema,
  'env.importObserved': env.importObservedEnvSchema,
  'env.ignoreObserved': env.ignoreObservedEnvSchema,
  'env.getOperation': z.strictObject({ operationId: taskIdSchema }),
} as const;
export const envOperationNames = Object.keys(envInputSchemas) as [keyof typeof envInputSchemas, ...(keyof typeof envInputSchemas)[]];
export const envOperationNameSchema = z.enum(envOperationNames);
export type EnvWireOperation = keyof typeof envInputSchemas;
export const envChannels = Object.fromEntries(envOperationNames.map(name => [name, name.replace('env.', 'env:')])) as Record<EnvWireOperation, string>;
export const ENV_CHANGED_CHANNEL = 'env:changed';
export const envOutputSchemas = {
  'env.chooseTarget': env.envSelectionSchema,
  'env.registerTarget': env.envTargetSchema,
  'env.listTargets': z.array(env.envTargetSchema),
  'env.getTarget': env.envTargetSchema,
  'env.listPresets': z.array(env.envPresetSchema),
  'env.savePreset': env.envPresetSchema,
  'env.deletePreset': z.strictObject({ id: taskIdSchema, targetId: taskIdSchema }),
  'env.listConfigs': z.array(env.envConfigSchema),
  'env.createConfig': env.envConfigSchema,
  'env.updateConfig': env.envConfigSchema,
  'env.deleteConfig': z.strictObject({ id: taskIdSchema, targetId: taskIdSchema }),
  'env.getPreferences': env.envPreferencesSchema,
  'env.setPreferences': env.envPreferencesSchema,
  'env.prepareApply': env.envPreparationSchema,
  'env.prepareRestore': env.envPreparationSchema,
  'env.commit': env.envOperationSchema,
  'env.observe': env.envObservedSchema,
  'env.importObserved': env.envConfigSchema,
  'env.ignoreObserved': env.envTargetSchema,
  'env.getOperation': env.envOperationSchema,
} as const;
export type EnvWireValue = z.infer<(typeof envOutputSchemas)[EnvWireOperation]>;
export function validateEnvInput(operation: EnvWireOperation, input: unknown): Result<unknown> {
  return validate(envInputSchemas[operation] as z.ZodType<unknown>, input);
}
export function parseEnvReply(operation: EnvWireOperation, input: unknown, request?: unknown): Result<EnvWireValue> | undefined {
  const parsed = resultSchema(envOutputSchemas[operation] as z.ZodType<EnvWireValue>).safeParse(input);
  if (!parsed.success) return undefined;
  const reply = parsed.data;
  if (request === undefined) return reply;
  const checked = envInputSchemas[operation].safeParse(request);
  if (!checked.success) return undefined;
  const req = checked.data as Record<string, unknown>;
  if (!reply.ok) {
    if (reply.error.code === 'OUTCOME_UNKNOWN' && reply.error.operationId !== undefined && reply.error.operationId !== req.operationId)
      return undefined;
    if ('targetId' in reply.error && reply.error.targetId !== undefined && req.targetId !== undefined && reply.error.targetId !== req.targetId)
      return undefined;
    return reply;
  }
  const value = reply.value as unknown as Record<string, unknown>;
  switch (operation) {
    case 'env.listTargets': return (reply.value as env.EnvTarget[]).every(t => t.projectId === req.projectId)
      && uniqueIds(reply.value as env.EnvTarget[]) ? reply : undefined;
    case 'env.listPresets': return (reply.value as env.EnvPreset[]).every(p => p.targetId === req.targetId)
      && uniqueIds(reply.value as env.EnvPreset[]) ? reply : undefined;
    case 'env.savePreset':
    case 'env.deletePreset': if (value.id !== req.id || value.targetId !== req.targetId) return undefined; break;
    case 'env.listConfigs': return (reply.value as env.EnvConfig[]).every(c => c.targetId === req.targetId)
      && uniqueIds(reply.value as env.EnvConfig[]) ? reply : undefined;
    // Registration may return an existing owner in another project.
    case 'env.registerTarget': return reply;
    case 'env.getTarget':
    case 'env.ignoreObserved': if (value.id !== req.targetId) return undefined; break;
    case 'env.observe': if ((reply.value as env.EnvObserved).target.id !== req.targetId) return undefined; break;
    case 'env.createConfig':
      if (value.id !== req.id || value.targetId !== req.targetId || value.name !== req.name || value.text !== req.text || value.revision !== 1) return undefined;
      break;
    case 'env.updateConfig': {
      const changes = req.changes as Record<string, unknown>;
      if (value.id !== req.id || (value.revision !== req.expectedRevision && value.revision !== Number(req.expectedRevision) + 1)
        || Object.entries(changes).some(([key, v]) => value[key] !== v)) return undefined;
      break;
    }
    case 'env.deleteConfig': if (value.id !== req.id) return undefined; break;
    case 'env.setPreferences':
      if (value.laterWins !== req.laterWins || (value.revision !== req.expectedRevision && value.revision !== Number(req.expectedRevision) + 1)) return undefined;
      break;
    case 'env.prepareApply':
    case 'env.prepareRestore':
      if (value.targetId !== req.targetId || value.kind !== (operation === 'env.prepareApply' ? 'apply' : 'restore')) return undefined;
      break;
    case 'env.commit':
      if (value.id !== req.operationId || value.preparationId !== req.preparationId) return undefined;
      break;
    case 'env.getOperation': if (value.id !== req.operationId) return undefined; break;
    case 'env.importObserved': if (value.id !== req.configId || value.targetId !== req.targetId) return undefined; break;
  }
  return reply;
}
function uniqueIds(items: { id: string }[]): boolean { return new Set(items.map(item => item.id)).size === items.length; }

// Main grants native paths only after consuming a window-bound selection capability.
export const registerEnvFileSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema, sourcePath: z.string().min(1) });
export const envCoreOperationSchema = z.enum([
  'env.registerFile', 'env.refresh', ...envOperationNames.filter(name => name !== 'env.chooseTarget' && name !== 'env.registerTarget'),
]);
export type EnvCoreOperation = z.infer<typeof envCoreOperationSchema>;
export function validateEnvCoreInput(operation: EnvCoreOperation, input: unknown): Result<unknown> {
  if (operation === 'env.refresh') return validate(z.strictObject({}), input);
  return operation === 'env.registerFile' ? validate(registerEnvFileSchema, input) : validateEnvInput(operation, input);
}
export function parseEnvCoreReply(operation: EnvCoreOperation, input: unknown, request?: unknown): Result<EnvWireValue> | undefined {
  if (operation === 'env.refresh') {
    if (request !== undefined && !z.strictObject({}).safeParse(request).success) return undefined;
    const parsed = resultSchema(z.array(env.envTargetSchema)).safeParse(input);
    return parsed.success ? parsed.data : undefined;
  }
  if (operation !== 'env.registerFile') return parseEnvReply(operation, input, request);
  if (request !== undefined && !registerEnvFileSchema.safeParse(request).success) return undefined;
  const parsed = resultSchema(env.envTargetSchema).safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
const writes: readonly string[] = ['env.savePreset', 'env.deletePreset', 'env.registerFile', 'env.registerTarget', 'env.createConfig', 'env.updateConfig',
    'env.deleteConfig', 'env.setPreferences', 'env.commit', 'env.importObserved', 'env.ignoreObserved'];
export const isEnvMutation = (operation: EnvWireOperation | EnvCoreOperation): boolean => writes.includes(operation);
export function interruptedEnv(operation: EnvWireOperation | EnvCoreOperation, request?: unknown): Result<never> {
  const commit = operation === 'env.commit' ? env.commitEnvSchema.safeParse(request) : null;
  return isEnvMutation(operation) ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown',
    message: '无法确认 env 修改结果，请按原 ID 核对，不要自动重发。',
    ...(commit?.success ? { operationId: commit.data.operationId } : {}) } }
    : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: 'env 核心暂不可用。' } };
}
