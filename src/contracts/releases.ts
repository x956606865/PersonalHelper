import { z } from 'zod';
import { revisionSchema, taskIdSchema } from './result';
import type { Result } from './result';
import { civilDateSchema, instantSchema } from './task-dates';

export const RELEASES_CONTRACT_VERSION = '0.1.0' as const;
/** Longest range one `listVolumes` call may cover, matching a year view plus margins. */
export const RELEASES_MAX_RANGE_DAYS = 400;

// RSS-R18 / A1: only a Google Calendar secret iCal address is accepted. It is a read credential.
const GOOGLE_SECRET_ICAL = /^https:\/\/calendar\.google\.com\/calendar\/ical\/[^/?#\s]+\/private-[A-Za-z0-9]+\/basic\.ics$/;
export const releaseSourceUrlSchema = z.string().max(2048).regex(GOOGLE_SECRET_ICAL, '需要 Google 日历“iCal 格式的私密地址”。');
/** RSS-R19: the only form of the address that ever leaves the core. */
export const maskReleaseSourceUrl = (url: string): string =>
  url.replace(/\/ical\/[^/]+\/private-[A-Za-z0-9]+\//, '/ical/…/private-••••/');

export const releaseRefreshOutcomeSchema = z.enum(['ok', 'network', 'http', 'invalid-data']);
export const releaseRefreshStatusSchema = z.strictObject({
  at: instantSchema, outcome: releaseRefreshOutcomeSchema,
  /** Events read from the feed on success; null on failure. */
  eventCount: z.number().int().nonnegative().nullable(),
});
export type ReleaseRefreshStatus = z.infer<typeof releaseRefreshStatusSchema>;
export const releaseSourceSchema = z.strictObject({
  configured: z.boolean(), maskedUrl: z.string().nullable(),
  /** RSS-R31: local date of the first successful refresh; never moves once set (A7). */
  firstAccessDate: civilDateSchema.nullable(),
  lastRefresh: releaseRefreshStatusSchema.nullable(), revision: revisionSchema,
}).refine(source => source.configured === (source.maskedUrl !== null));
export type ReleaseSource = z.infer<typeof releaseSourceSchema>;

/** scheduled: has an active date; canceled: every live event is explicitly canceled; removed: every event left the feed (RSS-R26). */
export const releaseVolumeStateSchema = z.enum(['scheduled', 'canceled', 'removed']);
export const releaseVolumeSchema = z.strictObject({
  id: taskIdSchema, title: z.string().min(1), volume: z.string().nullable(),
  /** Japan-time release date (RSS-R25): the earliest active date, or the last known one when not scheduled. */
  releaseDate: civilDateSchema, state: releaseVolumeStateSchema,
  /** False when no event of this volume could be identified as digital (RSS-R23). */
  editionConfirmed: z.boolean(), excluded: z.boolean(),
  /** The one generated task (RSS-R29); null before generation or after the user deleted it. */
  taskId: taskIdSchema.nullable(), taskGenerated: z.boolean(),
  revision: revisionSchema,
}).refine(volume => volume.taskGenerated || volume.taskId === null);
export type ReleaseVolume = z.infer<typeof releaseVolumeSchema>;

export const releaseRefreshReportSchema = z.strictObject({
  status: releaseRefreshStatusSchema, createdTasks: z.number().int().nonnegative(),
});
export type ReleaseRefreshReport = z.infer<typeof releaseRefreshReportSchema>;

export const releasesChangedSchema = z.strictObject({
  type: z.literal('releases.changed'), reason: z.enum(['source', 'refreshed', 'volume', 'tasks']),
});
export type ReleasesChanged = z.infer<typeof releasesChangedSchema>;

export const setReleaseSourceSchema = z.strictObject({ url: releaseSourceUrlSchema, expectedRevision: revisionSchema });
export const clearReleaseSourceSchema = z.strictObject({ expectedRevision: revisionSchema });
export const listReleaseVolumesSchema = z.strictObject({ startDate: civilDateSchema, endDate: civilDateSchema })
  .refine(range => range.startDate <= range.endDate, '结束日期不能早于开始日期。')
  .refine(range => (Date.parse(range.endDate) - Date.parse(range.startDate)) / 86_400_000 < RELEASES_MAX_RANGE_DAYS, '查询范围过大。');
export const setReleaseExcludedSchema = z.strictObject({ volumeId: taskIdSchema, excluded: z.boolean(), expectedRevision: revisionSchema });

export interface ReleasesClient {
  getSource(): Promise<Result<ReleaseSource>>;
  setSource(input: z.input<typeof setReleaseSourceSchema>): Promise<Result<ReleaseSource>>;
  /** A7: stops refreshing; volumes and tasks stay. */
  clearSource(input: z.input<typeof clearReleaseSourceSchema>): Promise<Result<ReleaseSource>>;
  refresh(): Promise<Result<ReleaseRefreshReport>>;
  /** Volumes whose releaseDate falls in the range, excluded ones included so they can be restored. */
  listVolumes(input: z.input<typeof listReleaseVolumesSchema>): Promise<Result<ReleaseVolume[]>>;
  setExcluded(input: z.input<typeof setReleaseExcludedSchema>): Promise<Result<ReleaseVolume>>;
  subscribe(listener: (event: ReleasesChanged) => void): () => void;
}
