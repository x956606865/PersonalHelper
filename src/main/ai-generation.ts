import { stream as responses } from '@earendil-works/pi-ai/api/openai-responses';
import { stream as completions } from '@earendil-works/pi-ai/api/openai-completions';
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';
import type { Message, Model } from '@earendil-works/pi-ai';
import type { AiTurn, OperationStep, ReasoningEffort, WebSearchRecord } from '../contracts/ai';
import { runWebSearch, webSearchTool, type SearchConnection } from './ai-web-search';
import { repairTools, runApprovedTool, runCommandTool, type CommandSession } from './ai-repair-tools';
import { commandOutputTools } from './ai-command-output';
import { blockOutputTools, runBlockOutputTool } from './ai-block-output';
import { projectTools, runProjectTool } from './ai-project-tools';
import { net } from 'electron';

// This settings probe has no workspace, terminal input, tools or project instructions.
const sample = '请用中文简述这段示例日志的原因，并给出一个检查步骤。\n$ npm run build\nsrc/app.ts(4,7): error TS2322: Type \'string\' is not assignable to type \'number\'.\nExit code: 2';

export async function streamGeneration(id: string, baseUrl: string, chat: boolean, key: string | undefined,
  signal: AbortSignal, onText: (text: string) => void, prompt: {text: string; systemPrompt?: string; history?: AiTurn[]; nextQuestion?: string; toolDirectory?: string; projectContext?: string[]; blockLines?:string[]} = {text: sample}, effort?: ReasoningEffort, search?: SearchConnection, session?: CommandSession) {
  const model: Omit<Model<'openai-responses'>, 'api' | 'compat'> = {
    id, name: id, provider: chat ? 'openai' : 'custom', baseUrl, input: ['text'], reasoning: false,
    contextWindow: 4096, maxTokens: 512, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const userMessage = (content: string): Message => ({ role: 'user', content, timestamp: Date.now() });
  const messages: Message[] = [userMessage(prompt.text)];
  for (const [index, turn] of (prompt.history ?? []).entries()) {
    if (index > 0) messages.push(userMessage(turn.question));
    for (const instruction of turn.corrections ?? []) messages.push(userMessage(instruction));
    if (!turn.answer) continue;
    // Pi requires usage metadata even for replayed, text-only assistant messages.
    messages.push({ role: 'assistant', api: chat ? 'openai-responses' : 'openai-completions',
      provider: model.provider, model: id, content: [{type:'text', text:turn.answer}],
      timestamp: Date.now(), stopReason: 'stop', usage: {input:0, output:0, cacheRead:0, cacheWrite:0, totalTokens:0,
        cost:{...model.cost, total:0}} });
  }
  if (prompt.nextQuestion) messages.push(userMessage(prompt.nextQuestion));
  let httpStatus: number | undefined;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    if (!key) headers.delete('Authorization');
    const result = await net.fetch(input instanceof URL ? input.href : input, {
      ...init, headers, redirect: 'error', credentials: 'omit',
    });
    httpStatus = result.status;
    return result;
  };
  // Forward the exact catalog level, including provider levels outside Pi's built-in enum.
  const onPayload = effort ? (payload: unknown) => ({ ...(payload as Record<string, unknown>),
    ...(chat ? { reasoning: { effort } } : { reasoning_effort: effort }),
  }) : undefined;
  const options = { onPayload, fetch, apiKey: key || 'unused', signal, maxRetries: 0, maxTokens: prompt.toolDirectory ? undefined : 512, cacheRetention: 'none' as const };
  const accessed = new Set<string>();
  const searches: WebSearchRecord[] = [];
  const blockReads:string[] = [];
  const repairLog: OperationStep[] = [];
  const approvalTools = session ? [runCommandTool, ...(session.originalCommand !== undefined ? repairTools : [])] : [];
  const baseTools = prompt.toolDirectory ? [...projectTools, ...(prompt.blockLines?.length ? blockOutputTools : []), ...(search ? [webSearchTool] : []), ...approvalTools] : undefined;
  const projectContext = [...(prompt.projectContext ?? [])];
  while (true) {
    signal.throwIfAborted();
    const canReadRuns = session?.outputs.hasRuns();
    const tools = baseTools && canReadRuns ? [...baseTools,...commandOutputTools] : baseTools;
    const context = normalizeContext({systemPrompt:prompt.systemPrompt, messages, tools});
    let finished: Extract<Message, {role:'assistant'}> | undefined;
    const stream = chat ? responses({ ...model, api: 'openai-responses' }, context, options)
      : completions({ ...model, api: 'openai-completions', compat: { supportsUsageInStreaming: false, supportsStore: false } }, context, options);
    let hasText = false;
    for await (const event of stream) {
      signal.throwIfAborted();
      if (event.type === 'error') {
        if (httpStatus === 401 || httpStatus === 403) throw new Error('服务拒绝生成请求，请检查凭据和模型权限。');
        if (httpStatus === 400 && effort) throw new Error('服务拒绝了生成参数，可改用默认思考强度或其他模型后重试。');
        throw new Error(httpStatus && httpStatus >= 400 ? '生成请求失败，HTTP ' + httpStatus : '未收到完整回答，请检查网络和模型的流式生成支持。');
      }
      if (event.type === 'done') finished = event.message;
      if (event.type === 'text_delta' && event.delta) { hasText = true; onText(event.delta); }
    }
    if (finished?.stopReason === 'length') throw new Error('模型服务已达到输出上限，已保留收到的内容。');
    const requests = finished?.content.filter(block => block.type === 'toolCall') ?? [];
    if (!requests.length) {
      if (!hasText) throw new Error('模型未返回文本，请选择支持文本生成的模型。');
      return {accessedPaths:[...accessed], searches, repairLog, blockReads, citations:session && [...session.outputs.citations.values()]};
    }
    if (!prompt.toolDirectory || !finished || finished.stopReason !== 'toolUse') throw new Error('模型返回了不完整或未启用的工具调用。');
    messages.push(finished);
    for (const call of requests) {
      signal.throwIfAborted();
      if (session?.redirection) {
        messages.push({role:'toolResult',toolCallId:call.id,toolName:call.name,timestamp:Date.now(),isError:true,
          content:[{type:'text',text:'用户已要求换个做法，跳过原方案的后续步骤。'}]});
        continue;
      }
      if (session && canReadRuns && commandOutputTools.some(tool => tool.name === call.name)) {
        const result = session.outputs.query(call,blockReads);
        messages.push(result);
        for (const part of result.content) if (part.type === 'text') projectContext.push(part.text);
        continue;
      }
      if (prompt.blockLines?.length && blockOutputTools.some(t => t.name === call.name)) {
        const result = runBlockOutputTool(prompt.blockLines,call,blockReads);
        messages.push(result);
        for (const part of result.content) if (part.type === 'text') projectContext.push(part.text);
        continue;
      }
      if (search && call.name === webSearchTool.name) {
        messages.push(await runWebSearch(search, call, signal, searches, projectContext));
        continue;
      }
      if (session && approvalTools.some(tool => tool.name === call.name)) {
        const result = await runApprovedTool(prompt.toolDirectory,session,call,signal,step => {
          repairLog.push(step); session.report(step);
        });
        messages.push(result);
        for (const part of result.content) if (part.type === 'text') projectContext.push(part.text);
        continue;
      }
      const result = await runProjectTool(prompt.toolDirectory,call,signal);
      messages.push(result);
      if (!result.isError) {
        accessed.add(String(call.arguments.path));
        for (const part of result.content) if (part.type === 'text') projectContext.push(part.text);
      }
    }
    if (session?.redirection) {
      messages.push(userMessage(session.redirection));
      const step = {instruction:session.redirection};
      repairLog.push(step);
      session.report(step);
      delete session.redirection;
    }
  }
}
