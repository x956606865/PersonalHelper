import { z } from 'zod';
import { taskIdSchema } from './result';
import type { Result } from './result';
import { instantSchema } from './task-dates';

export const DIDA_IMPORT_CONTRACT_VERSION = '0.1.0' as const;
/** The redirect URI registered in the user's own Dida developer app; 8521 is taken by the local Dida MCP. */
export const DIDA_REDIRECT_PORT = 8522;
export const DIDA_REDIRECT_URI = `http://127.0.0.1:${DIDA_REDIRECT_PORT}/callback`;

/** Dida IDs are opaque short tokens (24 hex today); only allow characters that are safe in a URL path. */
export const didaIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, '滴答 ID 格式不正确。');
/** TODO-R67: where a Dida list lands in reiPanel. */
export const didaTargetSchema = z.enum(['calendar', 'task', 'skip']);
export type DidaTarget = z.infer<typeof didaTargetSchema>;
const credential = (max: number) => z.string().trim().min(1, '不能为空。').max(max).regex(/^[\x21-\x7e]+$/, '只能包含可见 ASCII 字符。');

/**
 * On-disk shape of `userData/dida-import.json` (TODO-R70). Secrets live only here and in main; the renderer
 * sees `DidaImportStatus` instead.
 */
export const didaImportFileSchema = z.strictObject({
  version: z.literal(1),
  clientId: credential(128).nullable(),
  clientSecret: credential(256).nullable(),
  token: z.strictObject({ accessToken: credential(4096), expiresAt: instantSchema }).nullable(),
  targets: z.record(didaIdSchema, didaTargetSchema),
  /** TODO-R68: every Dida task ever imported, so it is never created twice even after a local delete. */
  imported: z.record(didaIdSchema, z.strictObject({ target: z.enum(['calendar', 'task']), id: taskIdSchema,
    etag: z.string().max(256).nullable(), importedAt: instantSchema })),
});
export type DidaImportFile = z.infer<typeof didaImportFileSchema>;
export const emptyDidaImportFile = (): DidaImportFile =>
  ({ version: 1, clientId: null, clientSecret: null, token: null, targets: {}, imported: {} });

export const didaImportStatusSchema = z.strictObject({
  configured: z.boolean(),
  /** First and last characters only; never the full client ID. */
  maskedClientId: z.string().nullable(),
  connected: z.boolean(),
  expiresAt: instantSchema.nullable(),
  importedCount: z.number().int().nonnegative(),
  redirectUri: z.literal(DIDA_REDIRECT_URI),
});
export type DidaImportStatus = z.infer<typeof didaImportStatusSchema>;
export const maskDidaClientId = (clientId: string): string =>
  clientId.length <= 6 ? '***' : `${clientId.slice(0, 3)}***${clientId.slice(-3)}`;

export const didaRemoteListSchema = z.strictObject({ id: didaIdSchema, name: z.string().max(500), closed: z.boolean(),
  target: didaTargetSchema });
export type DidaRemoteList = z.infer<typeof didaRemoteListSchema>;

export const didaSkipReasonSchema = z.enum(['not-recurring', 'timed', 'multi-day', 'lunar', 'unsupported-rule', 'invalid']);
export type DidaSkipReason = z.infer<typeof didaSkipReasonSchema>;
const count = z.number().int().nonnegative();
/** TODO-R69: the summary shown after an import run. */
export const didaImportReportSchema = z.strictObject({
  created: z.strictObject({ calendar: count, task: count }),
  existing: count,
  skipped: z.strictObject(Object.fromEntries(didaSkipReasonSchema.options.map(reason => [reason, count])) as Record<DidaSkipReason, typeof count>),
  remindersDropped: count,
  failures: z.array(z.strictObject({ title: z.string().max(500), message: z.string().max(500) })).max(50),
  failed: count,
});
export type DidaImportReport = z.infer<typeof didaImportReportSchema>;

export const setDidaCredentialsSchema = z.strictObject({ clientId: credential(128), clientSecret: credential(256) });
export const setDidaListTargetSchema = z.strictObject({ listId: didaIdSchema, target: didaTargetSchema });

/** TODO-R66—R70: `window.reiPanel.didaImport`. Only main talks to Dida; replies never carry secrets. */
export interface DidaImportClient {
  getStatus(): Promise<Result<DidaImportStatus>>;
  setCredentials(input: z.input<typeof setDidaCredentialsSchema>): Promise<Result<DidaImportStatus>>;
  /** Opens the Dida authorize page in the browser and waits (up to 5 minutes) for the redirect. */
  connect(): Promise<Result<DidaImportStatus>>;
  /** Forgets the client secret and token; the import history is kept so later imports still skip. */
  disconnect(): Promise<Result<DidaImportStatus>>;
  listRemoteLists(): Promise<Result<DidaRemoteList[]>>;
  setListTarget(input: z.input<typeof setDidaListTargetSchema>): Promise<Result<DidaRemoteList[]>>;
  run(): Promise<Result<DidaImportReport>>;
}
