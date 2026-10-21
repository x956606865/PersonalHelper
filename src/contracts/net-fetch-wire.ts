import { z } from 'zod';
import { taskIdSchema } from './result';

/**
 * Worker ⇄ main relay for outbound HTTPS. The worker's own fetch uses Node's HTTP stack, which ignores the
 * macOS system proxy; the main process forwards requests to Electron's net.fetch (Chromium stack) instead.
 * URLs may carry credentials (the release iCal address), so they are never logged on either side.
 */
export const NET_FETCH_MAX_URL = 4096;
export const netFetchRequestSchema = z.strictObject({
  kind: z.literal('fetch'), fetchId: taskIdSchema, url: z.string().min(1).max(NET_FETCH_MAX_URL),
  headers: z.record(z.string(), z.string()), redirect: z.enum(['follow', 'error']),
});
export type NetFetchRequest = z.infer<typeof netFetchRequestSchema>;
export const netFetchAbortSchema = z.strictObject({ kind: z.literal('fetch-abort'), fetchId: taskIdSchema });

export const netFetchReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('fetch-head'), fetchId: taskIdSchema, status: z.number().int().min(200).max(599),
    statusText: z.string(), headers: z.array(z.tuple([z.string(), z.string()])) }),
  z.strictObject({ kind: z.literal('fetch-chunk'), fetchId: taskIdSchema, chunk: z.instanceof(Uint8Array) }),
  z.strictObject({ kind: z.literal('fetch-end'), fetchId: taskIdSchema }),
  z.strictObject({ kind: z.literal('fetch-error'), fetchId: taskIdSchema }),
]);
export type NetFetchReply = z.infer<typeof netFetchReplySchema>;
