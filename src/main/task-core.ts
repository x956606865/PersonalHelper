import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { interruptedCore, parseCoreReply, taskWorkerMessageSchema, unavailable, validateCoreInput } from '../contracts/task-wire';
import type { TaskCoreInfo, CoreOperation, CoreReply, ResourceEvent } from '../contracts/task-wire';
import type { Result } from '../contracts/result';
import type { TaskChangedEvent } from '../contracts/tasks';
import type { OrganizationEvent } from '../contracts/organization-wire';
import { NetFetchRelay } from './net-fetch-relay';

interface Pending {
  operation: CoreOperation;
  input: unknown;
  resolve: (reply: CoreReply) => void;
  timer: NodeJS.Timeout;
}

/** Main-process transport only: contains no database connection or business writes. */
export class TaskCore {
  private readonly worker: Worker;
  private readonly pending = new Map<string, Pending>();
  private readonly ready: Promise<Result<TaskCoreInfo>>;
  private readonly exited: Promise<number>;
  private failed = false;
  private closing = false;
  private resolveReady!: (info: Result<TaskCoreInfo>) => void;
  private readonly startupTimer: NodeJS.Timeout;
  private readonly requestTimeoutMs: number;
  private readonly relay: NetFetchRelay | null;

  constructor(options: { workerPath: string; databasePath: string; onChanged: (event: TaskChangedEvent) => void;
    onOrganizationChanged?: (event: OrganizationEvent) => void;
    onResourceChanged?: (event: ResourceEvent) => void;
    attachmentsRoot?: string; envDataRoot?: string; requestTimeoutMs?: number; startupTimeoutMs?: number;
    /** When set, the worker's outbound HTTPS goes through this (Electron's net.fetch in the app) instead of Node's fetch. */
    fetch?: typeof fetch }) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
    this.ready = new Promise((resolve) => { this.resolveReady = resolve; });
    this.worker = new Worker(options.workerPath, { workerData: { databasePath: options.databasePath, envDataRoot: options.envDataRoot,
      attachmentsRoot: options.attachmentsRoot ?? options.databasePath + ".assets", netFetch: options.fetch !== undefined } });
    this.relay = options.fetch ? new NetFetchRelay((reply) => { if (!this.failed) this.worker.postMessage(reply); }, options.fetch) : null;
    this.exited = new Promise((resolve) => this.worker.once('exit', resolve));
    this.startupTimer = setTimeout(() => { this.fail(); void this.worker.terminate(); }, options.startupTimeoutMs ?? 15_000);
    this.worker.on('error', (error) => { console.error('Task worker failed:', error.message); this.fail(); });
    this.worker.on('exit', () => this.fail());
    this.worker.on('message', (raw: unknown) => {
      if (this.failed) return;
      const parsed = taskWorkerMessageSchema.safeParse(raw);
      if (!parsed.success) { this.fail(); void this.worker.terminate(); return; }
      const message = parsed.data;
      if (message.kind === 'ready') {
        clearTimeout(this.startupTimer);
        this.resolveReady({ ok: true, value: message.info });
      } else if (message.kind === 'failed') {
        this.fail();
      } else if (message.kind === 'event') {
        try { options.onChanged(message.event); } catch (error) { console.error('Task event forwarding failed:', error); }
      } else if (message.kind === 'organization-event') {
        try { options.onOrganizationChanged?.(message.event); } catch (error) { console.error('Organization event forwarding failed:', error); }
      } else if (message.kind === 'fetch' || message.kind === 'fetch-abort') {
        if (!this.relay) { this.fail(); void this.worker.terminate(); return; }
        if (message.kind === 'fetch') this.relay.start(message); else this.relay.abort(message.fetchId);
      } else if (message.kind === 'resource-event') {
        try { options.onResourceChanged?.(message.event); } catch (error) { console.error('Resource event forwarding failed:', error); }
      } else {
        const request = this.pending.get(message.requestId);
        if (!request) return; // A timed-out request may still commit; never replay it.
        const reply = parseCoreReply(request.operation, message.result, request.input);
        if (!reply) { this.fail(); void this.worker.terminate(); return; }
        clearTimeout(request.timer);
        this.pending.delete(message.requestId);
        request.resolve(reply);
      }
    });
  }

  private fail(): void {
    this.failed = true;
    this.relay?.closeAll();
    clearTimeout(this.startupTimer);
    this.resolveReady(unavailable());
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.resolve(interruptedCore(request.operation, request.input));
    }
    this.pending.clear();
  }

  async info(): Promise<Result<TaskCoreInfo>> {
    const ready = await this.ready;
    return this.failed || this.closing ? unavailable() : ready;
  }

  async request(operation: CoreOperation, input: unknown): Promise<CoreReply> {
    const parsed = validateCoreInput(operation, input);
    if (!parsed.ok) return parsed;
    if (this.failed || this.closing) return unavailable();
    const ready = await this.ready;
    if (!ready.ok || this.failed || this.closing) return unavailable();
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve(interruptedCore(operation, parsed.value));
      }, operation.endsWith('.importFile') ? Math.max(this.requestTimeoutMs, 120_000) : this.requestTimeoutMs);
      this.pending.set(requestId, { operation, input: parsed.value, resolve, timer });
      try { this.worker.postMessage({ kind: 'request', requestId, operation, input: parsed.value }); }
      catch { this.fail(); }
    });
  }

  async close(): Promise<boolean> {
    if (!this.closing) {
      this.closing = true;
      this.worker.postMessage({ kind: 'close' });
    }
    let timer: NodeJS.Timeout | undefined;
    const code = await Promise.race([this.exited, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 4000); })]);
    clearTimeout(timer);
    if (code === null) { this.fail(); await this.worker.terminate(); return false; }
    return code === 0;
  }
}
