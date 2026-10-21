import { z } from 'zod';
import { resultSchema, taskIdSchema, validate } from './result';
import type { Result } from './result';
import * as services from './services';

export const servicesInputSchemas = {
  'services.list': services.listServicesSchema,
  'services.chooseDirectory': z.strictObject({}),
  'services.create': services.createServiceSchema,
  'services.update': services.updateServiceSchema,
  'services.delete': services.deleteServiceSchema,
  'services.reorder': services.reorderServicesSchema,
  'services.getRuntime': services.listServicesSchema,
  'services.start': services.serviceRefSchema,
  'services.stop': services.serviceRefSchema,
  'services.restart': services.serviceRefSchema,
  'services.runAction': services.serviceActionRefSchema,
  'services.abortAction': services.serviceActionRefSchema,
  'services.stopOrphan': services.serviceOrphanRefSchema,
  'services.releaseOrphan': services.serviceOrphanRefSchema,
  'services.subscribeLog': services.serviceLogTargetSchema,
  'services.unsubscribeLog': services.unsubscribeServiceLogSchema,
  'services.watchStatus': services.watchServiceStatusSchema,
  'services.unwatchStatus': services.unwatchServiceStatusSchema,
} as const;
export type ServicesWireOperation = keyof typeof servicesInputSchemas;
export const servicesOperationNames = Object.keys(servicesInputSchemas) as [ServicesWireOperation, ...ServicesWireOperation[]];
export const servicesOperationNameSchema = z.enum(servicesOperationNames);
export const servicesChannels = Object.fromEntries(servicesOperationNames
  .map(name => [name, name.replace('services.', 'services:')])) as Record<ServicesWireOperation, string>;
export const SERVICES_CHANGED_CHANNEL = 'services:changed';
export const SERVICES_LOG_CHANNEL = 'services:log';

const deletedSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema });
export const servicesOutputSchemas = {
  'services.list': z.array(services.serviceDefinitionSchema),
  'services.chooseDirectory': services.serviceDirectorySelectionSchema,
  'services.create': services.serviceDefinitionSchema,
  'services.update': services.serviceDefinitionSchema,
  'services.delete': deletedSchema,
  'services.reorder': z.array(services.serviceDefinitionSchema),
  'services.getRuntime': z.array(services.serviceRuntimeSchema),
  'services.start': services.serviceRuntimeSchema,
  'services.stop': services.serviceRuntimeSchema,
  'services.restart': services.serviceRuntimeSchema,
  'services.runAction': services.serviceRuntimeSchema,
  'services.abortAction': services.serviceRuntimeSchema,
  'services.stopOrphan': services.serviceRuntimeSchema,
  'services.releaseOrphan': services.serviceRuntimeSchema,
  'services.subscribeLog': services.serviceLogSubscriptionSchema,
  'services.unsubscribeLog': z.strictObject({ subscriptionId: taskIdSchema }),
  'services.watchStatus': z.strictObject({ watchId: taskIdSchema }),
  'services.unwatchStatus': z.strictObject({ watchId: taskIdSchema }),
} as const;
export type ServicesWireValue = z.infer<(typeof servicesOutputSchemas)[ServicesWireOperation]>;
export const servicesEventSchema = z.discriminatedUnion('type', [services.servicesChangedSchema, services.serviceRuntimeChangedSchema]);

export function validateServicesInput(operation: ServicesWireOperation, input: unknown): Result<unknown> {
  return validate(servicesInputSchemas[operation] as z.ZodType<unknown>, input);
}

const errorIds = ['serviceId', 'projectId', 'actionId', 'runId'] as const;
export function parseServicesReply(operation: ServicesWireOperation, input: unknown, request?: unknown): Result<ServicesWireValue> | undefined {
  const parsed = resultSchema(servicesOutputSchemas[operation] as z.ZodType<ServicesWireValue>).safeParse(input);
  if (!parsed.success) return undefined;
  const reply = parsed.data;
  if (request === undefined) return reply;
  const checked = servicesInputSchemas[operation].safeParse(request);
  if (!checked.success) return undefined;
  const req = checked.data as Record<string, unknown>;
  // Definition writes name the service as `id`; runtime requests name it `serviceId`.
  const serviceId = (req.serviceId ?? (operation === 'services.reorder' ? undefined : req.id)) as string | undefined;
  if (!reply.ok) {
    const error = reply.error as unknown as Record<string, unknown>;
    const expected: Record<string, unknown> = { ...req, serviceId };
    return errorIds.every(key => error[key] === undefined || expected[key] === undefined || error[key] === expected[key])
      ? reply : undefined;
  }
  const value = reply.value as unknown as Record<string, unknown>;
  switch (operation) {
    case 'services.list':
    case 'services.reorder': {
      const list = reply.value as services.ServiceDefinition[];
      if (!list.every(item => item.projectId === req.projectId) || !uniqueIds(list.map(item => item.id))) return undefined;
      if (operation === 'services.reorder') {
        const order = (req.services as { id: string }[]).map(item => item.id);
        if (list.length !== order.length || list.some((item, index) => item.id !== order[index])) return undefined;
      }
      break;
    }
    case 'services.getRuntime': {
      const list = reply.value as services.ServiceRuntime[];
      if (!list.every(item => item.projectId === req.projectId) || !uniqueIds(list.map(item => item.serviceId))) return undefined;
      break;
    }
    case 'services.create':
      if (value.id !== req.id || value.projectId !== req.projectId || value.revision !== 1) return undefined;
      break;
    case 'services.update':
      if (value.id !== req.id || value.revision !== Number(req.expectedRevision) + 1) return undefined;
      break;
    case 'services.delete': if (value.id !== req.id) return undefined; break;
    case 'services.subscribeLog': {
      const target = (reply.value as services.ServiceLogSubscription).target;
      if (target.serviceId !== req.serviceId || target.actionId !== req.actionId) return undefined;
      break;
    }
    case 'services.unsubscribeLog': if (value.subscriptionId !== req.subscriptionId) return undefined; break;
    case 'services.unwatchStatus': if (value.watchId !== req.watchId) return undefined; break;
    case 'services.chooseDirectory':
    case 'services.watchStatus': break;
    default: if (value.serviceId !== req.serviceId) return undefined;
  }
  return reply;
}
function uniqueIds(ids: string[]): boolean { return new Set(ids).size === ids.length; }

const mutations: readonly ServicesWireOperation[] = ['services.create', 'services.update', 'services.delete', 'services.reorder',
  'services.start', 'services.stop', 'services.restart', 'services.runAction', 'services.abortAction',
  'services.stopOrphan', 'services.releaseOrphan'];
export const isServicesMutation = (operation: ServicesWireOperation): boolean => mutations.includes(operation);
/** Process side effects may already have happened: callers re-read runtime instead of resending. */
export function interruptedServices(operation: ServicesWireOperation): Result<never> {
  return isServicesMutation(operation)
    ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown',
      message: '无法确认服务操作结果，请重新读取服务状态，不要自动重发。' } }
    : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '服务核心暂不可用。' } };
}
