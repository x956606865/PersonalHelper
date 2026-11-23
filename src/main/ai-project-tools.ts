import { systemRipgrep } from './terminal-agent-tools';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { open, opendir, realpath, stat } from 'node:fs/promises';
import type { Tool, ToolCall, ToolResultMessage } from '@earendil-works/pi-ai';

const parameters = {type:'object', properties:{path:{type:'string', description:'相对当前工作目录的路径。'}}, required:['path'], additionalProperties:false};
export const projectTools: Tool[] = [
  {name:'list_directory', description:'列出项目目录的直接子项，使用 . 查看当前目录。', parameters},
  {name:'search_text', description:'在指定文件或目录中按正则搜索项目文本，返回相对路径、行号和匹配行。', parameters:{
    ...parameters, properties:{...parameters.properties, pattern:{type:'string', description:'要搜索的关键词或正则表达式。'}}, required:['path','pattern'],
  }},
  {name:'read_file', description:'读取项目文本文件，例如 README、package.json 或构建脚本。', parameters},
];

export const remoteProjectTools: Tool[] = projectTools.map(tool => tool.name === 'read_file' ? {
  ...tool, description:'读取远端项目文本。已知匹配行号时传入 line，返回该行前后各 8 行及源码行号。',
  parameters:{...parameters, properties:{...parameters.properties, line:{type:'integer',minimum:1,description:'要查看的源码行号，从 1 开始。'}}},
} : tool);

function inside(root: string, file: string) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function projectText(name: string, target: string) {
  if (name === 'list_directory') {
    const entries = [];
    for await (const entry of await opendir(target)) {
      entries.push(entry.name + (entry.isDirectory() ? '/' : ''));
      if (entries.length === 200) { entries.push('（最多列出 200 项）'); break; }
    }
    return entries.sort().join('\n');
  }
  if (!(await stat(target)).isFile()) throw new Error('需要普通文本文件。');
  const file = await open(target, 'r');
  try {
    const buffer = Buffer.alloc(16385);
    const {bytesRead} = await file.read(buffer);
    const bytes = buffer.subarray(0, Math.min(bytesRead, 16384));
    if (bytes.includes(0)) throw new Error('需要文本文件。');
    return bytes.toString('utf8') + (bytesRead > 16384 ? '\n（文件内容已截取）' : '');
  } finally { await file.close(); }
}

const run = promisify(execFile);
async function searchText(root: string, target: string, pattern: unknown, signal: AbortSignal) {
  if (typeof pattern !== 'string' || !pattern.trim()) throw new Error('需要搜索表达式。');
  const info = await stat(target);
  if (!info.isDirectory() && !info.isFile()) throw new Error('需要目录或普通文本文件。');
  const binary = await systemRipgrep() ?? path.join(__dirname, '../native/rg').replace(/app\.asar(?=[\/])/, 'app.asar.unpacked');
  const args = ['--no-config','--no-follow','--no-ignore-parent','--no-ignore-global','--color=never',
    '--line-number','--with-filename','--no-heading','--max-columns=300','--max-columns-preview',
    '-e',pattern,'--','./' + path.relative(root,target)];
  let stdout: string;
  let truncated = false;
  try {
    ({stdout} = await run(binary,args,{cwd:root,signal,timeout:10000,maxBuffer:65536}));
  } catch (e) {
    const error = e as Error & {code?: string | number; stdout?: string; stderr?: string};
    if (error.code === 1) return '未找到匹配。';
    if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error(error.stderr?.trim() || '项目搜索未完成。');
    stdout = error.stdout ?? '';
    truncated = true;
  }
  const lines = stdout.trimEnd().split('\n');
  return lines.slice(0,50).join('\n') + (truncated || lines.length > 50 ? '\n（结果已截取，请缩小范围）' : '');
}

export async function runProjectTool(root: string, call: ToolCall, signal: AbortSignal): Promise<ToolResultMessage> {
  const result = {role:'toolResult' as const, toolCallId:call.id, toolName:call.name, timestamp:Date.now()};
  try {
    const arg = call.arguments.path;
    if (!projectTools.some(tool => tool.name === call.name) || typeof arg !== 'string' || !arg || path.isAbsolute(arg))
      throw new Error('工具或相对路径无效。');
    const file = path.resolve(root,arg);
    if (!inside(root,file)) throw new Error('路径超出当前信任目录。');
    const canonical = await realpath(file);
    if (!inside(root,canonical)) throw new Error('路径超出当前信任目录。');
    const text = call.name === 'search_text' ? await searchText(root,canonical,call.arguments.pattern,signal) : await projectText(call.name,canonical);
    return {...result,isError:false,content:[{type:'text',text}]};
  } catch (error) {
    return {...result,isError:true,content:[{type:'text',text:error instanceof Error ? error.message : '读取失败。'}]};
  }
}
