import { useEffect, useRef } from 'react';
import type { AiAction } from '../../contracts/ai';
import { api } from '../lib/bridge';

type GenerationAction = Exclude<Extract<AiAction, {requestId: string}>, {kind: 'cancelSample' | 'cancelGeneration'}>;
type WithoutId<T> = T extends GenerationAction ? Omit<T, 'requestId'> : never;
export type ChatRequest = WithoutId<GenerationAction>;

// A mounted consumer owns its active request, its deltas and its cancellation.
export function useChatGeneration() {
  const active = useRef<{id: string; unsubscribe: () => void}>(undefined);
  function stop() {
    if (active.current) void api.ai.request({kind:'cancelGeneration', requestId:active.current.id}).catch(() => {});
  }
  useEffect(() => () => {
    stop();
    active.current?.unsubscribe();
    active.current = undefined;
  }, []);

  async function generate(action: ChatRequest, receive: (text: string) => void) {
    if (active.current) throw new Error('正在生成回答。');
    const id = crypto.randomUUID();
    const unsubscribe = api.ai.onText(delta => { if (delta.requestId === id) receive(delta.text); });
    active.current = {id, unsubscribe};
    try {
      const reply = await api.ai.request({...action, requestId:id});
      if (active.current?.id !== id) throw new DOMException('对话已关闭', 'AbortError');
      return reply;
    } finally {
      if (active.current?.id === id) {
        unsubscribe();
        active.current = undefined;
      }
    }
  }
  return {generate, stop};
}
