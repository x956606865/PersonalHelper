import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { safeStorage, shell } from 'electron';
import { z } from 'zod';
import { reasoningEfforts, type AiModelChoice } from '../contracts/ai';
import type { AiAction, AiReply, AiSettings, AiDelta } from '../contracts/ai';
import { requestHttp, resource, renew, revoke, sessionSchema, signIn, type Session } from './chatgpt-auth';
import { blockPrompt, discoverBlockDirectory, draftCommandPrompt } from './ai-block-context';
import { streamGeneration } from './ai-generation';
import { writeJsonFile } from './json-file';

const accountSchema = z.object({
  clientId: z.string(), subject: z.string(), email: z.string().optional(), credentials: z.string().optional(),
});
const settingsSchema = z.object({
  trustedDirectories: z.array(z.string()).optional(),
  hostId: z.string(), accounts: z.array(accountSchema), activeClientId: z.string().optional(),
  provider: z.object({ baseUrl: z.string(), credentials: z.string().optional() }).optional(),
});
type Stored = z.infer<typeof settingsSchema>;

function encrypt(value: string) {
  if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
    throw new Error('系统密钥存储不可用，请解锁后重试。');
  return safeStorage.encryptString(value).toString('base64');
}
function decrypt(value: string) { return safeStorage.decryptString(Buffer.from(value, 'base64')); }

function summary(data: Stored): AiSettings {
  return { activeClientId: data.activeClientId, accounts: data.accounts.map((a, index) => ({
    clientId: a.clientId, label: (a.email ?? 'ChatGPT 账号') + ' · ' + (index + 1), connected: Boolean(a.credentials),
  })), provider: data.provider && { baseUrl: data.provider.baseUrl, hasKey: Boolean(data.provider.credentials) } };
}

function endpoint(input: string) {
  const url = URL.parse(input);
  if (!url || url.search || url.hash || url.username || url.password) throw new Error('请输入不含密钥和查询参数的 API 基础地址。');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) throw new Error('远程 API 请使用 HTTPS，本机服务可使用 HTTP。');
  return url.href.replace(/\/+$/, '');
}

async function testModels(baseUrl: string, key: string | undefined, chat: boolean) {
  const response = await requestHttp(baseUrl + '/models', { headers: key ? { Authorization: 'Bearer ' + key } : {} });
  const payload = await response.json().catch(() => null);
  const metadata = z.object({
    supported_reasoning_levels: z.unknown().optional(), supported_reasoning_efforts: z.unknown().optional(), reasoning: z.boolean().optional().catch(undefined),
  });
  const models = chat
    ? z.object({ models: z.array(metadata.extend({ slug: z.string().min(1), visibility: z.string().optional() })) }).safeParse(payload)
    : z.object({ data: z.array(metadata.extend({ id: z.string().min(1) })) }).safeParse(payload);
  if (!models.success) throw new Error('模型列表格式不兼容，请检查 API 基础地址。');
  const items = 'models' in models.data ? models.data.models.filter(m => m.visibility === 'list') : models.data.data;
  const modelChoices: AiModelChoice[] = items.map(m => {
    const levels = m.supported_reasoning_levels ?? m.supported_reasoning_efforts;
    const advertised = Array.isArray(levels) ? levels.map(v => typeof v === 'string' ? v : v?.effort) : undefined;
    return { id: 'slug' in m ? m.slug : m.id, efforts: advertised ? reasoningEfforts.filter(value => advertised.includes(value))
      : m.reasoning === false ? [] : ['low','medium','high'] };
  });
  const ids = modelChoices.map(m => m.id);
  return { models: ids, modelChoices, message: ids.length ? '连接成功，可用模型 ' + ids.length + ' 个。' : '连接成功，当前没有可用模型。' };
}

export class AiSettingsHost {
  private busy = false;
  private login?: AbortController;
  private sample?: { id: string; controller: AbortController };
  constructor(private readonly file: string) {}

  private async load(): Promise<Stored> {
    try { return settingsSchema.parse(JSON.parse(await readFile(this.file, 'utf8'))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { hostId: 'urn:uuid:' + randomUUID(), accounts: [] };
      throw new Error('无法读取 AI 服务配置。');
    }
  }
  async request(action: AiAction, onText: (delta: AiDelta) => void): Promise<AiReply> {
    if (action.kind === 'cancelSample' || action.kind === 'cancelGeneration') {
      if (this.sample?.id === action.requestId) this.sample.controller.abort();
      return { settings: summary(await this.load()) };
    }
    if (action.kind === 'cancel') this.login?.abort();
    if (action.kind === 'usage') await shell.openExternal('https://chatgpt.com/settings/usage');
    if (['cancel', 'usage', 'status'].includes(action.kind)) return { settings: summary(await this.load()) };
    if (this.busy) throw new Error('正在处理另一项 AI 设置操作，请稍后重试。');
    this.busy = true;
    const login = action.kind === 'signIn' ? new AbortController() : undefined;
    this.login = login;
    const generating = action.kind === 'generateSample' || action.kind === 'askBlock' || action.kind === 'draftCommand';
    const controller = generating ? new AbortController() : undefined;
    if (generating && controller) this.sample = { id: action.requestId, controller };
    try {
      const data = await this.load();
      const account = 'clientId' in action ? data.accounts.find(a => a.clientId === action.clientId) : undefined;
      let message: string | undefined;
      let firstSignIn = false;
      switch (action.kind) {
        case 'inspectBlockDirectory':
        case 'trustBlockDirectory': {
          const directory = await discoverBlockDirectory(action.cwd, data.trustedDirectories ?? []);
          if (action.kind === 'trustBlockDirectory' && !directory.trusted) {
            if (action.cwd !== directory.cwd) throw new Error('目录已变化，请重新查看信任提示。');
            data.trustedDirectories = [...(data.trustedDirectories ?? []), directory.cwd];
            await writeJsonFile(this.file, data);
            directory.trusted = true;
          }
          return { settings: summary(data), directory };
        }
        case 'signIn': {
          if (action.clientId && !account) throw new Error('找不到已保存的账号。');
          await writeJsonFile(this.file, data); // Persist the host before the first browser handoff.
          const saved = account && { ...account, session: account.credentials ? sessionSchema.parse(JSON.parse(decrypt(account.credentials))) : undefined };
          const result = await signIn(data.hostId, saved, url => shell.openExternal(url), AbortSignal.any([login!.signal, AbortSignal.timeout(180000)]));
          const index = data.accounts.findIndex(a => a.clientId === result.clientId);
          if (index >= 0 && data.accounts[index]!.subject !== result.subject) throw new Error('账号身份不一致。');
          const updated = { clientId: result.clientId, email: result.email, subject: result.subject, credentials: encrypt(JSON.stringify(result.session)) };
          if (index >= 0) data.accounts[index] = updated;
          else data.accounts.push(updated);
          firstSignIn = index < 0;
          data.activeClientId = result.clientId;
          message = '已绑定 ChatGPT 账号。';
          break;
        }
        case 'signOut': {
          if (!account?.credentials) throw new Error('请先登录这个 ChatGPT 账号。');
          const session = sessionSchema.parse(JSON.parse(decrypt(account.credentials)));
          try { await revoke(account.clientId, session); message = '已断开 ChatGPT 连接。'; }
          catch { message = '已在本机退出。远端撤销未确认，可在 ChatGPT 设置中断开连接。'; }
          delete account.credentials;
          if (data.activeClientId === account.clientId) data.activeClientId = data.accounts.find(a => a.credentials)?.clientId;
          break;
        }
        case 'draftCommand':
        case 'askBlock':
        case 'generateSample':
        case 'testProvider':
        case 'testChat': {
          let prompt;
          if (action.kind === 'draftCommand' || action.kind === 'askBlock') {
            const cwd = action.kind === 'draftCommand' ? action.cwd : action.block.cwd;
            const directory = await discoverBlockDirectory(cwd, data.trustedDirectories ?? []);
            prompt = action.kind === 'draftCommand' ? await draftCommandPrompt(directory, action.question, action.history)
              : await blockPrompt(directory, action.block, action.question, action.history);
          }
          const chat = 'clientId' in action && !!action.clientId;
          let base: string, key: string | undefined;
          if (chat) {
            if (!account?.credentials) throw new Error('请先登录这个 ChatGPT 账号。');
            let current: Session = sessionSchema.parse(JSON.parse(decrypt(account.credentials)));
            if (current.expires < Date.now() + 60000) {
              current = await renew(account.clientId, current);
              account.credentials = encrypt(JSON.stringify(current));
              await writeJsonFile(this.file, data);
            }
            base = resource;
            key = current.access;
          } else {
            if (!data.provider) throw new Error('请先保存服务商。');
            base = data.provider.baseUrl;
            key = data.provider.credentials ? decrypt(data.provider.credentials) : undefined;
          }
          if (!generating) return { settings: summary(data), ...await testModels(base, key, chat) };
          const signal = AbortSignal.any([controller!.signal, AbortSignal.timeout(90000)]);
          let accessedPaths: string[] | undefined;
          try {
            const model = action.model ?? (await testModels(base, key, chat)).models[0];
            if (!model) throw new Error('当前服务没有可用模型。');
            signal.throwIfAborted();
            accessedPaths = await streamGeneration(model, base, chat, key, signal, text => onText({ requestId: action.requestId, text }), prompt, action.kind === 'generateSample' ? undefined : action.effort);
            message = '生成完成。';
          } catch (error) {
            if (controller!.signal.aborted) message = '已停止生成。';
            else if (signal.aborted) throw new Error('生成超时，请重试。');
            else throw error;
          }
          return { settings: summary(data), message, accessedPaths };
        }
        case 'saveProvider': {
          const baseUrl = endpoint(action.baseUrl);
          const key = action.key.trim();
          const credentials = key ? encrypt(key) : data.provider?.baseUrl === baseUrl ? data.provider.credentials : undefined;
          data.provider = { baseUrl, credentials };
          message = '已保存服务商。';
          break;
        }
        case 'removeProvider':
          delete data.provider;
          message = '已移除服务商。';
          break;
        default: throw new Error('未知 AI 设置操作。');
      }
      await writeJsonFile(this.file, data);
      return { settings: summary(data), message, firstSignIn };
    } finally {
      this.busy = false;
      this.sample = undefined;
      this.login = undefined;
    }
  }
}
