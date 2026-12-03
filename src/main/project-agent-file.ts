import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, link, lstat, open, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { databaseProjectRules } from './database-project-rules';
import { projectAgentServerName, type ProjectAgentConnection, type ProjectAgentPreview } from '../contracts/project-agent';

export interface ProjectAgentFileContext {
  directory: string;
  projectId: string;
  projectName: string;
  includeDatabase: boolean;
  connection?: ProjectAgentConnection;
}

const start = '<!-- reipanel:project-agent:start -->';
const end = '<!-- reipanel:project-agent:end -->';
const stale = '目录、文件或项目配置已变更，请刷新差异并再次确认。';
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

function agentBlock(context: ProjectAgentFileContext, eol: string) {
  const server = projectAgentServerName(context.projectId);
  const lines = [
    start,
    '## ReiPanel 项目协作',
    '',
    '当前项目 ' + JSON.stringify(context.projectName) + '，项目 ID 为 ' + context.projectId + '。使用已配置的项目 MCP ' + server + '。',
    '',
    '1. 开发前用 search_documents、search_project_apis 查当前模块、路由和关键词。通过 get_document、get_project_api 阅读现行设计、接口约束和已知问题。',
    '2. 确定新需求、设计或图例后，用 save_document 按类别和模块记入项目文档，同一主题沿用文档 ID 和最新版本。Mermaid 图保留源码。PNG/JPEG 用 attach_document_image 上传，把返回的 Markdown 写入文档，用 get_document_image 查看图像。',
    '3. 新增接口或改变对外行为时，用 save_project_api 维护对应业务目录下的接口定义、用途、参数及兼容性约束。每次独立的接口变更或修复都新建一篇变更记录。同一次改动的重试或补充复用原文档，把它关联到所有受影响的接口，更新关联时保留已有记录。',
    '4. 修复缺陷后记录现象、原因、修复和验证方式，并绑定相关接口。交付时列出已成功写入的文档与接口 ID。遇到版本冲突，重读后合并。MCP 不可用时说明待同步内容。',
  ];
  if (context.includeDatabase) {
    lines.push('', ...databaseProjectRules.trimEnd().split('\n'), '',
      '需要数据库证据时，通过已配置的 rei-database 调用 list_connections，参数使用 ' +
      JSON.stringify({ projectId: context.projectId, ...(context.connection && { name: context.connection.name }) }) + '。');
    lines.push(context.connection
      ? '使用当前项目的连接 ' + JSON.stringify(context.connection.name) + '，核对返回的项目 ID 和连接 ID ' + context.connection.id + ' 后再申请。该连接不可用时，请用户确认目标。'
      : '核对返回的项目 ID。多个连接符合时请用户选择，未找到时在工作台检查此项目的连接共享设置。');
    lines.push('申请时向 request_access 传入选定的 connectionId、用途及所需范围。');
  }
  return [...lines, end].join(eol);
}

function mergeInstructions(before: string, context: ProjectAgentFileContext) {
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const block = agentBlock(context, eol);
  const bom = before.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = before.slice(bom.length);
  const starts = [...text.matchAll(/^<!-- reipanel:project-agent:start -->(?=\r?$)/gm)];
  const ends = [...text.matchAll(/^<!-- reipanel:project-agent:end -->(?=\r?$)/gm)];
  if (!starts.length && !ends.length) {
    const gap = !text || text.endsWith(eol + eol) ? '' : text.endsWith(eol) ? eol : eol + eol;
    return before + gap + block + eol;
  }
  if (starts.length !== 1 || ends.length !== 1 || starts[0]!.index! >= ends[0]!.index!) {
    throw new Error('AGENTS.md 的 ReiPanel 区块标记不完整或重复，请核对文件后刷新差异。');
  }
  return bom + text.slice(0, starts[0]!.index) + block + text.slice(ends[0]!.index! + end.length);
}

async function readSnapshot(context: ProjectAgentFileContext) {
  const directory = await realpath(context.directory);
  const filePath = path.join(directory, 'AGENTS.md');
  let before = '', mode = 0o644, exists = false;
  try {
    if (!(await lstat(filePath)).isFile()) throw new Error('AGENTS.md 必须为项目目录中的普通文件，请检查符号链接或目录。');
    const handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error('AGENTS.md 不是普通文件。');
      const bytes = await handle.readFile();
      try { before = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
      catch { throw new Error('AGENTS.md 需要使用 UTF-8 编码。'); }
      if (before.includes('\0')) throw new Error('AGENTS.md 含有二进制内容，请检查原文件。');
      exists = true;
      mode = stat.mode & 0o777;
    } finally { await handle.close(); }
  } catch (e) {
    if (!isMissing(e)) throw e;
  }
  const after = mergeInstructions(before, context);
  const hash = createHash('sha256').update(JSON.stringify([filePath, exists, before, after])).digest('hex');
  return { preview: { filePath, before, after, exists, hash }, mode };
}

export async function previewProjectAgentFile(context: ProjectAgentFileContext): Promise<ProjectAgentPreview> {
  return (await readSnapshot(context)).preview;
}

const writing = new Set<string>();

export async function applyProjectAgentFile(context: ProjectAgentFileContext, previewHash: string): Promise<void> {
  const { preview, mode } = await readSnapshot(context);
  const { filePath, after, before, exists } = preview;
  if (preview.hash !== previewHash || writing.has(filePath)) throw new Error(stale);
  if (before === after) return;
  writing.add(filePath);
  const temporary = path.join(path.dirname(filePath), '.reipanel-agents-' + randomUUID());
  try {
    if (exists) await access(filePath, constants.W_OK);
    await writeFile(temporary, after, { flag: 'wx', mode: exists ? mode : 0o666 });
    if (exists) await chmod(temporary, mode);
    if ((await readSnapshot(context)).preview.hash !== previewHash) throw new Error(stale);
    if (exists) await rename(temporary, filePath);
    else {
      try { await link(temporary, filePath); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(stale); throw e; }
    }
  } finally {
    writing.delete(filePath);
    await unlink(temporary).catch(error => { if (!isMissing(error)) throw error; });
  }
}
