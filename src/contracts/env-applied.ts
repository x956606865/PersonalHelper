import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import { envDigestSchema } from './env';
import { instantSchema } from './task-dates';

/**
 * ENV-R20: what reiPanel last wrote to a target. Main records it after a committed apply or restore; the file digest
 * at that moment tells the UI whether the target still holds it.
 */
export const envAppliedSchema = z.strictObject({
  kind: z.enum(['apply', 'restore']),
  /** Merge order as applied; empty for a restore. */
  configs: z.array(z.strictObject({ id: taskIdSchema, revision: revisionSchema })),
  digest: envDigestSchema,
  appliedAt: instantSchema,
});
export type EnvApplied = z.infer<typeof envAppliedSchema>;
export const envAppliedFileSchema = z.strictObject({ version: z.literal(1), targets: z.record(taskIdSchema, envAppliedSchema) });
export type EnvAppliedFile = z.infer<typeof envAppliedFileSchema>;
export const getEnvAppliedSchema = z.strictObject({ targetId: taskIdSchema });
export const ENV_APPLIED_CHANNEL = 'env:get-applied';

export interface EnvAppliedClient {
  /** `null` when reiPanel has never applied or restored this target. */
  get(input: z.input<typeof getEnvAppliedSchema>): Promise<Result<EnvApplied | null>>;
}
