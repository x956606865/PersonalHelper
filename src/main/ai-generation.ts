import { stream as responses } from '@earendil-works/pi-ai/api/openai-responses';
import { stream as completions } from '@earendil-works/pi-ai/api/openai-completions';
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';
import type { Message, Model } from '@earendil-works/pi-ai';
import type { AiTurn, ReasoningEffort } from '../contracts/ai';
import { net } from 'electron';

// This settings probe has no workspace, terminal input, tools or project instructions.
const sample = '请用中文简述这段示例日志的原因，并给出一个检查步骤。\n$ npm run build\nsrc/app.ts(4,7): error TS2322: Type \'string\' is not assignable to type \'number\'.\nExit code: 2';

export async function streamGeneration(id: string, baseUrl: string, chat: boolean, key: string | undefined,
  signal: AbortSignal, onText: (text: string) => void, prompt: {text: string; systemPrompt?: string; history?: AiTurn[]; nextQuestion?: string} = {text: sample}, effort?: ReasoningEffort) {
  const model: Omit<Model<'openai-responses'>, 'api' | 'compat'> = {
    id, name: id, provider: chat ? 'openai' : 'custom', baseUrl, input: ['text'], reasoning: false,
    contextWindow: 4096, maxTokens: 512, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const userMessage = (content: string): Message => ({ role: 'user', content, timestamp: Date.now() });
  const messages: Message[] = [userMessage(prompt.text)];
  for (const [index, turn] of (prompt.history ?? []).entries()) {
    if (index > 0) messages.push(userMessage(turn.question));
    // Pi requires usage metadata even for replayed, text-only assistant messages.
    messages.push({ role: 'assistant', api: chat ? 'openai-responses' : 'openai-completions',
      provider: model.provider, model: id, content: [{type:'text', text:turn.answer}],
      timestamp: Date.now(), stopReason: 'stop', usage: {input:0, output:0, cacheRead:0, cacheWrite:0, totalTokens:0,
        cost:{...model.cost, total:0}} });
  }
  if (prompt.nextQuestion) messages.push(userMessage(prompt.nextQuestion));
  const context = normalizeContext({ systemPrompt: prompt.systemPrompt, messages });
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
  const options = { onPayload, fetch, apiKey: key || 'unused', signal, maxRetries: 0, maxTokens: prompt.systemPrompt ? 1600 : 512, cacheRetention: 'none' as const };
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
    if (event.type === 'text_delta' && event.delta) { hasText = true; onText(event.delta); }
  }
  if (!hasText) throw new Error('模型未返回文本，请选择支持文本生成的模型。');
}
