import { useState } from 'react';
import type { AiTurn, OperationStep, ReasoningEffort, WebSearchRecord } from '../../contracts/ai';
import { useChatGeneration, type ChatRequest } from './use-chat-generation';
import { chatErrorText } from './chat-models';

export interface ChatTurn extends AiTurn { complete: boolean; blockReads?:string[]; repairLog?: OperationStep[]; error?: string; accessedPaths?: string[]; searches?: WebSearchRecord[] }
export interface ChatSelection { service: string; model: string; effort: ReasoningEffort | '' }
export interface ChatConversation { id?:string; turns: ChatTurn[]; selection?: ChatSelection }

// The caller owns the conversation, so reopening one item can restore its turns.
export function useChatConversation(conversation: ChatConversation) {
  const {generate, approval, answerApproval, runningCommand} = useChatGeneration();
  const [streamingTurn, setStreamingTurn] = useState<ChatTurn>();
  async function respond(question: string, makeRequest: (history: AiTurn[]) => ChatRequest) {
    const history = conversation.turns.filter(turn => turn.complete || (turn.error && turn.answer && turn.question !== question)).map(({question, answer}) => ({question, answer}));
    const action = makeRequest(history);
    if (action.kind !== 'generateSample') action.conversationId = conversation.id ??= crypto.randomUUID();
    const index = conversation.turns.length;
    let turn: ChatTurn = {question, answer:'', complete:false};
    conversation.turns.push(turn);
    setStreamingTurn(turn);
    const update = (next: ChatTurn) => {
      turn = next;
      conversation.turns[index] = turn;
      setStreamingTurn(turn);
    };
    try {
      const reply = await generate(action, text => update({...turn,answer:turn.answer + text}),
        step => update({...turn,repairLog:[...(turn.repairLog ?? []),step]}));
      turn = {...turn, complete:true, blockReads:reply.blockReads, repairLog:reply.repairLog, accessedPaths:reply.accessedPaths, searches:reply.searches};
      conversation.turns[index] = turn;
      return true;
    } catch (error) {
      conversation.turns[index] = {...turn, error:chatErrorText(error)};
      return false;
    } finally {
      setStreamingTurn(undefined);
    }
  }
  return {respond, streamingTurn, approval, answerApproval, runningCommand};
}
