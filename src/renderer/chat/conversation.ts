import { useState } from 'react';
import type { AiTurn, SshRuleSource, Clarification, LogCitation, OperationStep, ReasoningEffort, WebSearchRecord } from '../../contracts/ai';
import { useChatGeneration, type ChatRequest } from './use-chat-generation';
import { chatErrorText } from './chat-models';

export interface ChatTurn extends AiTurn { clarification?:Clarification; complete: boolean; logScope?:{conversationId:string;cwd:string}; citations?:LogCitation[]; blockReads?:string[]; repairLog?: OperationStep[]; error?: string; searches?: WebSearchRecord[] }
export interface ChatSelection { service: string; model: string; effort: ReasoningEffort | '' }
export interface ChatConversation { observedPane?:string; sshRuleSource?:SshRuleSource; id?:string; turns: ChatTurn[]; selection?: ChatSelection }

// The caller owns the conversation, so reopening one item can restore its turns.
export function useChatConversation(conversation: ChatConversation) {
  const {generate, approval, answerApproval, runningCommand} = useChatGeneration();
  const [streamingTurn, setStreamingTurn] = useState<ChatTurn>();
  async function respond(question: string, makeRequest: (history: AiTurn[]) => ChatRequest) {
    const history = conversation.turns.flatMap(turn => {
      const corrections = (turn.repairLog ?? []).flatMap(step =>
        typeof step === 'object' && 'instruction' in step ? [step.instruction] : []);
      if (!corrections.length && !turn.complete && !(turn.error && turn.answer && turn.question !== question)) return [];
      // Keep the locations already inspected available when a short choice resumes the task.
      const inspected = turn.accessedPaths?.length ? '已查阅的项目路径：' + JSON.stringify(turn.accessedPaths) : undefined;
      const answer = turn.clarification
        ? [turn.answer,inspected,turn.clarification.question,...turn.clarification.options.map(option => '- ' + option)].filter(Boolean).join('\n')
        : turn.answer;
      return [{question:turn.question, answer, corrections, accessedPaths:turn.accessedPaths, projectFragments:turn.projectFragments}];
    });
    const action = makeRequest(history);
    if (action.kind !== 'generateSample') action.conversationId = conversation.id ??= crypto.randomUUID();
    const index = conversation.turns.length;
    let turn: ChatTurn = {question, answer:'', complete:false};
    if (action.kind === 'draftCommand' || action.kind === 'repairBlock') {
      turn.logScope = {conversationId:action.conversationId!,cwd:action.kind === 'draftCommand' ? action.cwd : action.block.cwd};
    }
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
      turn = {...turn, complete:true, clarification:reply.clarification, citations:reply.citations, blockReads:reply.blockReads, repairLog:reply.repairLog, accessedPaths:reply.accessedPaths, projectFragments:reply.projectFragments, searches:reply.searches};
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
