import { z } from 'zod';
import { resultSchema, taskIdSchema, validate } from './result';
import type { Result } from './result';
import { dashboardLayoutSchema } from './dashboard';
import { comfySnapshotSchema, comfyAddressSchema, comfyApiKeySchema, comfySealedKeySchema } from './comfy-monitor';

// Renderer → main. Main owns the layout file.
export const dashboardInputSchemas = {
  'dashboard.sealComfyKey': z.strictObject({ cardId: taskIdSchema, address: comfyAddressSchema, apiKey: comfyApiKeySchema }),
  'dashboard.comfySnapshot': z.strictObject({ cardId: taskIdSchema }),
  'dashboard.getLayout': z.strictObject({}),
  'dashboard.setLayout': dashboardLayoutSchema,
} as const;
export type DashboardOperation = keyof typeof dashboardInputSchemas;
export const dashboardOperationNames = Object.keys(dashboardInputSchemas) as [DashboardOperation, ...DashboardOperation[]];
export const dashboardChannels: Record<DashboardOperation, string> = {
  'dashboard.sealComfyKey': 'dashboard:seal-comfy-key',
  'dashboard.comfySnapshot': 'dashboard:comfy-snapshot',
  'dashboard.getLayout': 'dashboard:get-layout', 'dashboard.setLayout': 'dashboard:set-layout',
};

export function validateDashboardInput(operation: DashboardOperation, input: unknown): Result<unknown> {
  return validate(dashboardInputSchemas[operation] as z.ZodType<unknown>, input);
}
export function parseDashboardReply(operation: DashboardOperation, input: unknown) {
  const schema = operation === 'dashboard.comfySnapshot' ? resultSchema(comfySnapshotSchema)
    : operation === 'dashboard.sealComfyKey' ? resultSchema(comfySealedKeySchema) : resultSchema(dashboardLayoutSchema);
  const parsed = schema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
export function interruptedDashboard(operation: DashboardOperation): Result<never> {
  return operation === 'dashboard.setLayout'
    ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '未能确认看板布局是否保存，请重新查看。' } }
    : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '看板暂不可用。' } };
}
