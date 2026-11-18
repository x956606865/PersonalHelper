import { serviceLogBatchSchema } from '../contracts/services';
import type { ServiceLogBatch, ServiceLogSubscription, ServicesClient } from '../contracts/services';
import { interruptedServices, parseServicesReply, servicesEventSchema, validateServicesInput } from '../contracts/services-wire';
import type { ServicesWireOperation } from '../contracts/services-wire';
import type { Result } from '../contracts/result';

export interface ServicesTransport {
  invoke(operation: ServicesWireOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (event: unknown) => void): () => void;
  onLog(listener: (batch: unknown) => void): () => void;
}

export function createServicesClient(transport: ServicesTransport): ServicesClient {
  async function request<T>(operation: ServicesWireOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateServicesInput(operation, input);
    if (!parsed.ok) return parsed;
    const bound = structuredClone(parsed.value);
    try {
      return (parseServicesReply(operation, await transport.invoke(operation, structuredClone(bound)), bound)
        ?? interruptedServices(operation)) as Result<T>;
    } catch { return interruptedServices(operation); }
  }
  const quiet = async (operation: ServicesWireOperation, input: unknown) => { await request(operation, input); };
  return {
    list: input => request('services.list', input),
    listPackageScripts: input => request('services.listPackageScripts', input),
    chooseDirectory: (input = {}) => request('services.chooseDirectory', input),
    create: input => request('services.create', input),
    update: input => request('services.update', input),
    delete: input => request('services.delete', input),
    reorder: input => request('services.reorder', input),
    getRuntime: input => request('services.getRuntime', input),
    start: input => request('services.start', input),
    stop: input => request('services.stop', input),
    restart: input => request('services.restart', input),
    checkStatus: input => request('services.checkStatus', input),
    runAction: input => request('services.runAction', input),
    abortAction: input => request('services.abortAction', input),
    stopOrphan: input => request('services.stopOrphan', input),
    releaseOrphan: input => request('services.releaseOrphan', input),
    async openLog(input, listener) {
      // Batches may overtake the invoke reply; hold them until the snapshot says where to resume.
      const early: ServiceLogBatch[] = [];
      let subscription: ServiceLogSubscription | null = null;
      let runId: string | null = null, lastSeq = 0;
      const deliver = (batch: ServiceLogBatch) => {
        if (batch.reset) { runId = batch.runId; lastSeq = 0; }
        else if (batch.runId !== runId) return;
        const entries = batch.entries.filter(entry => entry.seq > lastSeq);
        if (!entries.length && !batch.reset) return;
        lastSeq = entries.at(-1)?.seq ?? lastSeq;
        try { listener({ ...batch, entries }); } catch {}
      };
      const stop = transport.onLog(raw => {
        const batch = serviceLogBatchSchema.safeParse(raw);
        if (!batch.success) return;
        if (!subscription) early.push(batch.data);
        else if (batch.data.subscriptionId === subscription.subscriptionId) deliver(batch.data);
      });
      const opened = await request<ServiceLogSubscription>('services.subscribeLog', input);
      if (!opened.ok) { stop(); return opened; }
      subscription = opened.value;
      runId = subscription.snapshot?.runId ?? null;
      lastSeq = subscription.snapshot?.entries.at(-1)?.seq ?? 0;
      for (const batch of early.splice(0)) if (batch.subscriptionId === subscription.subscriptionId) deliver(batch);
      const subscriptionId = subscription.subscriptionId;
      return { ok: true, value: { snapshot: subscription.snapshot,
        close: async () => { stop(); await quiet('services.unsubscribeLog', { subscriptionId }); } } };
    },
    async watchStatus(input) {
      const watched = await request<{ watchId: string }>('services.watchStatus', input);
      if (!watched.ok) return watched;
      const { watchId } = watched.value;
      return { ok: true, value: { close: () => quiet('services.unwatchStatus', { watchId }) } };
    },
    subscribe: listener => transport.onChanged(raw => {
      const event = servicesEventSchema.safeParse(raw);
      if (!event.success) return;
      try { listener(event.data); } catch {}
    }),
  };
}
