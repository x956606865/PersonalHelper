import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { safeStorage, shell } from 'electron';
import { z } from 'zod';
import { capabilityProviders, reasoningEfforts, searchProviders, type AiModelChoice, type ModelBinding } from '../contracts/ai';
import type { AiAction, AiReply, AiSettings, AiDelta, ToolDecision, PaneCommandExit, ApprovalDetails, ConfirmTool, OperationStep, RunningCommand } from '../contracts/ai';
import { requestHttp, resource, renew, revoke, sessionSchema, signIn, type Session } from './chatgpt-auth';
import { blockPrompt, discoverBlockDirectory, draftCommandPrompt } from './ai-block-context';
import { CommandOutputStore } from './ai-command-output';
import { streamGeneration } from './ai-generation';
import { writeJsonFile } from './json-file';
import { generateSticker } from './ai-sticker';

const accountSchema = z.object({
  clientId: z.string(), subject: z.string(), email: z.string().optional(), credentials: z.string().optional(),
});
const settingsSchema = z.object({
  trustedDirectories: z.array(z.string()).optional(),
  search: z.object({provider:z.enum(searchProviders), credentials:z.string()}).optional(),
  hostId: z.string(), accounts: z.array(accountSchema), activeClientId: z.string().optional(),
  provider: z.object({ baseUrl: z.string(), credentials: z.string().optional() }).optional(),
});
type Stored = z.infer<typeof settingsSchema>;

// Older versions kept safeStorage ciphertext in ai-settings.json. An untouched
// key can stay sealed while the other provider is changed or removed.
const keyFields = {key:z.string().optional(), credentials:z.string().optional()};
const bindingFields = {model:z.string().min(1), key:z.string().min(1)};
const manualSchema = z.object({
  image:z.object({provider:z.enum(capabilityProviders.image), ...bindingFields}).optional(),
  decision:z.object({provider:z.enum(capabilityProviders.decision), ...bindingFields}).optional(),
  provider:z.object({baseUrl:z.string(), ...keyFields}).optional(),
  search:z.object({provider:z.enum(searchProviders), ...keyFields}).optional(),
});
type Manual = z.infer<typeof manualSchema>;
type State = {data:Stored; manual:Manual};

function encrypt(value: string) {
  if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
    throw new Error('系统密钥存储不可用，请解锁后重试。');
  return safeStorage.encryptString(value).toString('base64');
}
function decrypt(value: string) { return safeStorage.decryptString(Buffer.from(value, 'base64')); }

function summary({data,manual}: State): AiSettings {
  const publicBinding = (binding?: ModelBinding) => binding && {provider:binding.provider, model:binding.model};
  return { image:publicBinding(manual.image), decision:publicBinding(manual.decision),
    searchProvider:manual.search?.provider, activeClientId: data.activeClientId, accounts: data.accounts.map((a, index) => ({
    clientId: a.clientId, label: (a.email ?? 'ChatGPT 账号') + ' · ' + (index + 1), connected: Boolean(a.credentials),
  })), provider: manual.provider && { baseUrl: manual.provider.baseUrl, hasKey: Boolean(manual.provider.key || manual.provider.credentials) } };
}

async function testCapability(binding: ModelBinding & {key:string}) {
  const {provider, model, key} = binding;
  let visible: boolean;
  if (provider === 'TypeSafe') {
    const response = await requestHttp('https://api.typesafe.ai/v1/models', {headers:{Authorization:'Bearer ' + key}});
    const list = z.object({models:z.array(z.object({name:z.string()}))}).safeParse(await response.json().catch(() => null));
    visible = list.success && list.data.models.some(entry => entry.name === model);
  } else {
    const google = provider === 'Google Gemini';
    const base = google ? 'https://generativelanguage.googleapis.com/v1beta/models/' : 'https://api.openai.com/v1/models/';
    const response = await requestHttp(base + encodeURIComponent(model), {headers:google ? {'x-goog-api-key':key} : {Authorization:'Bearer ' + key}});
    const metadata = await response.json().catch(() => null);
    // A lookup by alias may return the canonical model name.
    visible = google ? typeof metadata?.name === 'string' && metadata.name.startsWith('models/') : Boolean(metadata?.id && typeof metadata.id === 'string');
  }
  if (!visible) throw new Error('当前凭据查不到这个模型，请检查模型名称和访问权限。');
  return '连接成功，当前密钥可访问 ' + model + ' 的模型信息。';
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
  readonly commandOutputs = new CommandOutputStore();
  private busy = false;
  private approval?: {ticket: string; details:ApprovalDetails; signal:AbortSignal; finish: (decision: ToolDecision) => void};

  private confirmTool(requestId: string, notify: (delta: AiDelta) => void): ConfirmTool {
    return (details, signal) => new Promise(resolve => {
      signal.throwIfAborted();
      const ticket = randomUUID();
      const finish = (decision: ToolDecision) => {
        signal.removeEventListener('abort', cancel);
        this.approval = undefined;
        this.approvalEnded(ticket);
        resolve(decision);
        notify({requestId,approvalEnded:ticket});
      };
      const cancel = () => finish('deny');
      this.approval = {ticket, details, signal, finish};
      signal.addEventListener('abort', cancel, {once:true});
      notify({requestId, approval:{ticket, ...details}});
    });
  }

  async startApprovedPane(ticket:string,start:(cwd:string,command:string,signal:AbortSignal) => Promise<{exited:Promise<PaneCommandExit>}>) {
    const pending = this.approval;
    if (!pending || pending.ticket !== ticket || pending.details.kind !== 'command') throw new Error('命令授权已结束。');
    const ready = start(pending.details.cwd,pending.details.command,pending.signal);
    pending.finish({inPane:ready.then(run => run.exited)});
    await ready;
  }

  private runningCommand?: {id:string; stop:() => void};
  private login?: AbortController;
  private sample?: { id: string; controller: AbortController };
  private sticker?: { id: string; controller: AbortController };
  constructor(private readonly file: string, private readonly manualFile: string, private readonly approvalEnded:(ticket:string) => void) {}

  private async loadSettings(): Promise<Stored> {
    try { return settingsSchema.parse(JSON.parse(await readFile(this.file, 'utf8'))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { hostId: 'urn:uuid:' + randomUUID(), accounts: [] };
      throw new Error('无法读取 AI 服务配置。');
    }
  }
  private async load(): Promise<State> {
    const data = await this.loadSettings();
    try {
      const manual = manualSchema.parse(JSON.parse(await readFile(this.manualFile, 'utf8')));
      return {data,manual};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法读取本地 AI 凭据文件。');
      return {data,manual:{provider:data.provider, search:data.search}};
    }
  }

  private async saveManual({data,manual}: State) {
    await mkdir(path.dirname(this.manualFile), {recursive:true, mode:0o700});
    await writeJsonFile(this.manualFile, manual);
    // Only retire the old settings after the replacement file is in place.
    if (data.provider || data.search) {
      delete data.provider;
      delete data.search;
      await writeJsonFile(this.file, data);
    }
  }

  private async manualKey(state: State, entry: {key?:string; credentials?:string}) {
    if (!entry.credentials) return entry.key;
    let key: string;
    try { key = decrypt(entry.credentials); }
    catch { throw new Error('无法解锁旧版 API 密钥，请在 AI 服务设置中重新填写。'); }
    entry.key = key;
    delete entry.credentials;
    await this.saveManual(state);
    return key;
  }

  async request(action: AiAction, onText: (delta: AiDelta) => void, remote?:import('./terminal-ssh').SshConnection): Promise<AiReply> {
    if (action.kind === 'cancelSticker') {
      if (this.sticker?.id === action.requestId) this.sticker.controller.abort();
      return {settings:summary(await this.load())};
    }
    if (action.kind === 'generateSticker') {
      if (this.sticker) throw new Error('已有贴纸正在生成。');
      const controller = new AbortController();
      this.sticker = {id:action.requestId,controller};
      try {
        const state = await this.load();
        if (!state.manual.image) throw new Error('请先在「设置 → AI 服务」绑定图像生成提供商。');
        const stickerImage = await generateSticker(state.manual.image, action.description, controller.signal);
        return {settings:summary(state), stickerImage};
      } finally { this.sticker = undefined; }
    }
    if (action.kind === 'readLogCitation') {
      const logContext = this.commandOutputs.conversation(action.conversationId,action.cwd).context(action.runId,action.line);
      return {settings:summary(await this.load()),logContext};
    }
    if (action.kind === 'stopCommand') {
      if (this.runningCommand?.id === action.runId) this.runningCommand.stop();
      return {settings:summary(await this.load())};
    }
    if (action.kind === 'answerToolApproval' || action.kind === 'redirectCommand') {
      if (this.approval?.ticket !== action.ticket) throw new Error('本次授权已结束。');
      if (action.kind === 'redirectCommand') {
        if (this.approval.details.kind !== 'command') throw new Error('只有命令授权可以更换做法。');
        this.approval.finish({instruction:action.instruction});
      } else {
        if (action.allow && this.approval.details.kind === 'command' && this.approval.details.interactive) throw new Error('请在新窗格运行这条交互式命令。');
        this.approval.finish(action.allow ? 'allow' : 'deny');
      }
      return {settings:summary(await this.load())};
    }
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
    const generating = action.kind === 'generateSample' || action.kind === 'askBlock' || action.kind === 'repairBlock' || action.kind === 'draftCommand';
    const controller = generating ? new AbortController() : undefined;
    if (generating && controller) this.sample = { id: action.requestId, controller };
    try {
      const state = await this.load();
      const {data,manual} = state;
      const account = 'clientId' in action ? data.accounts.find(a => a.clientId === action.clientId) : undefined;
      let message: string | undefined;
      let firstSignIn = false;
      switch (action.kind) {
        case 'inspectBlockDirectory':
        case 'trustBlockDirectory': {
          const directory = remote ? await remote.directory(action.cwd) : await discoverBlockDirectory(action.cwd, data.trustedDirectories ?? []);
          if (action.kind === 'trustBlockDirectory' && !directory.trusted) {
            if (action.cwd !== directory.cwd) throw new Error('目录已变化，请重新查看信任提示。');
            if (remote) remote.trusted.add(directory.cwd);
            else {
              data.trustedDirectories = [...(data.trustedDirectories ?? []), directory.cwd];
              await writeJsonFile(this.file, data);
            }
            directory.trusted = true;
          }
          return { settings: summary(state), directory };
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
        case 'repairBlock':
        case 'askBlock':
        case 'generateSample':
        case 'testProvider':
        case 'testChat': {
          let prompt;
          if (action.kind === 'draftCommand' || action.kind === 'askBlock' || action.kind === 'repairBlock') {
            const cwd = action.kind === 'draftCommand' ? action.cwd : action.block.cwd;
            if (remote && action.kind !== 'askBlock') throw new Error('SSH 当前支持命令块只读问答。');
            const directory = remote ? await remote.directory(cwd) : await discoverBlockDirectory(cwd, data.trustedDirectories ?? []);
            prompt = action.kind === 'draftCommand' ? await draftCommandPrompt(directory, action.question, action.history)
              : await blockPrompt(directory, action.block, action.question, action.history, action.kind === 'repairBlock', remote ? await remote.rules(directory.cwd) : undefined);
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
            if (!manual.provider) throw new Error('请先保存服务商。');
            base = manual.provider.baseUrl;
            key = await this.manualKey(state, manual.provider);
          }
          if (!generating) return { settings: summary(state), ...await testModels(base, key, chat) };
          const signal = action.kind === 'generateSample' ? AbortSignal.any([controller!.signal, AbortSignal.timeout(90000)]) : controller!.signal;
          let evidence: Pick<AiReply, 'clarification' | 'accessedPaths' | 'searches' | 'repairLog' | 'blockReads' | 'citations'> = {};
          try {
            const model = action.model ?? (await testModels(base, key, chat)).models[0];
            if (!model) throw new Error('当前服务没有可用模型。');
            signal.throwIfAborted();
            const confirm = this.confirmTool(action.requestId,onText);
            const outputs = action.kind === 'repairBlock' || action.kind === 'draftCommand'
              ? this.commandOutputs.conversation(action.conversationId ?? action.requestId,prompt!.toolDirectory) : undefined;
            const session = outputs ? {
              outputs,
              originalCommand:action.kind === 'repairBlock' ? action.block.command : prompt?.nextQuestion ? outputs.latestFailedCommand() : undefined,
              confirm, report:(repairStep: OperationStep) => onText({requestId:action.requestId, repairStep}),
              progress:(runningCommand:RunningCommand | null, stop?:() => void) => {
                this.runningCommand = runningCommand && stop ? {id:runningCommand.id, stop} : undefined;
                onText({requestId:action.requestId, runningCommand});
              },
            } : undefined;
            const saved = manual.search;
            const search = saved && prompt && {provider:saved.provider, key:async () => {
              const value = await this.manualKey(state,saved);
              if (!value) throw new Error('请在 AI 服务设置中填写搜索密钥。');
              return value;
            }, confirm};
            evidence = await streamGeneration(model, base, chat, key, signal, text => onText({ requestId: action.requestId, text }), prompt, action.kind === 'generateSample' ? undefined : action.effort, remote ? undefined : search, session,remote);
            message = '生成完成。';
          } catch (error) {
            if (controller!.signal.aborted) message = '已停止生成。';
            else if (signal.aborted) throw new Error('生成超时，请重试。');
            else throw error;
          }
          return { settings: summary(state), message, ...evidence };
        }
        case 'bindCapability': {
          const {capability,provider,model} = action;
          const saved = manual[capability];
          const key = action.key || (saved?.provider === provider ? saved.key : undefined);
          if (!key) throw new Error('请填写所选提供商的 API 密钥。');
          if (capability === 'image' && provider !== 'TypeSafe') manual.image = {provider, model, key};
          else if (capability === 'decision' && provider !== 'Google Gemini') manual.decision = {provider, model, key};
          else throw new Error('该提供商不支持所选能力。');
          break;
        }
        case 'unbindCapability':
          delete manual[action.capability];
          break;
        case 'testCapability': {
          const binding = manual[action.capability];
          if (!binding) throw new Error('请先绑定提供商。');
          return {settings:summary(state), message:await testCapability(binding)};
        }
        case 'saveSearch':
          manual.search = {provider:action.provider, key:action.key};
          message = '已启用 ' + action.provider + ' 搜索。';
          break;
        case 'disableSearch':
          delete manual.search;
          message = '已关闭联网搜索。';
          break;
        case 'saveProvider': {
          const baseUrl = endpoint(action.baseUrl);
          const key = action.key.trim();
          if (key || manual.provider?.baseUrl !== baseUrl) manual.provider = {baseUrl, key:key || undefined};
          message = '已保存服务商。';
          break;
        }
        case 'removeProvider':
          delete manual.provider;
          message = '已移除服务商。';
          break;
        default: throw new Error('未知 AI 设置操作。');
      }
      if (['bindCapability','unbindCapability','saveSearch','disableSearch','saveProvider','removeProvider'].includes(action.kind)) await this.saveManual(state);
      else await writeJsonFile(this.file, data);
      return { settings: summary(state), message, firstSignIn };
    } finally {
      this.busy = false;
      this.sample = undefined;
      this.login = undefined;
    }
  }
}
