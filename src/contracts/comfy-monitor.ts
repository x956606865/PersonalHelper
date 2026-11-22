import { z } from 'zod';

export const comfyAddressSchema = z.string().trim().max(2048).refine(value => {
  try {
    const url = new URL(value);
    return /^https?:\/\//i.test(value) && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}, '请输入 ComfyUI 的 HTTP 或 HTTPS 实例地址。');

export const comfySealedKeySchema = z.base64().min(1).max(16384);
export const comfyApiKeySchema = z.string().trim().min(1).max(4096).regex(/^[!-~]+$/, 'API Key 只能包含可打印的非空格 ASCII 字符。');

const memory = z.object({ used: z.number(), total: z.number() });
export const comfySnapshotSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('unavailable'), message: z.string() }),
  z.object({
    state: z.literal('ready'), running: z.number(), pending: z.number(), task: z.string().optional(),
    node: z.string().optional(), steps: z.object({ value: z.number(), max: z.number() }).optional(),
    device: z.string().optional(), vram: memory.optional(), ram: memory.optional(),
    cpu: z.number().optional(), gpu: z.number().optional(),
    historyUnavailable: z.boolean().optional(),
    latest: z.object({ status: z.string(), name: z.string(), seconds: z.number().optional() }).optional(),
  }),
]);
export type ComfySnapshot = z.infer<typeof comfySnapshotSchema>;
