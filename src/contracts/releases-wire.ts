import { z } from 'zod';
import { resultSchema, validate } from './result';
import type { Result } from './result';
import * as releases from './releases';

export const releasesInputSchemas = {
  'releases.getSource': z.strictObject({}),
  'releases.setSource': releases.setReleaseSourceSchema,
  'releases.clearSource': releases.clearReleaseSourceSchema,
  'releases.refresh': z.strictObject({}),
  'releases.listVolumes': releases.listReleaseVolumesSchema,
  'releases.setExcluded': releases.setReleaseExcludedSchema,
} as const;
export type ReleasesOperation = keyof typeof releasesInputSchemas;
export const releasesOperationNames = Object.keys(releasesInputSchemas) as [ReleasesOperation, ...ReleasesOperation[]];
export const releasesOperationSchema = z.enum(releasesOperationNames);
export const releasesChannels = Object.fromEntries(releasesOperationNames
  .map(name => [name, name.replace('releases.', 'releases:')])) as Record<ReleasesOperation, string>;
export const RELEASES_CHANGED_CHANNEL = 'releases:changed';

export const releasesOutputSchemas = {
  'releases.getSource': releases.releaseSourceSchema,
  'releases.setSource': releases.releaseSourceSchema,
  'releases.clearSource': releases.releaseSourceSchema,
  'releases.refresh': releases.releaseRefreshReportSchema,
  'releases.listVolumes': z.array(releases.releaseVolumeSchema),
  'releases.setExcluded': releases.releaseVolumeSchema,
} as const;
export type ReleasesValue = z.infer<(typeof releasesOutputSchemas)[ReleasesOperation]>;

export function validateReleasesInput(operation: ReleasesOperation, input: unknown): Result<unknown> {
  return validate(releasesInputSchemas[operation] as z.ZodType<unknown>, input);
}

export function parseReleasesReply(operation: ReleasesOperation, input: unknown, request?: unknown): Result<ReleasesValue> | undefined {
  const parsed = resultSchema(releasesOutputSchemas[operation] as z.ZodType<ReleasesValue>).safeParse(input);
  if (!parsed.success) return undefined;
  const reply = parsed.data;
  if (request === undefined) return reply;
  const checked = releasesInputSchemas[operation].safeParse(request);
  if (!checked.success) return undefined;
  const req = checked.data as Record<string, unknown>;
  if (!reply.ok) {
    const error = reply.error as unknown as Record<string, unknown>;
    return error.volumeId === undefined || req.volumeId === undefined || error.volumeId === req.volumeId ? reply : undefined;
  }
  switch (operation) {
    case 'releases.setSource': {
      const source = reply.value as releases.ReleaseSource;
      // The full address must never come back; only its mask.
      return source.configured && source.maskedUrl === releases.maskReleaseSourceUrl(req.url as string) ? reply : undefined;
    }
    case 'releases.clearSource': return (reply.value as releases.ReleaseSource).configured ? undefined : reply;
    case 'releases.listVolumes': {
      const list = reply.value as releases.ReleaseVolume[];
      return list.every(volume => volume.releaseDate >= (req.startDate as string) && volume.releaseDate <= (req.endDate as string))
        && new Set(list.map(volume => volume.id)).size === list.length ? reply : undefined;
    }
    case 'releases.setExcluded': {
      const volume = reply.value as releases.ReleaseVolume;
      return volume.id === req.volumeId && volume.excluded === req.excluded ? reply : undefined;
    }
    default: return reply;
  }
}

const mutations: readonly ReleasesOperation[] = ['releases.setSource', 'releases.clearSource', 'releases.refresh', 'releases.setExcluded'];
export const isReleasesMutation = (operation: ReleasesOperation): boolean => mutations.includes(operation);
export function interruptedReleases(operation: ReleasesOperation): Result<never> {
  return isReleasesMutation(operation)
    ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '无法确认作品发售数据的保存结果，请重新读取。' } }
    : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '作品发售核心暂不可用。' } };
}

// Worker-only: main asks for an immediate local-date check after resume or a time-zone change (A6).
export const releasesCoreOperationSchema = z.enum([...releasesOperationNames, 'releases.checkDay']);
export type ReleasesCoreOperation = z.infer<typeof releasesCoreOperationSchema>;
const checkDayResultSchema = z.strictObject({ createdTasks: z.number().int().nonnegative() });
export type ReleasesCoreValue = ReleasesValue | z.infer<typeof checkDayResultSchema>;
export function validateReleasesCoreInput(operation: ReleasesCoreOperation, input: unknown): Result<unknown> {
  return operation === 'releases.checkDay' ? validate(z.strictObject({}), input) : validateReleasesInput(operation, input);
}
export function parseReleasesCoreReply(operation: ReleasesCoreOperation, input: unknown, request?: unknown): Result<ReleasesCoreValue> | undefined {
  if (operation !== 'releases.checkDay') return parseReleasesReply(operation, input, request);
  const parsed = resultSchema(checkDayResultSchema).safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
export function interruptedReleasesCore(operation: ReleasesCoreOperation): Result<never> {
  return interruptedReleases(operation === 'releases.checkDay' ? 'releases.refresh' : operation);
}
