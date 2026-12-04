import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import { serviceTunnelSchema } from './service-tunnel';
import { instantSchema } from './task-dates';

export const SERVICES_CONTRACT_VERSION = '0.2.0' as const;
export const SERVICE_LIMITS = { name: 80, command: 8000, ports: 16, actions: 32, variables: 64, variableValue: 8000, pathEntries: 16 } as const;

export const serviceNameSchema = z.string().trim().min(1).max(SERVICE_LIMITS.name);
export const serviceCommandSchema = z.string().min(1).max(SERVICE_LIMITS.command)
  .refine(text => text.trim().length > 0, '命令不能为空。')
  .refine(text => !/[\0\uD800-\uDFFF]/u.test(text), '需要不含 NUL 的有效 Unicode 文本。');
export const servicePortSchema = z.number().int().min(1).max(65535);
export const servicePortsSchema = z.array(servicePortSchema).max(SERVICE_LIMITS.ports)
  .refine(ports => new Set(ports).size === ports.length, '端口不能重复。');
export const serviceDirectorySchema = z.string().min(2).refine(path => path.startsWith('/') && !path.includes('\0'), '需要本机绝对路径。');
export const serviceActionSchema = z.strictObject({ id: taskIdSchema, name: serviceNameSchema, command: serviceCommandSchema });
export type ServiceAction = z.infer<typeof serviceActionSchema>;
export const serviceActionsSchema = z.array(serviceActionSchema).max(SERVICE_LIMITS.actions)
  .refine(actions => new Set(actions.map(action => action.id)).size === actions.length, '操作 ID 不能重复。');

/**
 * SERVICE-R38: `foreground` commands keep running and are owned by reiPanel; `background` start commands hand off to a
 * daemon and exit, so reiPanel only runs the start / stop / status commands and never signals what they leave behind.
 */
export const serviceKindSchema = z.enum(['foreground', 'background']);
export type ServiceKind = z.infer<typeof serviceKindSchema>;
/** SERVICE-R41: PATH is only changed through `path`; Electron switches must not reach user commands. */
export const serviceVariableNameSchema = z.string().max(128).regex(/^[A-Za-z_][A-Za-z0-9_]*$/, '变量名只能包含字母、数字和下划线，且不能以数字开头。')
  .refine(name => name !== 'PATH', '请在“加到 PATH 前面”里添加 PATH 目录。')
  .refine(name => !name.startsWith('ELECTRON_'), '不能设置 ELECTRON_ 开头的变量。');
export const serviceVariableSchema = z.strictObject({ name: serviceVariableNameSchema,
  value: z.string().max(SERVICE_LIMITS.variableValue).refine(text => !/[\0\uD800-\uDFFF]/u.test(text), '需要不含 NUL 的有效 Unicode 文本。') });
/** Relative entries resolve against the service directory; `~/` against the home directory. */
export const servicePathEntrySchema = z.string().trim().min(1).max(1024)
  .refine(entry => !entry.includes(':') && !entry.includes('\0'), 'PATH 目录不能包含冒号。');
export const serviceEnvironmentSchema = z.strictObject({
  variables: z.array(serviceVariableSchema).max(SERVICE_LIMITS.variables)
    .refine(items => new Set(items.map(item => item.name)).size === items.length, '变量名不能重复。'),
  path: z.array(servicePathEntrySchema).max(SERVICE_LIMITS.pathEntries),
});
export type ServiceEnvironment = z.infer<typeof serviceEnvironmentSchema>;
export const EMPTY_SERVICE_ENVIRONMENT: ServiceEnvironment = { variables: [], path: [] };

/** SERVICE-R39: a background service must be stoppable and have a way to tell whether it runs. */
const backgroundRules = <T extends z.ZodType<{ kind: ServiceKind; stopCommand: string | null; statusCommand: string | null; ports: number[] }>>(schema: T) =>
  schema.refine(value => value.kind === 'foreground' ? value.statusCommand === null : value.stopCommand !== null,
    { message: '后台服务需要停止命令；状态命令只用于后台服务。', path: ['stopCommand'] })
    .refine(value => value.kind === 'foreground' || value.ports.length > 0 || value.statusCommand !== null,
      { message: '后台服务需要配置端口或状态命令，用来判断是否在运行。', path: ['ports'] });
export { backgroundRules as serviceBackgroundRules };

export const serviceDefinitionSchema = z.strictObject({
  id: taskIdSchema, projectId: taskIdSchema.nullable(), linkedProjectId: taskIdSchema.nullable().optional(), tunnel: serviceTunnelSchema.optional(), name: serviceNameSchema, kind: serviceKindSchema, autoStart: z.boolean().default(false), startCommand: serviceCommandSchema,
  stopCommand: serviceCommandSchema.nullable(), statusCommand: serviceCommandSchema.nullable(), directory: serviceDirectorySchema,
  ports: servicePortsSchema, environment: serviceEnvironmentSchema,
  actions: serviceActionsSchema, position: z.number().int().nonnegative(), revision: revisionSchema,
});
export type ServiceDefinition = z.infer<typeof serviceDefinitionSchema>;

// Runtime state lives only in the main process; nothing below is persisted except orphan identities.
const runFields = { runId: taskIdSchema, pid: z.number().int().min(1), startedAt: instantSchema };
const endedFields = { runId: taskIdSchema, startedAt: instantSchema, endedAt: instantSchema };
export const serviceRunStateSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('idle') }),
  z.strictObject({ state: z.literal('running'), ...runFields }),
  z.strictObject({ state: z.literal('stopping'), ...runFields }),
  z.strictObject({ state: z.literal('stop_failed'), ...runFields }),
  z.strictObject({ state: z.literal('stopped'), ...endedFields }),
  z.strictObject({ state: z.literal('exited'), ...endedFields,
    exitCode: z.number().int().nullable(), signal: z.string().min(1).nullable() }),
  z.strictObject({ state: z.literal('start_failed'), runId: taskIdSchema, endedAt: instantSchema,
    reason: z.enum(['directory_missing', 'shell_unsupported', 'spawn_failed', 'identity_permission', 'ssh_file_missing']), message: z.string() }),
]);
export type ServiceRunState = z.infer<typeof serviceRunStateSchema>;
export const serviceActionRunSchema = z.strictObject({
  actionId: taskIdSchema, run: serviceRunStateSchema.refine(run => run.state !== 'idle'),
});
export type ServiceActionRun = z.infer<typeof serviceActionRunSchema>;
export const serviceOrphanSchema = z.strictObject({
  runId: taskIdSchema, actionId: taskIdSchema.nullable(), pid: z.number().int().min(1), startedAt: instantSchema,
});
export type ServiceOrphan = z.infer<typeof serviceOrphanSchema>;
export const servicePortStatusSchema = z.strictObject({
  port: servicePortSchema, state: z.enum(['listening', 'not_listening', 'unknown']), checkedAt: instantSchema.nullable(),
});
export type ServicePortStatus = z.infer<typeof servicePortStatusSchema>;
/**
 * Background services only (SERVICE-R39): `phase` is the command being run now; `status` comes from the ports when any are
 * configured (all listening = running, some = partial), otherwise from the status command's exit code.
 */
export const serviceBackgroundStateSchema = z.strictObject({
  phase: z.enum(['idle', 'starting', 'stopping', 'checking']),
  status: z.enum(['running', 'partial', 'stopped', 'unknown']), checkedAt: instantSchema.nullable(),
  last: z.strictObject({ command: z.enum(['start', 'stop', 'status']), exitCode: z.number().int().nullable(),
    timedOut: z.boolean(), endedAt: instantSchema }).nullable(),
});
export type ServiceBackgroundState = z.infer<typeof serviceBackgroundStateSchema>;
export const serviceRuntimeSchema = z.strictObject({
  serviceId: taskIdSchema, projectId: taskIdSchema.nullable(), run: serviceRunStateSchema,
  startupMessage: z.string().optional(), recoveryMessage: z.string().optional(), retryPending: z.boolean().optional(),
  actions: z.array(serviceActionRunSchema), orphans: z.array(serviceOrphanSchema), ports: z.array(servicePortStatusSchema),
  /** Null for foreground services; their `run` carries the state. Background services keep `run` idle. */
  background: serviceBackgroundStateSchema.nullable(),
});
export type ServiceRuntime = z.infer<typeof serviceRuntimeSchema>;

export const serviceLogEntrySchema = z.strictObject({
  seq: z.number().int().min(1), stream: z.enum(['stdout', 'stderr']), text: z.string(), lineTruncated: z.boolean(),
});
export type ServiceLogEntry = z.infer<typeof serviceLogEntrySchema>;
export const serviceLogTargetSchema = z.strictObject({ serviceId: taskIdSchema, actionId: taskIdSchema.nullable() });
export type ServiceLogTarget = z.infer<typeof serviceLogTargetSchema>;
export const serviceLogSnapshotSchema = z.strictObject({
  runId: taskIdSchema, entries: z.array(serviceLogEntrySchema), truncated: z.boolean(),
});
export type ServiceLogSnapshot = z.infer<typeof serviceLogSnapshotSchema>;
export const serviceLogSubscriptionSchema = z.strictObject({
  subscriptionId: taskIdSchema, target: serviceLogTargetSchema, snapshot: serviceLogSnapshotSchema.nullable(),
});
export type ServiceLogSubscription = z.infer<typeof serviceLogSubscriptionSchema>;
/** `reset` marks the first batch of a new run: discard entries from the previous runId. */
export const serviceLogBatchSchema = z.strictObject({
  type: z.literal('services.log'), subscriptionId: taskIdSchema, runId: taskIdSchema, reset: z.boolean(),
  entries: z.array(serviceLogEntrySchema),
});
export type ServiceLogBatch = z.infer<typeof serviceLogBatchSchema>;

export const servicesChangedSchema = z.strictObject({
  type: z.literal('services.changed'), projectId: taskIdSchema.nullable(), serviceId: taskIdSchema.nullable(),
  reason: z.enum(['created', 'updated', 'deleted', 'reordered']),
});
export type ServicesChanged = z.infer<typeof servicesChangedSchema>;
export const serviceRuntimeChangedSchema = z.strictObject({ type: z.literal('services.runtime'), runtime: serviceRuntimeSchema, notice: z.string().optional() });
export type ServiceRuntimeChanged = z.infer<typeof serviceRuntimeChangedSchema>;

export const serviceDirectorySelectionSchema = z.strictObject({
  canceled: z.boolean(), selectionId: taskIdSchema.nullable(), displayPath: z.string().nullable(),
}).refine(value => value.canceled ? value.selectionId === null && value.displayPath === null
  : value.selectionId !== null && value.displayPath !== null);
export type ServiceDirectorySelection = z.infer<typeof serviceDirectorySelectionSchema>;

export const listServicesSchema = z.strictObject({ projectId: taskIdSchema.nullable() });
const createFields = {
  id: taskIdSchema, projectId: taskIdSchema.nullable(), linkedProjectId: taskIdSchema.nullable().optional(), tunnel: serviceTunnelSchema.optional(), name: serviceNameSchema, kind: serviceKindSchema.default('foreground'), autoStart: z.boolean().default(false),
  startCommand: serviceCommandSchema, stopCommand: serviceCommandSchema.nullable(),
  statusCommand: serviceCommandSchema.nullable().default(null), ports: servicePortsSchema,
  environment: serviceEnvironmentSchema.default(EMPTY_SERVICE_ENVIRONMENT), actions: serviceActionsSchema,
};
export const createServiceSchema = backgroundRules(z.strictObject({ ...createFields,
  /** `null` runs in the project's home directory (PROJECT-R32); it must exist at creation. */
  directorySelectionId: taskIdSchema.nullable() }));
export const createServiceFieldsSchema = z.strictObject(createFields);
export const updateServiceSchema = z.strictObject({
  id: taskIdSchema, expectedRevision: revisionSchema,
  changes: z.strictObject({
    linkedProjectId: taskIdSchema.nullable().optional(), tunnel: serviceTunnelSchema.optional(), name: serviceNameSchema.optional(), kind: serviceKindSchema.optional(), autoStart: z.boolean().optional(), startCommand: serviceCommandSchema.optional(),
    stopCommand: serviceCommandSchema.nullable().optional(), statusCommand: serviceCommandSchema.nullable().optional(),
    directorySelectionId: taskIdSchema.optional(), ports: servicePortsSchema.optional(),
    environment: serviceEnvironmentSchema.optional(), actions: serviceActionsSchema.optional(),
  }).refine(changes => Object.values(changes).some(value => value !== undefined), '至少修改一项。'),
});
export const deleteServiceSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema });
export const reorderServicesSchema = z.strictObject({
  projectId: taskIdSchema.nullable(),
  services: z.array(z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema }))
    .refine(items => new Set(items.map(item => item.id)).size === items.length, '服务不能重复。'),
});
export const serviceRefSchema = z.strictObject({ serviceId: taskIdSchema });
export const serviceActionRefSchema = z.strictObject({ serviceId: taskIdSchema, actionId: taskIdSchema });
export const serviceOrphanRefSchema = z.strictObject({ serviceId: taskIdSchema, runId: taskIdSchema });
export const unsubscribeServiceLogSchema = z.strictObject({ subscriptionId: taskIdSchema });
export const watchServiceStatusSchema = z.strictObject({ projectId: taskIdSchema.nullable() });
export const unwatchServiceStatusSchema = z.strictObject({ watchId: taskIdSchema });

export const listPackageScriptsSchema = z.strictObject({ projectId: taskIdSchema.nullable(), directorySelectionId: taskIdSchema.nullable() });
export const packageScriptSchema = z.strictObject({ name: z.string(), command: z.string() });
export type PackageScript = z.infer<typeof packageScriptSchema>;

export interface ServicesClient {
  listPackageScripts(input: z.input<typeof listPackageScriptsSchema>): Promise<Result<PackageScript[]>>;
  list(input: z.input<typeof listServicesSchema>): Promise<Result<ServiceDefinition[]>>;
  chooseDirectory(input?: { projectId?: string }): Promise<Result<ServiceDirectorySelection>>;
  create(input: z.input<typeof createServiceSchema>): Promise<Result<ServiceDefinition>>;
  update(input: z.input<typeof updateServiceSchema>): Promise<Result<ServiceDefinition>>;
  delete(input: z.input<typeof deleteServiceSchema>): Promise<Result<{ id: string; projectId: string | null }>>;
  reorder(input: z.input<typeof reorderServicesSchema>): Promise<Result<ServiceDefinition[]>>;
  getRuntime(input: z.input<typeof listServicesSchema>): Promise<Result<ServiceRuntime[]>>;
  start(input: z.input<typeof serviceRefSchema>): Promise<Result<ServiceRuntime>>;
  stop(input: z.input<typeof serviceRefSchema>): Promise<Result<ServiceRuntime>>;
  restart(input: z.input<typeof serviceRefSchema>): Promise<Result<ServiceRuntime>>;
  /** Background services: runs the status command now and appends its output to the service log. */
  checkStatus(input: z.input<typeof serviceRefSchema>): Promise<Result<ServiceRuntime>>;
  runAction(input: z.input<typeof serviceActionRefSchema>): Promise<Result<ServiceRuntime>>;
  abortAction(input: z.input<typeof serviceActionRefSchema>): Promise<Result<ServiceRuntime>>;
  stopOrphan(input: z.input<typeof serviceOrphanRefSchema>): Promise<Result<ServiceRuntime>>;
  releaseOrphan(input: z.input<typeof serviceOrphanRefSchema>): Promise<Result<ServiceRuntime>>;
  /** Streams one service's (actionId null) or one action's output; closing does not stop the process. */
  openLog(input: z.input<typeof serviceLogTargetSchema>, listener: (batch: ServiceLogBatch) => void):
    Promise<Result<{ snapshot: ServiceLogSnapshot | null; close(): Promise<void> }>>;
  /** Port checks run only while some window watches the project and is visible. */
  watchStatus(input: z.input<typeof watchServiceStatusSchema>): Promise<Result<{ close(): Promise<void> }>>;
  subscribe(listener: (event: ServicesChanged | ServiceRuntimeChanged) => void): () => void;
}
