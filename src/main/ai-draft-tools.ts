import path from 'node:path';
import { open, opendir, realpath, stat } from 'node:fs/promises';
import type { Tool, ToolCall, ToolResultMessage } from '@earendil-works/pi-ai';

const parameters = {type:'object', properties:{path:{type:'string', description:'相对当前工作目录的路径。'}}, required:['path'], additionalProperties:false};
export const draftTools: Tool[] = [
  {name:'list_directory', description:'列出项目目录的直接子项，使用 . 查看当前目录。', parameters},
  {name:'read_file', description:'读取项目文本文件，例如 README、package.json 或构建脚本。', parameters},
];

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

export async function runDraftTool(root: string, call: ToolCall): Promise<ToolResultMessage> {
  const result = {role:'toolResult' as const, toolCallId:call.id, toolName:call.name, timestamp:Date.now()};
  try {
    const arg = call.arguments.path;
    if (!draftTools.some(tool => tool.name === call.name) || typeof arg !== 'string' || !arg || path.isAbsolute(arg))
      throw new Error('工具或相对路径无效。');
    const file = path.resolve(root,arg);
    if (!inside(root,file)) throw new Error('路径超出当前信任目录。');
    const canonical = await realpath(file);
    if (!inside(root,canonical)) throw new Error('路径超出当前信任目录。');
    const text = await projectText(call.name,canonical);
    return {...result,isError:false,content:[{type:'text',text}]};
  } catch (error) {
    return {...result,isError:true,content:[{type:'text',text:error instanceof Error ? error.message : '读取失败。'}]};
  }
}
