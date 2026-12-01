import { stream as responses } from '@earendil-works/pi-ai/api/openai-responses';
import { stream as completions } from '@earendil-works/pi-ai/api/openai-completions';
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';
import { z } from 'zod';
import type { Message, Model, Tool } from '@earendil-works/pi-ai';
import type { AiTurn, LogCitation, OperationStep, ReasoningEffort, WebSearchRecord } from '../contracts/ai';
import { projectFragments, runWebSearch, webSearchTool, type SearchConnection } from './ai-web-search';
import { repairTools, runApprovedTool, runCommandTool, type CommandSession } from './ai-repair-tools';
import { commandOutputTools } from './ai-command-output';
import { blockOutputTools, runBlockOutputTool } from './ai-block-output';
import { projectTools, remoteProjectTools, runProjectTool } from './ai-project-tools';
import { developmentTool, inspectDevelopmentTools } from './ai-development-tools';
import { detectAgentTools } from './terminal-agent-tools';
import { installedUtilityTools, runUtilityTool } from './ai-utility-tools';
import {historyTool,serviceStateTool,searchRuntimeHistory,systemLogCommand,systemLogTool} from './ai-runtime-history';
import { observeHost, observeHostTool, observationSource } from './ai-host-observation';
import { net } from 'electron';

const paneProcessTool:Tool={
  name:'list_pane_processes',description:'读取当前对话绑定的终端窗格中 shell 和子孙进程的 PID 与程序名，包括当前仍挂在 shell 下的前后台任务。对归属问题只能确认当前父子关系。已脱离 shell 的进程不会出现在树里，仅凭缺席无法确定它最初由谁启动。',
  parameters:{type:'object',properties:{},additionalProperties:false},
};
const paneJobsTool:Tool={
  name:'list_pane_jobs',description:'在当前交互式 zsh 原窗格（包括 SSH）读取 builtin jobs -l，返回后台或暂停作业的编号、PID 和状态。只读。',
  parameters:{type:'object',properties:{},additionalProperties:false},
};
const askUserTool:Tool = {
  name:'ask_user', description:'需要用户在几个真实可行的方案中选择时，提出一个问题并等待回复。选项是简短、可独立理解的答案。回答只明确意图，运行命令或修改文件仍需单独授权。',
  parameters:{type:'object',properties:{question:{type:'string'},options:{type:'array',minItems:2,maxItems:6,items:{type:'string'}}},
    required:['question','options'],additionalProperties:false},
};
const clarificationSchema = z.object({question:z.string().trim().min(1),options:z.array(z.string().trim().min(1)).min(2).max(6)});

// This settings probe has no workspace, terminal input, tools or project instructions.
const sample = '请用中文简述这段示例日志的原因，并给出一个检查步骤。\n$ npm run build\nsrc/app.ts(4,7): error TS2322: Type \'string\' is not assignable to type \'number\'.\nExit code: 2';

export async function streamGeneration(id: string, baseUrl: string, chat: boolean, key: string | undefined,
  signal: AbortSignal, onText: (text: string) => void, prompt: {text: string; systemPrompt?: string; contextWindow?: number; history?: AiTurn[]; nextQuestion?: string; toolDirectory?: string; projectContext?: string[]; blockLines?:string[];logSnapshot?:{label:string;line:number;previewCount?:number}} = {text: sample}, effort?: ReasoningEffort, search?: SearchConnection, session?: CommandSession, remote?:import('./terminal-remote-shell').RemoteShell) {
  const model: Omit<Model<'openai-responses'>, 'api' | 'compat'> = {
    id, name: id, provider: chat ? 'openai' : 'custom', baseUrl, input: ['text'], reasoning: false,
    contextWindow: prompt.contextWindow ?? 4096, maxTokens: 512, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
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
  const options = { onPayload, fetch, apiKey: key || 'unused', signal, maxRetries: 0, maxTokens: prompt.toolDirectory || prompt.logSnapshot ? undefined : 512, cacheRetention: 'none' as const };
  const accessed = new Set<string>();
  const searches: WebSearchRecord[] = [];
  const blockReads:string[] = [];
  const repairLog: OperationStep[] = [];
  const observed=new Set<number>();
  const snapshot=prompt.logSnapshot;
  if(snapshot) {
    observed.add(snapshot.line);
    for(let n=1;n<=(snapshot.previewCount ?? 0);n++)observed.add(n);
  }
  let answerText='';
  function logCitations():LogCitation[] {
    const lines=prompt.blockLines!;
    const cited=new Set([...answerText.matchAll(/\]\(#log-L(\d+)\)/g)].map(match=>Number(match[1])));
    if(!snapshot?.previewCount && ![...cited].some(n=>observed.has(n))) cited.add(snapshot!.line);
    return [...cited].filter(n=>observed.has(n)).map(line=>{
      const start=Math.max(1,line-2);
      return {command:snapshot!.label,runId:0,line,snapshot:{start,lines:lines.slice(start-1,line+2)}};
    });
  }
  const evidence = (extraText='') => ({accessedPaths:[...accessed],projectFragments:projectFragments(answerText+'\n'+extraText,projectContext), searches, repairLog, blockReads, citations:snapshot ? logCitations() : session && [...session.outputs.citations.values()]});
  const approvalTools = session ? [...(!remote || session.general ? [runCommandTool] : []), ...repairTools.filter(tool=>session.originalCommand!==undefined || (session.general && tool.name==='edit_lines'))] : [];
  const utilities = prompt.toolDirectory && (remote || process.platform==='darwin')
    ? installedUtilityTools(await detectAgentTools(remote).catch(()=>[])) : [];
  const availableProjectTools = remote ? remoteProjectTools : projectTools;
  const baseTools = snapshot ? blockOutputTools : prompt.toolDirectory ? [...availableProjectTools, developmentTool, ...(session?.historyReaders?[historyTool,systemLogTool]:[]), ...(session?.historyReaders?.state?[serviceStateTool]:[]), ...(session?.hostReadings?[observeHostTool]:[]), ...utilities.map(entry=>entry.tool), ...(session?.readPane ? [paneProcessTool] : []), ...(session?.readJobs ? [paneJobsTool] : []), askUserTool, ...(prompt.blockLines?.length ? blockOutputTools : []), ...(search ? [webSearchTool] : []), ...approvalTools] : undefined;
  const projectContext = [...(prompt.projectContext ?? []), ...(prompt.history ?? []).flatMap(turn=>turn.projectFragments ?? [])];
  const searchPaths = new Set((prompt.history ?? []).flatMap(turn => turn.accessedPaths ?? []));
  while (true) {
    signal.throwIfAborted();
    const canReadRuns = session?.outputs.hasRuns();
    const tools = baseTools && canReadRuns ? [...baseTools,...commandOutputTools] : baseTools;
    const context = normalizeContext({systemPrompt:prompt.systemPrompt, messages, tools});
    let finished: Extract<Message, {role:'assistant'}> | undefined;
    const stream = chat ? responses({ ...model, api: 'openai-responses' }, context, options)
      : completions({ ...model, api: 'openai-completions', compat: { supportsUsageInStreaming: false, supportsStore: false } }, context, options);
    let hasText = false;
    // Remote repair models may narrate a proposed write as completed in the tool-call message.
    const reviewRemoteStep = !!remote && approvalTools.length > 0;
    let pendingText = '';
    for await (const event of stream) {
      signal.throwIfAborted();
      if (event.type === 'error') {
        if (httpStatus === 401 || httpStatus === 403) throw new Error('服务拒绝生成请求，请检查凭据和模型权限。');
        if (httpStatus === 400 && effort) throw new Error('服务拒绝了生成参数，可改用默认思考强度或其他模型后重试。');
        throw new Error(httpStatus && httpStatus >= 400 ? '生成请求失败，HTTP ' + httpStatus : '未收到完整回答，请检查网络和模型的流式生成支持。');
      }
      if (event.type === 'done') finished = event.message;
      if (event.type === 'text_delta' && event.delta) {
        hasText = true;
        answerText+=event.delta;
        if (reviewRemoteStep) pendingText += event.delta;
        else onText(event.delta);
      }
    }
    if (finished?.stopReason === 'length') {
      if (pendingText) onText(pendingText);
      throw new Error('模型服务已达到输出上限，已保留收到的内容。');
    }
    const requests = finished?.content.filter(block => block.type === 'toolCall') ?? [];
    if (!requests.length) {
      if (!hasText) throw new Error('模型未返回文本，请选择支持文本生成的模型。');
      if (pendingText) onText(pendingText);
      return evidence();
    }
    if ((!prompt.toolDirectory && !snapshot) || !finished || finished.stopReason !== 'toolUse') throw new Error('模型返回了不完整或未启用的工具调用。');
    if(snapshot) {
      messages.push(finished);
      for(const call of requests) {
        if(blockOutputTools.some(tool=>tool.name===call.name)) {
          messages.push(runBlockOutputTool(prompt.blockLines!,call,blockReads,line=>observed.add(line)));
        } else {
          messages.push({role:'toolResult',toolCallId:call.id,toolName:call.name,timestamp:Date.now(),isError:true,content:[{type:'text',text:'只能查询选中的日志快照。'}]});
        }
      }
      continue;
    }
    if(!prompt.toolDirectory) throw new Error('当前请求没有关联工作目录。');
    const question = requests.find(call => call.name === askUserTool.name);
    if (question) {
      const clarification = clarificationSchema.safeParse(question.arguments);
      if (requests.length === 1 && clarification.success && new Set(clarification.data.options).size === clarification.data.options.length) {
        if (pendingText) onText(pendingText);
        return {...evidence([clarification.data.question,...clarification.data.options].join('\n')),clarification:clarification.data};
      }
      messages.push(finished);
      for (const call of requests) messages.push({role:'toolResult',toolCallId:call.id,toolName:call.name,timestamp:Date.now(),isError:true,
        content:[{type:'text',text:'请单独调用 ask_user，提供一个问题和 2–6 个不同的非空选项。其他步骤尚未执行。'}]});
      continue;
    }
    messages.push(finished);
    for (const call of requests) {
      signal.throwIfAborted();
      if (session?.redirection) {
        messages.push({role:'toolResult',toolCallId:call.id,toolName:call.name,timestamp:Date.now(),isError:true,
          content:[{type:'text',text:'用户已要求换个做法，跳过原方案的后续步骤。'}]});
        continue;
      }
      const host=remote?.label ?? '本机 Mac';
      if(session?.historyReaders && (call.name===historyTool.name || call.name===serviceStateTool.name && session.historyReaders.state)) {
        try {
          const historical=call.name===historyTool.name;
          const {rows,...range}=historical
            ? await searchRuntimeHistory(call.arguments,prompt.toolDirectory,session.historyReaders,session.outputs,signal,remote?.historyId)
            : {rows:await session.historyReaders.state!(prompt.toolDirectory)};
          signal.throwIfAborted();
          const evidence=rows.map(row=>{
            const id=session.outputs.citations.size+1;
            const key='#event-'+id;
            session.outputs.citations.set(key,{runId:-id,line:row.line,command:row.title,event:{...row,host}});
            return {...row,at:new Date(row.at).toISOString(),reference:key};
          });
          const text=JSON.stringify({host,directory:prompt.toolDirectory,...range,records:evidence});
          messages.push({role:'toolResult',toolCallId:call.id,toolName:call.name,timestamp:Date.now(),isError:false,content:[{type:'text',text}]});
          projectContext.push(text);
        } catch(error) {
          signal.throwIfAborted();
          messages.push({role:'toolResult',toolCallId:call.id,toolName:call.name,timestamp:Date.now(),isError:true,content:[{type:'text',text:error instanceof Error?error.message:'运行记录不可用'}]});
        }
        continue;
      }
      if (call.name===observeHostTool.name && session?.hostReadings) {
        try {
          const sample=await observeHost(session.hostReadings,call.arguments,host,signal);
          signal.throwIfAborted();
          const text=JSON.stringify(sample);
          const step={summary:host+' · '+sample.source,output:JSON.stringify(sample,null,2)};
          repairLog.push(step); session.report(step);
          projectContext.push(text);
          messages.push({role:'toolResult',toolCallId:call.id,toolName:call.name,timestamp:Date.now(),isError:false,content:[{type:'text',text}]});
        } catch {
          signal.throwIfAborted();
          messages.push({role:'toolResult',toolCallId:call.id,toolName:call.name,timestamp:Date.now(),isError:true,content:[{type:'text',text:host+' 主机采样失败，请核对查询参数和连接。'}]});
        }
        continue;
      }
      const readJobs = call.name === paneJobsTool.name && session?.readJobs;
      const readProcesses = call.name === paneProcessTool.name ? session?.readPane : undefined;
      if (readJobs || readProcesses) {
        try {
          let text:string;
          if (readJobs) {
            const output = await readJobs(signal);
            const step = {summary:'原窗格 · jobs -l',output:output || '没有后台作业'};
            repairLog.push(step);
            session.report(step);
            text = JSON.stringify({...observationSource(host,'pane','zsh 作业表'),command:'builtin jobs -l',output});
          } else {
            const tree=await readProcesses!(signal);
            text = JSON.stringify({...observationSource(host,'pane','原 shell 进程树'),...tree});
          }
          projectContext.push(text);
          messages.push({role:'toolResult',toolCallId:call.id,toolName:call.name,timestamp:Date.now(),isError:false,content:[{type:'text',text}]});
        } catch {
          signal.throwIfAborted();
          messages.push({role:'toolResult',toolCallId:call.id,toolName:call.name,timestamp:Date.now(),isError:true,content:[{type:'text',text:readJobs ? '原窗格的 zsh 当前无法应答，作业状态未知。可调用 list_pane_processes 核实仍在运行的程序。' : '无法获取原窗格进程，请说明此限制。'}]});
        }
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
        messages.push(await runWebSearch(search, call, signal, searches, projectContext, searchPaths));
        continue;
      }
      const systemLog=call.name===systemLogTool.name && session?.historyReaders;
      if (session && (systemLog || approvalTools.some(tool => tool.name === call.name))) {
        let query;
        try { if(systemLog) query=systemLogCommand(call.arguments); }
        catch { messages.push({role:'toolResult',toolName:call.name,toolCallId:call.id,timestamp:Date.now(),isError:true,content:[{type:'text',text:'请指定有效日志来源、进程或单元名称及时间范围。'}]});continue; }
        const operation=query?{...call,name:'run_command',arguments:{command:query.command}}:call;
        const result = await runApprovedTool(prompt.toolDirectory,session,operation,signal,step => {
          repairLog.push(step); session.report(step);
        },query?.scope);
        result.toolName=call.name;
        if (remote && session.declined === true) {
          for (const part of result.content) if (part.type === 'text') onText(part.text);
          return evidence();
        }
        messages.push(result);
        for (const part of result.content) if (part.type === 'text') projectContext.push(part.text);
        continue;
      }
      const utility=utilities.find(entry=>entry.tool.name===call.name);
      const result = call.name===developmentTool.name ? await inspectDevelopmentTools(prompt.toolDirectory,call,signal,remote)
        : utility ? await runUtilityTool(prompt.toolDirectory,call,utility.item,signal,remote)
        : remote ? await remote.projectTool(prompt.toolDirectory,call,signal) : await runProjectTool(prompt.toolDirectory,call,signal);
      messages.push(result);
      if (!result.isError) {
        if (typeof call.arguments.path==='string') {
          accessed.add(call.arguments.path);
          searchPaths.add(call.arguments.path);
        }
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
