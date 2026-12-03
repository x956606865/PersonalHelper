import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';

export const ENV_CONTRACT_VERSION = '0.1.0' as const;
export const envTextSchema = z.string().refine(text => !/[\0\uD800-\uDFFF]/u.test(text), '需要不含 NUL 的有效 Unicode 文本。');
export const envNameSchema = z.string().trim().min(1);
export const envKeySchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
export const envDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const envConfigSchema = z.strictObject({
  id: taskIdSchema, targetId: taskIdSchema, name: envNameSchema, text: envTextSchema, revision: revisionSchema,
});
export type EnvConfig = z.infer<typeof envConfigSchema>;
export const envSnapshotSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('present'), digest: envDigestSchema, bytes: z.number().int().nonnegative(),
    identity: z.string(), mode: z.number().int().nonnegative() }),
  z.strictObject({ state: z.literal('missing') }),
  z.strictObject({ state: z.literal('unavailable'), reason: z.enum(['permission', 'path_changed', 'unsupported', 'io', 'encoding']) }),
]);
export type EnvSnapshot = z.infer<typeof envSnapshotSchema>;
export const envOriginalSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('present'), digest: envDigestSchema, bytes: z.number().int().nonnegative() }),
  z.strictObject({ state: z.literal('absent-at-registration') }),
  z.strictObject({ state: z.literal('pending') }),
]);
export const envTargetSchema = z.strictObject({
  id: taskIdSchema, projectId: taskIdSchema, displayPath: z.string(), revision: revisionSchema,
  initialization: z.enum(['pending', 'ready', 'fault']), original: envOriginalSchema,
  observationRevision: revisionSchema, observed: envSnapshotSchema, externalChange: z.boolean(),
  ignoredObservationRevision: revisionSchema.nullable(), observationDegraded: z.boolean(),
});
export type EnvTarget = z.infer<typeof envTargetSchema>;
export const envPreferencesSchema = z.strictObject({ laterWins: z.boolean(), revision: revisionSchema });
export type EnvPreferences = z.infer<typeof envPreferencesSchema>;
export const envSourceSchema = z.strictObject({ configId: taskIdSchema, revision: revisionSchema, occurrenceId: z.string().min(1) });
export const envChoiceSchema = envSourceSchema.extend({ key: envKeySchema });
export type EnvChoice = z.infer<typeof envChoiceSchema>;
export const envConflictSchema = z.strictObject({ key: envKeySchema, sources: z.array(envSourceSchema).min(2) });
export type EnvConflict = z.infer<typeof envConflictSchema>;
export const envDiagnosticSchema = z.strictObject({
  severity: z.enum(['error', 'warning']), line: z.number().int().min(1), start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(), message: z.string(),
});
export type EnvDiagnostic = z.infer<typeof envDiagnosticSchema>;
export const ENV_METADATA_NOTICE = 'Replaces inode; preserves rwx only, not ACLs or extended attributes.' as const;
export const envPreparationSchema = z.strictObject({
  id: taskIdSchema, targetId: taskIdSchema, kind: z.enum(['apply', 'restore']), text: envTextSchema.nullable(),
  conflicts: z.array(envConflictSchema), diagnostics: z.array(envDiagnosticSchema), ready: z.boolean(),
  observationRevision: revisionSchema, snapshot: envSnapshotSchema,
  requiresOverwrite: z.boolean(),
  metadataNotice: z.literal(ENV_METADATA_NOTICE),
}).refine(value => !value.ready || (value.text !== null && !value.requiresOverwrite));
export type EnvPreparation = z.infer<typeof envPreparationSchema>;
export const envOperationSchema = z.strictObject({
  id: taskIdSchema, targetId: taskIdSchema, preparationId: taskIdSchema, kind: z.enum(['apply', 'restore']),
  outcome: z.enum(['pending', 'committed', 'not_committed', 'unknown']), changed: z.boolean().nullable(),
  current: z.enum(['matchesIntended', 'matchesBefore', 'different', 'missing', 'unavailable']),
}).refine(value => value.outcome === 'committed' ? value.changed !== null : value.changed === null);
export type EnvOperation = z.infer<typeof envOperationSchema>;
export const envChangedSchema = z.strictObject({
  type: z.literal('env.changed'), targetId: taskIdSchema.nullable(), revision: revisionSchema,
  reason: z.enum(['registered', 'config', 'preferences', 'preset', 'observation', 'applied', 'restored', 'applied-record', 'imported', 'ignored']),
});
export type EnvChanged = z.infer<typeof envChangedSchema>;
export const envSelectionSchema = z.strictObject({
  canceled: z.boolean(), selectionId: taskIdSchema.nullable(), displayPath: z.string().nullable(),
}).refine(value => value.canceled ? value.selectionId === null && value.displayPath === null
  : value.selectionId !== null && value.displayPath !== null);
export type EnvSelection = z.infer<typeof envSelectionSchema>;
/** `projectId` opens the dialog at that project's home directory (PROJECT-R32). */
export const chooseEnvTargetSchema = z.strictObject({ mode: z.enum(['existing', 'new']), projectId: taskIdSchema.optional() });
export const registerEnvTargetSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema, selectionId: taskIdSchema });
export const envTargetLookupSchema = z.strictObject({ targetId: taskIdSchema });
export const listEnvTargetsSchema = z.strictObject({ projectId: taskIdSchema });
export const createEnvConfigSchema = z.strictObject({ id: taskIdSchema, targetId: taskIdSchema, name: envNameSchema, text: envTextSchema });
export const updateEnvConfigSchema = z.strictObject({
  id: taskIdSchema, expectedRevision: revisionSchema,
  changes: z.strictObject({ name: envNameSchema.optional(), text: envTextSchema.optional() })
    .refine(changes => changes.name !== undefined || changes.text !== undefined),
});
export const deleteEnvConfigSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema });
export const setEnvPreferencesSchema = z.strictObject({ expectedRevision: revisionSchema, laterWins: z.boolean() });
export const envConfigRefSchema = z.strictObject({ id: taskIdSchema, revision: revisionSchema });
const presetFields = {
  id: taskIdSchema, targetId: taskIdSchema, name: envNameSchema,
  configIds: z.array(taskIdSchema).min(1).refine(ids => new Set(ids).size === ids.length),
  sources: z.array(z.strictObject({ key: envKeySchema, configId: taskIdSchema })),
};
const validPresetSources = (p: { configIds: string[]; sources: { key: string; configId: string }[] }) =>
  new Set(p.sources.map(s => s.key)).size === p.sources.length && p.sources.every(s => p.configIds.includes(s.configId));
export const envPresetSchema = z.strictObject({ ...presetFields, revision: revisionSchema }).refine(validPresetSources);
export type EnvPreset = z.infer<typeof envPresetSchema>;
export const saveEnvPresetSchema = z.strictObject({ ...presetFields, expectedRevision: revisionSchema.nullable() }).refine(validPresetSources);
export const deleteEnvPresetSchema = z.strictObject({ id: taskIdSchema, targetId: taskIdSchema, expectedRevision: revisionSchema });
export const prepareEnvApplySchema = z.strictObject({
  targetId: taskIdSchema, configs: z.array(envConfigRefSchema).min(1)
    .refine(configs => new Set(configs.map(c => c.id)).size === configs.length),
  explicitConflicts: z.literal(true).optional(),
  preferenceRevision: revisionSchema, choices: z.array(envChoiceSchema),
  overwriteObservationRevision: revisionSchema.optional(),
});
export const prepareEnvRestoreSchema = envTargetLookupSchema.extend({ overwriteObservationRevision: revisionSchema.optional() });
export const commitEnvSchema = z.strictObject({ operationId: taskIdSchema, preparationId: taskIdSchema });
export const importObservedEnvSchema = z.strictObject({
  targetId: taskIdSchema, observationRevision: revisionSchema, configId: taskIdSchema,
});
export const ignoreObservedEnvSchema = z.strictObject({ targetId: taskIdSchema, observationRevision: revisionSchema });
export const envObservedSchema = z.strictObject({ target: envTargetSchema, text: envTextSchema.nullable() });
export type EnvObserved = z.infer<typeof envObservedSchema>;

export interface EnvClient {
  chooseTarget(input: z.input<typeof chooseEnvTargetSchema>): Promise<Result<EnvSelection>>;
  registerTarget(input: z.input<typeof registerEnvTargetSchema>): Promise<Result<EnvTarget>>;
  listTargets(input: z.input<typeof listEnvTargetsSchema>): Promise<Result<EnvTarget[]>>;
  getTarget(input: z.input<typeof envTargetLookupSchema>): Promise<Result<EnvTarget>>;
  listPresets(input: { targetId: string }): Promise<Result<EnvPreset[]>>;
  savePreset(input: z.input<typeof saveEnvPresetSchema>): Promise<Result<EnvPreset>>;
  deletePreset(input: z.input<typeof deleteEnvPresetSchema>): Promise<Result<{ id: string; targetId: string }>>;
  listConfigs(input: z.input<typeof envTargetLookupSchema>): Promise<Result<EnvConfig[]>>;
  createConfig(input: z.input<typeof createEnvConfigSchema>): Promise<Result<EnvConfig>>;
  updateConfig(input: z.input<typeof updateEnvConfigSchema>): Promise<Result<EnvConfig>>;
  deleteConfig(input: z.input<typeof deleteEnvConfigSchema>): Promise<Result<{ id: string; targetId: string }>>;
  getPreferences(): Promise<Result<EnvPreferences>>;
  setPreferences(input: z.input<typeof setEnvPreferencesSchema>): Promise<Result<EnvPreferences>>;
  prepareApply(input: z.input<typeof prepareEnvApplySchema>): Promise<Result<EnvPreparation>>;
  prepareRestore(input: z.input<typeof prepareEnvRestoreSchema>): Promise<Result<EnvPreparation>>;
  commit(input: z.input<typeof commitEnvSchema>): Promise<Result<EnvOperation>>;
  observe(input: z.input<typeof envTargetLookupSchema>): Promise<Result<EnvObserved>>;
  importObserved(input: z.input<typeof importObservedEnvSchema>): Promise<Result<EnvConfig>>;
  ignoreObserved(input: z.input<typeof ignoreObservedEnvSchema>): Promise<Result<EnvTarget>>;
  getOperation(input: { operationId: string }): Promise<Result<EnvOperation>>;
  subscribe(listener: (event: EnvChanged) => void): () => void;
}
