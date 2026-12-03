import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, link, lstat, open, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { databaseProjectRules } from './database-project-rules';
import { projectAgentServerName, type ProjectAgentConnection, type ProjectAgentPreview, type SharedApiSource } from '../contracts/project-agent';

export interface ProjectAgentFileContext {
  directory: string;
  projectId: string;
  projectName: string;
  includeDatabase: boolean;
  documents?: boolean;
  manageApis?: boolean;
  sharedSources?: SharedApiSource[];
  connections?: ProjectAgentConnection[];
}

const start = '<!-- reipanel:project-agent:start -->';
const end = '<!-- reipanel:project-agent:end -->';
const stale = '目录、文件或项目配置已变更，请刷新差异并再次确认。';
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

function agentBlock(context: ProjectAgentFileContext, eol: string) {
  const server = projectAgentServerName(context.projectId);
  if(context.documents===false && context.manageApis===false && !context.includeDatabase)
    return [start,'## ReiPanel 项目协作','','本项目的 MCP 服务均已关闭。',end].join(eol);
  const lines = [
    start,
    '## ReiPanel 项目协作',
    '',
    '当前项目 ' + JSON.stringify(context.projectName) + '，项目 ID 为 ' + context.projectId + '。使用共享 MCP rei-project，调用工具时传入上述 projectId。旧版单项目连接 ' + server + ' 沿用原调用参数。',
    '',
    ...(context.documents===false?[]:[
    context.manageApis === false ? '1. 本项目只维护文档。用 search_documents 和 get_document 查阅本项目资料。' : '1. 开发前用 search_documents、search_project_apis 查当前模块、路由和关键词。通过 get_document、get_project_api 阅读现行设计、接口约束和已知问题。',
    '2. 双写项目资料。仓库已有 ai-wiki、aiwiki、doc 或 docs 约定时，先按原有目录、命名和模板创建或更新 Markdown，按仓库约定同步维护 INDEX.md，再把同一主题的完整内容写入工作台。没有现成目录约定时可直接使用工作台。',
    '对仓库文档用相对仓库根的 sourcePath 调用 get_document 和 save_document，沿用同一文档 ID，更新前读取最新版本。发现工作台有独立修改时先核对并合并两侧内容。交付时同时给出仓库路径和工作台文档 ID，一侧失败就列出待补写的一侧。',
    '3. 确定新需求、设计或图例后，用 save_document 按类别和模块记入项目文档，同一主题沿用文档 ID 和最新版本。Mermaid 图保留源码。PNG/JPEG 用 attach_document_image 上传，把返回的 Markdown 写入文档，用 get_document_image 查看图像。',
    context.manageApis === false ? '4. 在本项目文档记录联调问题及验证方式，交付时列出已写入的本项目文档 ID。' : '4. 新增接口或改变对外行为时，用 save_project_api 维护对应业务目录下的接口定义、用途、参数及兼容性约束。每次独立的接口变更或修复都新建一篇变更记录。同一次改动的重试或补充复用原文档，把它关联到所有受影响的接口，更新关联时保留已有记录。',
    ...(context.manageApis === false ? [] : ['5. 修复缺陷后记录现象、原因、修复和验证方式，并绑定相关接口。交付时列出已成功写入的文档与接口 ID。遇到版本冲突，重读后合并。MCP 不可用时说明待同步内容。']),
    ]),
  ];
  if(context.documents===false && context.manageApis!==false)
    lines.push('用 search_project_apis 和 get_project_api 查阅接口定义、关联记录与修复注意事项。新增或变更接口时用 save_project_api 保存到对应的业务目录。');
  if ((context.documents!==false || context.manageApis!==false) && context.sharedSources?.length) {
    lines.push('', '### 只读共享接口', '',
      '以下项目授权本仓库读取接口及其关联资料。开发前用 list_shared_api_sources 确认实时授权。');
    for (const source of context.sharedSources) {
      lines.push('- ' + JSON.stringify({sourceProjectId:source.projectId, name:source.name, folders:source.folders ?? '全部接口'}));
    }
    lines.push('用 search_shared_apis 查找接口，get_shared_api 查用途和约束。用 get_shared_api_document 阅读接口关联的完整变更或修复记录，图例用 get_shared_api_image。共享方维护接口变更，数据库访问须另行授权。', context.documents===false ? '联调记录写回本仓库。' : '联调记录写回本仓库及本项目文档。');
  }
  if (context.includeDatabase) {
    lines.push('', ...databaseProjectRules('rei-project').trimEnd().split('\n'), '',
      '调用 rei-project 的 list_connections，按项目过滤 ' + JSON.stringify({ projectId: context.projectId }) + '。');
    if (context.connections?.length) {
      lines.push('本仓库可申请的目标如下，每项列出连接名、数据库名和连接 ID。', '');
      for (const connection of context.connections) {
        lines.push('- ' + JSON.stringify({name: connection.name, database: connection.database, connectionId: connection.id}));
      }
      lines.push('', '从清单中选择与任务或已有脚本明确指定的环境、库名相符的一项，与实时结果核对项目 ID、连接 ID、名称和库名。目标不可用时说明原因并停止该次申请。');
    } else {
      lines.push('按任务或已有脚本明确指定的环境、库名，在当前项目的实时结果中选择连接。');
    }
    lines.push('唯一匹配即可直接申请。环境不明或多个连接都匹配时先询问用户。切换环境时为目标连接单独申请，每次 request_access 都传入对应的 connectionId 和用途。',
      '运行仓库脚本时，用获批的任务 ID 调用 request_script_run，由工作台注入对应的 DATABASE_URL。');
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
  const {preview} = await readSnapshot(context);
  const begin = preview.before.indexOf(start);
  const block = preview.before.slice(begin, preview.before.indexOf(end, begin));
  if (begin < 0 || !block.includes('项目 ID 为 ' + context.projectId + '。') || !block.includes('## 业务数据库访问')) return preview;
  const ids = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line.startsWith('- {"name":')) continue;
    try {
      const route = JSON.parse(line.slice(2));
      if (typeof route.connectionId === 'string') ids.push(route.connectionId);
    } catch { /* Keep an edited list in explicit-selection mode for review. */ }
  }
  const legacy = block.match(/核对返回的项目 ID 和连接 ID ([a-f0-9-]{36}) 后再申请/);
  if (legacy) ids.push(legacy[1]!);
  const explicit = ids.length > 0 || block.includes('本仓库可申请的目标如下');
  return {...preview, savedOptions:{ includeDatabase:true, connectionIds:explicit ? ids : undefined }};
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
