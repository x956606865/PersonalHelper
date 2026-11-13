import { randomBytes, randomUUID } from 'node:crypto';
import { PRODUCT_NAME } from '../contracts/product';
import { createServer } from 'node:http';
import { didaIdSchema, didaImportFileSchema, emptyDidaImportFile, DIDA_REDIRECT_PORT, DIDA_REDIRECT_URI, maskDidaClientId } from '../contracts/dida-import';
import type { DidaImportFile, DidaImportReport, DidaImportStatus, DidaRemoteList, DidaSkipReason, DidaTarget } from '../contracts/dida-import';
import { validateDidaImportInput } from '../contracts/dida-import-wire';
import type { DidaImportOperation, DidaImportValue } from '../contracts/dida-import-wire';
import { success } from '../contracts/result';
import type { DidaUnavailableReason, Result } from '../contracts/result';
import { decideDidaImport, parseDidaTasks } from '../core/dida-import-rules';
import { readJsonFile, writeJsonFile } from './json-file';

const AUTHORIZE_URL = 'https://dida365.com/oauth/authorize';
const TOKEN_URL = 'https://dida365.com/oauth/token';
const API_URL = 'https://api.dida365.com/open/v1';
/** TODO-R66: read only; the import never writes to Dida. */
const SCOPE = 'tasks:read';
const MAX_BODY = 5 * 1024 * 1024;

type CoreOperation = 'calendarEvents.create' | 'create' | 'setRecurrence';
export interface DidaImportHostPorts {
  file: string;
  /** Electron's `net.fetch` in the app, so the macOS system proxy applies. */
  fetch: typeof fetch;
  openExternal(url: string): Promise<void>;
  core(operation: CoreOperation, input: unknown): Promise<Result<unknown>>;
  now?(): Date;
  callbackPort?: number;
  authTimeoutMs?: number;
  requestTimeoutMs?: number;
}

class DidaError extends Error {
  constructor(readonly reason: DidaUnavailableReason, message: string) { super(message); }
}
const unavailable = (reason: DidaUnavailableReason, message: string): Result<never> =>
  ({ ok: false, error: { code: 'DIDA_UNAVAILABLE', reason, writeOutcome: 'not_committed', message } });
const emptyReport = (): DidaImportReport => ({ created: { calendar: 0, task: 0 }, existing: 0, remindersDropped: 0, failures: [], failed: 0,
  skipped: { 'not-recurring': 0, timed: 0, 'multi-day': 0, lunar: 0, 'unsupported-rule': 0, invalid: 0 } });

/** TODO-R66—R70: owns `dida-import.json`, the OAuth round trip and the import run. Secrets never leave this class. */
export class DidaImportHost {
  private stored: Promise<DidaImportFile> | undefined;
  private writes: Promise<unknown> = Promise.resolve();
  private busy = false;
  private lists: { id: string; name: string; closed: boolean }[] | undefined;

  constructor(private readonly ports: DidaImportHostPorts) {}

  async request(operation: DidaImportOperation, input: unknown): Promise<Result<DidaImportValue>> {
    const validated = validateDidaImportInput(operation, input); if (!validated.ok) return validated;
    const value = validated.value as Record<string, string>;
    try {
      switch (operation) {
        case 'didaImport.getStatus': return success(this.status(await this.load()));
        case 'didaImport.setCredentials': return success(this.status(await this.update((file) => ({ ...file,
          clientId: value.clientId!, clientSecret: value.clientSecret!, token: file.clientId === value.clientId ? file.token : null }))));
        case 'didaImport.disconnect': return success(this.status(await this.update((file) => ({ ...file, clientSecret: null, token: null }))));
        case 'didaImport.connect': return await this.exclusive(() => this.connect());
        case 'didaImport.listRemoteLists': return success(await this.remoteLists(true));
        case 'didaImport.setListTarget': {
          const file = await this.update((current) => ({ ...current, targets: { ...current.targets, [value.listId!]: value.target as DidaTarget } }));
          return success(this.withTargets(this.lists ?? [], file));
        }
        case 'didaImport.run': return await this.exclusive(() => this.run());
      }
    } catch (error) {
      if (error instanceof DidaError) return unavailable(error.reason, error.message);
      throw error;
    }
  }

  private now(): Date { return this.ports.now?.() ?? new Date(); }
  private load(): Promise<DidaImportFile> {
    return this.stored ??= readJsonFile(this.ports.file, didaImportFileSchema).then((file) => file ?? emptyDidaImportFile());
  }
  /** Serialized so concurrent requests never write from the same stale copy. */
  private update(change: (file: DidaImportFile) => DidaImportFile): Promise<DidaImportFile> {
    const write = this.writes.then(async () => {
      const next = didaImportFileSchema.parse(change(await this.load()));
      await writeJsonFile(this.ports.file, next);
      this.stored = Promise.resolve(next);
      return next;
    });
    this.writes = write.catch(() => undefined);
    return write;
  }
  private status(file: DidaImportFile): DidaImportStatus {
    const connected = file.token !== null && Date.parse(file.token.expiresAt) > this.now().getTime();
    return { configured: file.clientId !== null && file.clientSecret !== null, maskedClientId: file.clientId && maskDidaClientId(file.clientId),
      connected, expiresAt: file.token?.expiresAt ?? null, importedCount: Object.keys(file.imported).length, redirectUri: DIDA_REDIRECT_URI };
  }
  private async exclusive<T>(work: () => Promise<Result<T>>): Promise<Result<T>> {
    if (this.busy) return unavailable('busy', '上一次授权或导入还没结束。');
    this.busy = true;
    try { return await work(); } finally { this.busy = false; }
  }

  private async connect(): Promise<Result<DidaImportStatus>> {
    const file = await this.load();
    if (!file.clientId || !file.clientSecret) return unavailable('not_configured', '请先填写滴答开放平台应用的 client_id 和 client_secret。');
    const state = randomBytes(24).toString('hex');
    const code = await this.awaitCallback(state, async () => {
      await this.ports.openExternal(`${AUTHORIZE_URL}?${new URLSearchParams({ client_id: file.clientId!, redirect_uri: DIDA_REDIRECT_URI,
        response_type: 'code', scope: SCOPE, state })}`);
    });
    const response = await this.send(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: DIDA_REDIRECT_URI, scope: SCOPE,
        client_id: file.clientId, client_secret: file.clientSecret }).toString() });
    if (!response.ok) {
      // OAuth error codes (e.g. invalid_scope) are not secrets and tell the user what to fix.
      const error = await response.json().then((body: { error?: unknown }) => typeof body?.error === 'string' ? body.error.slice(0, 64) : '', () => '');
      throw new DidaError('auth_failed', `滴答拒绝了授权（HTTP ${response.status}${error ? `，${error}` : ''}），请检查 client_id、client_secret 和回调地址。`);
    }
    const body = await this.json(response) as { access_token?: unknown; expires_in?: unknown } | null;
    const expiresIn = typeof body?.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : undefined;
    if (typeof body?.access_token !== 'string' || !expiresIn) throw new DidaError('auth_failed', '滴答返回的授权结果无法识别。');
    const expiresAt = new Date(this.now().getTime() + expiresIn * 1000).toISOString();
    return success(this.status(await this.update((current) => ({ ...current, token: { accessToken: body.access_token as string, expiresAt } }))));
  }

  /** Listens on 127.0.0.1 only, accepts exactly one redirect carrying our `state`, and gives up after the timeout. */
  private awaitCallback(state: string, open: () => Promise<void>): Promise<string> {
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const finish = (error: DidaError | undefined, code?: string) => {
        clearTimeout(timer); server.close();
        if (error) reject(error); else resolve(code!);
      };
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) { response.writeHead(404).end(); return; }
        const code = url.searchParams.get('code');
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          .end(`<!doctype html><meta charset="utf-8"><p>${code ? `授权完成，可以回到 ${PRODUCT_NAME} 了。` : `授权没有完成，请回到 ${PRODUCT_NAME} 重试。`}</p>`);
        finish(code ? undefined : new DidaError('auth_failed', '滴答授权被取消或失败。'), code ?? undefined);
      });
      server.once('error', (error: NodeJS.ErrnoException) => finish(error.code === 'EADDRINUSE'
        ? new DidaError('port_in_use', `本机端口 ${this.ports.callbackPort ?? DIDA_REDIRECT_PORT} 被占用，无法接收授权回调。`)
        : new DidaError('auth_failed', '无法启动授权回调。')));
      server.listen(this.ports.callbackPort ?? DIDA_REDIRECT_PORT, '127.0.0.1', () => {
        timer = setTimeout(() => finish(new DidaError('auth_timeout', '等待授权超时，请重试。')), this.ports.authTimeoutMs ?? 5 * 60_000);
        open().catch(() => finish(new DidaError('auth_failed', '无法打开浏览器。')));
      });
    });
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try { return await this.ports.fetch(url, { ...init, signal: AbortSignal.timeout(this.ports.requestTimeoutMs ?? 20_000) }); }
    catch { throw new DidaError('network', '无法连接滴答，请检查网络。'); }
  }
  private async json(response: Response): Promise<unknown> {
    const text = await response.text().catch(() => '');
    if (text.length > MAX_BODY) throw new DidaError('network', '滴答返回的数据过大。');
    try { return JSON.parse(text); } catch { throw new DidaError('network', '滴答返回的数据无法解析。'); }
  }
  private async get(path: string): Promise<unknown> {
    const file = await this.load();
    if (!file.token) throw new DidaError('not_connected', '请先连接滴答账号。');
    if (Date.parse(file.token.expiresAt) <= this.now().getTime()) throw new DidaError('expired', '滴答授权已过期，请重新连接。');
    const response = await this.send(`${API_URL}${path}`, { headers: { Authorization: `Bearer ${file.token.accessToken}` } });
    if (response.status === 401) {
      await this.update((current) => ({ ...current, token: null }));
      throw new DidaError('expired', '滴答授权已失效，请重新连接。');
    }
    if (!response.ok) throw new DidaError('network', `滴答接口返回 HTTP ${response.status}。`);
    return this.json(response);
  }

  private async remoteLists(refresh: boolean): Promise<DidaRemoteList[]> {
    if (refresh || !this.lists) {
      const body = await this.get('/project');
      this.lists = (Array.isArray(body) ? body : []).flatMap((item: Record<string, unknown>) => {
        const id = didaIdSchema.safeParse(item?.id);
        if (!id.success || (item.kind !== undefined && item.kind !== 'TASK')) return [];
        return [{ id: id.data, name: String(item.name ?? '').slice(0, 500), closed: item.closed === true }];
      });
    }
    return this.withTargets(this.lists, await this.load());
  }
  private withTargets(lists: { id: string; name: string; closed: boolean }[], file: DidaImportFile): DidaRemoteList[] {
    return lists.map((list) => ({ ...list, target: file.targets[list.id] ?? 'skip' }));
  }

  /** TODO-R67—R69: creates what is missing, records each success at once, and never stops on one bad task. */
  private async run(): Promise<Result<DidaImportReport>> {
    const report = emptyReport();
    // A list deleted in Dida can no longer be set to "skip" from the UI, so it must not break every later run.
    const known = new Set((await this.remoteLists(true)).map((list) => list.id));
    const targets = Object.entries((await this.load()).targets)
      .filter((entry): entry is [string, 'calendar' | 'task'] => entry[1] !== 'skip' && known.has(entry[0]));
    for (const [listId, target] of targets) {
      for (const task of parseDidaTasks(await this.get(`/project/${encodeURIComponent(listId)}/data`))) {
        if ((await this.load()).imported[task.id]) { report.existing++; continue; }
        const decision = decideDidaImport(task, target);
        if (decision.kind === 'skip') { report.skipped[decision.reason as DidaSkipReason]++; continue; }
        const id = randomUUID();
        const failure = decision.kind === 'calendar'
          ? await this.ports.core('calendarEvents.create', { id, projectId: null, ...decision.event }).then((reply) => reply.ok ? undefined : reply.error.message)
          : await this.createTask(id, decision.task, decision.rule);
        if (failure === null || failure === undefined) {
          await this.update((current) => ({ ...current, imported: { ...current.imported, [task.id]: { target: decision.kind as 'calendar' | 'task', id,
            etag: task.etag ?? null, importedAt: this.now().toISOString() } } }));
        }
        if (failure === undefined) {
          report.created[decision.kind]++;
          if (decision.remindersDropped) report.remindersDropped++;
        } else {
          report.failed++;
          if (report.failures.length < 50) report.failures.push({ title: decision.kind === 'calendar' ? decision.event.title : decision.task.title,
            message: (failure ?? '已创建待办，但没能设置重复，请手动设置。').slice(0, 500) });
        }
      }
    }
    return success(report);
  }

  /** `undefined` on success, an error message when nothing was created, `null` when the task exists without its repeat. */
  private async createTask(id: string, task: { title: string; date: string }, rule: unknown): Promise<string | null | undefined> {
    const created = await this.ports.core('create', { id, title: task.title, due: { kind: 'date', date: task.date } });
    if (!created.ok) return created.error.message;
    const revision = (created.value as { revision: number }).revision;
    const repeated = await this.ports.core('setRecurrence', { id, expectedRevision: revision, rule });
    return repeated.ok ? undefined : null;
  }
}
