import { useState } from 'react';
import type { AiTurn, ReasoningEffort } from '../../contracts/ai';
import { useChatGeneration, type ChatRequest } from './use-chat-generation';

export interface ChatTurn extends AiTurn { complete: boolean; accessedPaths?: string[] }
export interface ChatSelection { service: string; model: string; effort: ReasoningEffort | '' }
export interface ChatConversation { turns: ChatTurn[]; selection?: ChatSelection }

// The caller owns the conversation, so reopening one item can restore its turns.
export function useChatConversation(conversation: ChatConversation) {
  const {generate} = useChatGeneration();
  const [streamingTurn, setStreamingTurn] = useState<ChatTurn>();
  async function respond(question: string, makeRequest: (history: AiTurn[]) => ChatRequest) {
    const history = conversation.turns.filter(turn => turn.complete).map(({question, answer}) => ({question, answer}));
    const action = makeRequest(history);
    const index = conversation.turns.length;
    let turn: ChatTurn = {question, answer:'', complete:false};
    conversation.turns.push(turn);
    setStreamingTurn(turn);
    try {
      const reply = await generate(action, text => {
        turn = {...turn, answer: turn.answer + text};
        conversation.turns[index] = turn;
        setStreamingTurn(turn);
      });
      turn = {...turn, complete:true, accessedPaths:reply.accessedPaths};
      conversation.turns[index] = turn;
      return {turn, reply};
    } finally {
      setStreamingTurn(undefined);
    }
  }
  return {respond, streamingTurn};
}
