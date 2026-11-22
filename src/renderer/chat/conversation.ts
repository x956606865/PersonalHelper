import { useState } from 'react';
import type { AiTurn, ReasoningEffort, WebSearchRecord } from '../../contracts/ai';
import { useChatGeneration, type ChatRequest } from './use-chat-generation';
import { chatErrorText } from './chat-models';

export interface ChatTurn extends AiTurn { complete: boolean; error?: string; accessedPaths?: string[]; searches?: WebSearchRecord[] }
export interface ChatSelection { service: string; model: string; effort: ReasoningEffort | '' }
export interface ChatConversation { turns: ChatTurn[]; selection?: ChatSelection }

// The caller owns the conversation, so reopening one item can restore its turns.
export function useChatConversation(conversation: ChatConversation) {
  const {generate, approval, answerApproval} = useChatGeneration();
  const [streamingTurn, setStreamingTurn] = useState<ChatTurn>();
  async function respond(question: string, makeRequest: (history: AiTurn[]) => ChatRequest) {
    const history = conversation.turns.filter(turn => turn.complete || (turn.error && turn.answer && turn.question !== question)).map(({question, answer}) => ({question, answer}));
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
      turn = {...turn, complete:true, accessedPaths:reply.accessedPaths, searches:reply.searches};
      conversation.turns[index] = turn;
      return true;
    } catch (error) {
      conversation.turns[index] = {...turn, error:chatErrorText(error)};
      return false;
    } finally {
      setStreamingTurn(undefined);
    }
  }
  return {respond, streamingTurn, approval, answerApproval};
}
