import { z } from 'zod';
import type { ComfySnapshot } from '../contracts/comfy-monitor';
import type { DashboardCard } from '../contracts/dashboard';

const node = z.object({ class_type: z.string().optional(), _meta: z.object({ title: z.string().optional() }).optional() });
const queueItem = z.tuple([z.number(), z.string(), z.record(z.string(), node)]).rest(z.unknown());
const queue = z.object({ queue_running: z.array(queueItem), queue_pending: z.array(z.unknown()) });
const stats = z.object({
  system: z.object({ ram_total: z.number().optional(), ram_free: z.number().optional() }).optional(),
  devices: z.array(z.object({ name: z.string(), type: z.string(), index: z.number().nullish(),
    vram_total: z.number().optional(), vram_free: z.number().optional() })),
});
const historyEntry = z.object({
  prompt: z.tuple([z.number()]).rest(z.unknown()),
  status: z.object({ status_str: z.string(), messages: z.array(z.tuple([z.string(),
    z.object({ timestamp: z.number().optional() })])).optional() }),
});
const eventSchema = z.object({ type: z.string(), data: z.object({
  prompt_id: z.string().optional(), node: z.union([z.string(), z.number()]).nullish(),
  value: z.number().optional(), max: z.number().optional(), cpu_utilization: z.number().optional(),
  gpus: z.array(z.object({ gpu_utilization: z.number().optional() })).optional(),
}) });

function memory(total?: number, free?: number) {
  if (total !== undefined && total > 0 && free !== undefined && free >= 0 && free <= total) return { total, used: total - free };
}
function percent(value?: number) {
  return value !== undefined && value >= 0 && value <= 100 ? Math.round(value) : undefined;
}

const history = z.record(z.string(), historyEntry);
function latestResult(items: z.infer<typeof history>) {
  const item = Object.values(items).at(-1);
  if (!item) return;
  const events = item.status.messages ?? [];
  const start = events.find(([type]) => type === 'execution_start')?.[1].timestamp;
  const end = events.find(([type]) => ['execution_success', 'execution_error', 'execution_interrupted'].includes(type));
  const finish = end?.[1].timestamp;
  const status = end?.[0] === 'execution_interrupted' ? '已中断' : item.status.status_str === 'success' ? '成功'
    : item.status.status_str === 'error' ? '失败' : '已结束';
  return { name: '任务 #' + item.prompt[0], status, seconds: start !== undefined && finish !== undefined && finish >= start
    ? Math.round((finish - start) / 1000) : undefined };
}

async function getJson(base: string, route: string, headers?: Record<string, string>) {
  const response = await fetch(base + route, { headers, signal: AbortSignal.timeout(4500), redirect: 'error' });
  if (!response.ok) {
    void response.body?.cancel();
    throw new Error(response.status === 401 || response.status === 403 ? '访问受限，请检查卡片的 API Key 和实例权限。' : '接口返回 HTTP ' + response.status);
  }
  return response.json() as Promise<unknown>;
}

class ComfyEvents {
  private socket?: WebSocket;
  private expiry?: NodeJS.Timeout;
  progress?: { prompt: string; node: string; steps?: { value: number; max: number } };
  hardware?: { time: number; cpu?: number; gpus?: Array<{ gpu_utilization?: number }> };

  // Visible cards renew the same connection. A hidden card or closed window stops renewing it.
  watch(base: string, headers: Record<string, string> | undefined, expire: () => void) {
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => { this.socket?.close(); expire(); }, 12000);
    if (this.socket) return;
    // Node's built-in WebSocket accepts Undici's handshake options in the main process.
    const NodeWebSocket = WebSocket as new (url: string, options?: { headers?: Record<string, string> }) => WebSocket;
    const socket = new NodeWebSocket(base.replace(/^http/, 'ws') + '/ws', { headers });
    this.socket = socket;
    socket.onclose = () => { this.socket = undefined; this.progress = undefined; this.hardware = undefined; };
    socket.onerror = () => socket.close();
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      let raw: unknown;
      try { raw = JSON.parse(data); } catch { return; }
      const parsed = eventSchema.safeParse(raw);
      if (!parsed.success) return;
      const { type, data: event } = parsed.data;
      if (type === 'crystools.monitor') {
        this.hardware = { time: Date.now(), cpu: percent(event.cpu_utilization), gpus: event.gpus };
      } else if (event.prompt_id && (type === 'executing' || type === 'progress')) {
        this.progress = event.node == null ? undefined : { prompt: event.prompt_id, node: String(event.node),
          steps: event.value !== undefined && event.max !== undefined && event.max > 0 && event.value >= 0 && event.value <= event.max
            ? { value: event.value, max: event.max } : undefined };
      } else if (event.prompt_id === this.progress?.prompt && ['execution_success', 'execution_error', 'execution_interrupted'].includes(type)) {
        this.progress = undefined;
      }
    };
  }
}

export class ComfyMonitor {
  private readonly streams = new Map<string, ComfyEvents>();

  async read({ address, size, sealedKey }: Extract<DashboardCard, { type: 'comfyui' }>, apiKey?: string): Promise<ComfySnapshot> {
    const base = new URL(address).href.replace(/\/+$/, '');
    const headers = apiKey ? { 'X-API-Key': apiKey } : undefined;
    const streamId = JSON.stringify([base, sealedKey]);
    try {
      let stream = this.streams.get(streamId);
      if (size !== 's') {
        stream ??= new ComfyEvents();
        this.streams.set(streamId, stream);
        stream.watch(base, headers, () => this.streams.delete(streamId));
      }
      const [rawQueue, rawStats, rawHistory] = await Promise.all([
        getJson(base, '/queue', headers),
        size !== 's' ? getJson(base, '/system_stats', headers).catch(() => undefined) : undefined,
        size === 'l' ? getJson(base, '/history?max_items=1', headers).catch(() => undefined) : undefined,
      ]);
      const tasks = queue.safeParse(rawQueue);
      if (!tasks.success) return { state: 'unavailable', message: '此地址没有返回 ComfyUI 队列。' };
      const running = tasks.data.queue_running;
      const current = running[0];
      const progress = current && stream?.progress?.prompt === current[1] ? stream.progress : undefined;
      const currentNode = progress && current?.[2][progress.node];
      const system = stats.safeParse(rawStats).data;
      const latest = size === 'l' ? history.safeParse(rawHistory) : undefined;
      const device = system?.devices[0];
      const hardware = stream?.hardware && Date.now() - stream.hardware.time < 15000 ? stream.hardware : undefined;
      return { state: 'ready', pending: tasks.data.queue_pending.length, running: running.length, task: current && '任务 #' + current[0],
        node: progress && (currentNode?._meta?.title || currentNode?.class_type || '节点 ' + progress.node), steps: progress?.steps,
        device: device?.name, vram: device?.type === 'cpu' ? undefined : memory(device?.vram_total, device?.vram_free),
        ram: memory(system?.system?.ram_total, system?.system?.ram_free), cpu: hardware?.cpu,
        gpu: percent(hardware?.gpus?.[device?.index ?? 0]?.gpu_utilization),
        historyUnavailable: latest && !latest.success, latest: latest?.success ? latestResult(latest.data) : undefined };
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      return { state: 'unavailable', message: message.startsWith('访问受限') || message.startsWith('接口返回') ? message
        : error instanceof SyntaxError ? '此地址没有返回 ComfyUI 队列。' : '无法连接实例，请检查地址或网络。' };
    }
  }
}
