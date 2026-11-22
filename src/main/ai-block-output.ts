import type { Tool, ToolCall, ToolResultMessage } from '@earendil-works/pi-ai';
import { z } from 'zod';

const index = {type:'integer' as const, minimum:1};
export const blockOutputTools = [
  {name:'search_block_output', description:'在当前命令块保留的输出中按字面子串搜索，忽略大小写。只搜一个词或短语，返回命中行号和片段。可从 start_line 继续。',
    parameters:{type:'object',properties:{query:{type:'string'},start_line:index},required:['query'],additionalProperties:false}},
  {name:'read_block_lines', description:'按逻辑行号读取当前块的一段原文，start_line 和 end_line 均包含在内，一次返回最多 20 行。超长单行可用 column 指定起始列。',
    parameters:{type:'object',properties:{start_line:index,end_line:index,column:index},required:['start_line','end_line'],additionalProperties:false}},
] satisfies Tool[];

const positive = z.number().int().positive();
const searchArgs = z.object({query:z.string().min(1).max(256),start_line:positive.optional()}).strict();
const readArgs = z.object({start_line:positive,end_line:positive,column:positive.optional()}).strict();

function excerpt(text:string, start:number, width:number) {
  const end = start + width;
  return (start ? '…' : '') + text.slice(start,end) + (text.length > end ? '…（后续从第 ' + (end + 1) + ' 列读取）' : '');
}

export interface OutputLines {
  length:number;
  slice(start:number,end:number):string[];
  from(start:number):Iterable<string>;
}
type Lines = string[] | OutputLines;

export function blockPreview(lines:Lines, observe?:(line:number,text:string) => void) {
  if (!lines.length) return '（此块没有保留的输出）';
  const numbered = (line:string,i:number) => {
    const preview = line.length <= 320 ? line : line.slice(0,160) + '…（省略第 161–' + (line.length-160) + ' 列）…' + line.slice(-160);
    observe?.(i+1,preview);
    return (i+1) + ': ' + preview;
  };
  const edge = 8;
  const rows = lines.length <= 2 * edge ? lines.slice(0,lines.length).map(numbered) : [
    ...lines.slice(0,edge).map(numbered),
    '（省略第 ' + (edge+1) + '–' + (lines.length-edge) + ' 行，可搜索和按行读取）',
    ...lines.slice(lines.length-edge,lines.length).map((line,i) => numbered(line,lines.length-edge+i)),
  ];
  return '保留输出共 ' + lines.length + ' 行\n' + rows.join('\n');
}

function* arrayLines(lines:string[],start:number) {
  for (let i=start; i<lines.length; i++) yield lines[i]!;
}

export function runBlockOutputTool(lines:Lines,call:ToolCall,reads:string[],observe?:(line:number,text:string) => void): ToolResultMessage {
  let text:string;
  let isError = false;
  try {
    if (call.name === 'search_block_output' || call.name === 'search_command_output') {
      const args = searchArgs.safeParse(call.arguments);
      if (!args.success) throw Error('需要一个字面搜索词，起始行是从 1 开始的整数。');
      const needle = args.data.query.toLowerCase();
      const matches:string[] = [], numbers:number[] = [];
      let next = 0;
      const start = (args.data.start_line ?? 1)-1;
      let number = start;
      const remaining = Array.isArray(lines) ? arrayLines(lines,start) : lines.from(start);
      for (const line of remaining) {
        number++;
        const pos = line.toLowerCase().indexOf(needle);
        if (pos < 0) continue;
        if (numbers.length === 12) { next = number; break; }
        numbers.push(number);
        const snippet = excerpt(line,Math.max(0,pos-100),420);
        observe?.(number,snippet);
        matches.push(number + ': ' + snippet);
      }
      text = matches.join('\n') || '当前范围未找到匹配。';
      if (next) text += '\n更多命中，从第 ' + next + ' 行继续。';
      reads.push('搜索「' + args.data.query + '」 · ' + (numbers.length ? '第 ' + numbers.join('、') + ' 行' : '无匹配'));
    } else {
      const args = readArgs.safeParse(call.arguments);
      if (!args.success) throw Error('需要有效的起止行号。');
      const {start_line:start,end_line:end,column=1} = args.data;
      if (start > lines.length || end < start) throw Error('保留输出共 ' + lines.length + ' 行，每次可读取连续 1–20 行。');
      const last = Math.min(end,lines.length,start+19);
      text = lines.slice(start-1,last).map((line,i) => {
        const snippet = excerpt(line,column-1,640);
        observe?.(start+i,snippet);
        return (start+i) + ': ' + snippet;
      }).join('\n');
      if (last < Math.min(end,lines.length)) text += '\n本次只返回前 20 行，可从第 ' + (last+1) + ' 行继续。';
      reads.push('读取第 ' + start + '–' + last + ' 行');
    }
  } catch (e) {
    text = e instanceof Error ? e.message : '无法读取命令块。';
    isError = true;
  }
  return {role:'toolResult',toolCallId:call.id,toolName:call.name,timestamp:Date.now(),isError,content:[{type:'text',text}]};
}
