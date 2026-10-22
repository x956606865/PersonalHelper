import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import { instantSchema } from './task-dates';

export const SERVICES_CONTRACT_VERSION = '0.1.0' as const;
export const SERVICE_LIMITS = { name: 80, command: 8000, ports: 16, actions: 32 } as const;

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

export const serviceDefinitionSchema = z.strictObject({
  id: taskIdSchema, projectId: taskIdSchema, name: serviceNameSchema, startCommand: serviceCommandSchema,
  stopCommand: serviceCommandSchema.nullable(), directory: serviceDirectorySchema, ports: servicePortsSchema,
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
    reason: z.enum(['directory_missing', 'shell_unsupported', 'spawn_failed']), message: z.string() }),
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
export const serviceRuntimeSchema = z.strictObject({
  serviceId: taskIdSchema, projectId: taskIdSchema, run: serviceRunStateSchema,
  actions: z.array(serviceActionRunSchema), orphans: z.array(serviceOrphanSchema), ports: z.array(servicePortStatusSchema),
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
  type: z.literal('services.changed'), projectId: taskIdSchema, serviceId: taskIdSchema.nullable(),
  reason: z.enum(['created', 'updated', 'deleted', 'reordered']),
});
export type ServicesChanged = z.infer<typeof servicesChangedSchema>;
export const serviceRuntimeChangedSchema = z.strictObject({ type: z.literal('services.runtime'), runtime: serviceRuntimeSchema });
export type ServiceRuntimeChanged = z.infer<typeof serviceRuntimeChangedSchema>;

export const serviceDirectorySelectionSchema = z.strictObject({
  canceled: z.boolean(), selectionId: taskIdSchema.nullable(), displayPath: z.string().nullable(),
}).refine(value => value.canceled ? value.selectionId === null && value.displayPath === null
  : value.selectionId !== null && value.displayPath !== null);
export type ServiceDirectorySelection = z.infer<typeof serviceDirectorySelectionSchema>;

export const listServicesSchema = z.strictObject({ projectId: taskIdSchema });
export const createServiceSchema = z.strictObject({
  id: taskIdSchema, projectId: taskIdSchema, name: serviceNameSchema, startCommand: serviceCommandSchema,
  stopCommand: serviceCommandSchema.nullable(), directorySelectionId: taskIdSchema, ports: servicePortsSchema,
  actions: serviceActionsSchema,
});
export const updateServiceSchema = z.strictObject({
  id: taskIdSchema, expectedRevision: revisionSchema,
  changes: z.strictObject({
    name: serviceNameSchema.optional(), startCommand: serviceCommandSchema.optional(),
    stopCommand: serviceCommandSchema.nullable().optional(), directorySelectionId: taskIdSchema.optional(),
    ports: servicePortsSchema.optional(), actions: serviceActionsSchema.optional(),
  }).refine(changes => Object.values(changes).some(value => value !== undefined), '至少修改一项。'),
});
export const deleteServiceSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema });
export const reorderServicesSchema = z.strictObject({
  projectId: taskIdSchema,
  services: z.array(z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema }))
    .refine(items => new Set(items.map(item => item.id)).size === items.length, '服务不能重复。'),
});
export const serviceRefSchema = z.strictObject({ serviceId: taskIdSchema });
export const serviceActionRefSchema = z.strictObject({ serviceId: taskIdSchema, actionId: taskIdSchema });
export const serviceOrphanRefSchema = z.strictObject({ serviceId: taskIdSchema, runId: taskIdSchema });
export const unsubscribeServiceLogSchema = z.strictObject({ subscriptionId: taskIdSchema });
export const watchServiceStatusSchema = z.strictObject({ projectId: taskIdSchema });
export const unwatchServiceStatusSchema = z.strictObject({ watchId: taskIdSchema });

export interface ServicesClient {
  list(input: z.input<typeof listServicesSchema>): Promise<Result<ServiceDefinition[]>>;
  chooseDirectory(input?: { projectId?: string }): Promise<Result<ServiceDirectorySelection>>;
  create(input: z.input<typeof createServiceSchema>): Promise<Result<ServiceDefinition>>;
  update(input: z.input<typeof updateServiceSchema>): Promise<Result<ServiceDefinition>>;
  delete(input: z.input<typeof deleteServiceSchema>): Promise<Result<{ id: string; projectId: string }>>;
  reorder(input: z.input<typeof reorderServicesSchema>): Promise<Result<ServiceDefinition[]>>;
  getRuntime(input: z.input<typeof listServicesSchema>): Promise<Result<ServiceRuntime[]>>;
  start(input: z.input<typeof serviceRefSchema>): Promise<Result<ServiceRuntime>>;
  stop(input: z.input<typeof serviceRefSchema>): Promise<Result<ServiceRuntime>>;
  restart(input: z.input<typeof serviceRefSchema>): Promise<Result<ServiceRuntime>>;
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
