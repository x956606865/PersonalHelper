import { useEffect, useRef, useState } from 'react';
import type { AiAction, ApprovalDecision, ToolApproval, OperationStep, RunningCommand } from '../../contracts/ai';
import { api } from '../lib/bridge';

type GenerationAction = Extract<AiAction, {kind:'generateSample' | 'draftCommand' | 'repairBlock' | 'askBlock' | 'askDockerLog' | 'askServiceJournal' | 'askPm2Log'}>;
type WithoutId<T> = T extends GenerationAction ? Omit<T, 'requestId'> : never;
export type ChatRequest = WithoutId<GenerationAction>;

// A mounted consumer owns its active request, its deltas and its cancellation.
export function useChatGeneration() {
  const active = useRef<{id: string; unsubscribe: () => void}>(undefined);
  const [approval, setApproval] = useState<ToolApproval>();
  const [runningCommand, setRunningCommand] = useState<RunningCommand>();
  async function answerApproval(decision: ApprovalDecision) {
    if (!approval) return;
    const {ticket} = approval;
    await api.ai.request(typeof decision === 'object'
      ? {kind:'redirectCommand',ticket,instruction:decision.instruction}
      : {kind:'answerToolApproval',ticket,allow:decision === 'allow'});
    setApproval(current => current?.ticket === ticket ? undefined : current);
  }
  function stop() {
    if (active.current) void api.ai.request({kind:'cancelGeneration', requestId:active.current.id}).catch(() => {});
  }
  useEffect(() => () => {
    stop();
    active.current?.unsubscribe();
    active.current = undefined;
  }, []);

  async function generate(action: ChatRequest, receive: (text: string) => void, onStep?: (step: OperationStep) => void) {
    if (active.current) throw new Error('正在生成回答。');
    const id = crypto.randomUUID();
    const unsubscribe = api.ai.onText(delta => {
      if (delta.requestId !== id) return;
      if ('approval' in delta) setApproval(delta.approval);
      else if ('approvalEnded' in delta) setApproval(current => current?.ticket === delta.approvalEnded ? undefined : current);
      else if ('runningCommand' in delta) setRunningCommand(delta.runningCommand ?? undefined);
      else if ('repairStep' in delta) onStep?.(delta.repairStep);
      else receive(delta.text);
    });
    active.current = {id, unsubscribe};
    try {
      const reply = await api.ai.request({...action, requestId:id});
      if (active.current?.id !== id) throw new DOMException('对话已关闭', 'AbortError');
      return reply;
    } finally {
      if (active.current?.id === id) {
        unsubscribe();
        active.current = undefined;
        setApproval(undefined);
        setRunningCommand(undefined);
      }
    }
  }
  return {generate, stop, approval, answerApproval, runningCommand};
}
