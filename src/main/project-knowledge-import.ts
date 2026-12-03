import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import { projectDocumentSchema, type DocumentCategory } from '../contracts/project-content';
import { isKnowledgeDirectory, isKnowledgeMarkdown, knowledgeImportEntriesSchema, knowledgeSourcePathSchema,
  type KnowledgeImportPreview, type KnowledgeImportResult, type KnowledgeImportRow } from '../contracts/project-knowledge-import';
import type { Result } from '../contracts/result';
import { NOTE_MAX_CODE_UNITS, markdownSchema } from '../contracts/task-notes';

type DocumentOperation = 'projectContent.getDocument' | 'projectContent.createDocument' | 'projectContent.updateDocument';
type Invoke = (operation: DocumentOperation, input: unknown) => Promise<Result<unknown>>;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const markdownHash = (text: string) => digest(text.replaceAll('\r\n', '\n'));
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export function knowledgeDocumentId(projectId: string, sourcePath: string) {
  const hash = digest(JSON.stringify([projectId, knowledgeSourcePathSchema.parse(sourcePath)]));
  // Existing document IDs use the UUID v4 layout. The project and relative path supply the stable bits.
  return [hash.slice(0, 8), hash.slice(8, 12), '4' + hash.slice(13, 16),
    ((parseInt(hash[16]!, 16) & 3) | 8).toString(16) + hash.slice(17, 20), hash.slice(20, 32)].join('-');
}

function titleFrom(markdown: string, source: string) {
  let fence = '';
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = '';
      continue;
    }
    const heading = !fence && /^ {0,3}#\s+(.+)/.exec(line)?.[1]?.replace(/\s+#+\s*$/, '').trim();
    if (heading) return [...heading].slice(0, 200).join('');
  }
  return [...path.posix.parse(source).name].slice(0, 200).join('').trim() || '未命名文档';
}

function categoryFrom(source: string, title: string): DocumentCategory {
  const value = source + ' ' + title;
  if (/\b(?:fix(?:es)?|bug(?:fix(?:es)?)?s?|incidents?)\b|修复|故障|复盘/i.test(value)) return 'bugfix';
  if (/api[-_ /]?changes?|接口变更/i.test(value)) return 'api_change';
  if (/\b(?:diagrams?|graphs?)\b|图例|流程图|时序图/i.test(value)) return 'diagram';
  if (/\b(?:specs?|requirements?|prd)\b|需求/i.test(value)) return 'requirement';
  if (/\b(?:designs?|arch(?:itecture)?|adr|plans?|features?)\b|设计|架构/i.test(value)) return 'design';
  return 'general';
}

async function readMarkdown(root: string, relative: string) {
  const file = path.join(root, knowledgeSourcePathSchema.parse(relative));
  if (await realpath(file) !== file) throw new Error('已跳过符号链接。');
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > NOTE_MAX_CODE_UNITS * 3 + 3) throw new Error('文件过大或不是普通文件。');
    const bytes = await handle.readFile();
    let markdown: string;
    try { markdown = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw new Error('文件需要使用 UTF-8 编码。'); }
    if (!markdownSchema.safeParse(markdown).success) throw new Error('正文过长或包含二进制内容。');
    return markdown;
  } finally { await handle.close(); }
}

async function* findMarkdown(directory: string, relative = ''): AsyncGenerator<string> {
  const entries = await readdir(path.join(directory, relative), { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
    const source = path.posix.join(relative, entry.name);
    if (entry.isDirectory() && (relative || isKnowledgeDirectory(entry.name))) yield* findMarkdown(directory, source);
    if (relative && entry.isFile() && isKnowledgeMarkdown(entry.name) && knowledgeSourcePathSchema.safeParse(source).success) yield source;
  }
}

export class ProjectKnowledgeImporter {
  private store?: Database.Database;
  constructor(private readonly file: string, private readonly invoke: Invoke) {}

  private baselines() {
    if (!this.store) {
      this.store = new Database(this.file);
      this.store.exec('CREATE TABLE IF NOT EXISTS imported_documents(id TEXT PRIMARY KEY, markdown_hash TEXT NOT NULL)');
    }
    return this.store;
  }

  private remember(id: string, hash: string) {
    this.baselines().prepare(`INSERT INTO imported_documents(id,markdown_hash) VALUES(?,?)
      ON CONFLICT(id) DO UPDATE SET markdown_hash=excluded.markdown_hash
      WHERE imported_documents.markdown_hash<>excluded.markdown_hash`).run(id, hash);
  }

  async recordMirror(projectId: string, directory: string, sourcePath: string, markdown: string): Promise<void> {
    const id = knowledgeDocumentId(projectId, sourcePath);
    let repositoryBody: string;
    try { repositoryBody = await readMarkdown(await realpath(directory), sourcePath); }
    catch { return; }
    const hash = markdownHash(markdown);
    if (markdownHash(repositoryBody) === hash) this.remember(id, hash);
  }

  private async inspect(projectId: string, directory: string, source: string) {
    const id = knowledgeDocumentId(projectId, source);
    const markdown = await readMarkdown(directory, source);
    const hash = markdownHash(markdown);
    const lookup = await this.invoke('projectContent.getDocument', { projectId, id });
    if (!lookup.ok && lookup.error.code !== 'DOCUMENT_NOT_FOUND') throw new Error(lookup.error.message);
    const current = lookup.ok ? projectDocumentSchema.parse(lookup.value) : undefined;
    const sourceTitle = titleFrom(markdown, source);
    const row: KnowledgeImportRow = {
      path: source, id, token: digest(JSON.stringify([directory, id, hash, current?.revision ?? 0])),
      status: 'new', category: current ? current.category ?? 'general' : categoryFrom(source, sourceTitle),
      module: current ? current.module ?? '' : source.split('/').slice(1, -1).join('/').slice(0, 120),
      title: current && current.title !== titleFrom(current.markdown, source) ? current.title : sourceTitle,
    };
    const workbenchHash = current && markdownHash(current.markdown);
    if (current && hash === workbenchHash) {
      row.status = 'unchanged';
      // Adopt an existing MCP dual-write when its repository and workbench bodies already agree.
      this.remember(id, hash);
    } else if (current) {
      const previous = this.baselines().prepare<[string], { markdown_hash: string }>(
        'SELECT markdown_hash FROM imported_documents WHERE id=?').get(id);
      row.status = previous?.markdown_hash === workbenchHash ? 'update' : 'conflict';
      if (row.status === 'conflict') row.reason = '工作台正文已有独立修改，请合并两边内容后重新扫描。';
    }
    return { row, markdown, hash, revision: current?.revision };
  }

  async preview(projectId: string, directory: string): Promise<KnowledgeImportPreview> {
    const root = await realpath(directory);
    const rows: KnowledgeImportRow[] = [];
    for await (const source of findMarkdown(root)) {
      try { rows.push((await this.inspect(projectId, root, source)).row); }
      catch (error) {
        rows.push({ path: source, id: knowledgeDocumentId(projectId, source), title: titleFrom('', source), category: 'general',
          module: '', status: 'unavailable', token: '', reason: errorMessage(error) });
      }
    }
    return { rows };
  }

  async apply(projectId: string, directory: string, input: unknown): Promise<KnowledgeImportResult> {
    const entries = knowledgeImportEntriesSchema.parse(input);
    const root = await realpath(directory);
    const result: KnowledgeImportResult = { created: 0, updated: 0, skipped: 0, errors: [] };
    for (const entry of entries) {
      try {
        const { row, markdown, hash, revision } = await this.inspect(projectId, root, entry.path);
        if (row.status === 'unchanged') { result.skipped++; continue; }
        if (row.reason) throw new Error(row.reason);
        if (row.token !== entry.token) throw new Error('来源文件、绑定目录或工作台文档已变化，请重新扫描。');
        const fields = { markdown, title: row.title, category: entry.category ?? row.category, module: entry.module ?? row.module };
        const saved = revision === undefined
          ? await this.invoke('projectContent.createDocument', { projectId, id: row.id, ...fields })
          : await this.invoke('projectContent.updateDocument', { projectId, id: row.id, expectedRevision: revision, changes: fields });
        if (!saved.ok) throw new Error(saved.error.message);
        this.remember(row.id, hash);
        if (revision === undefined) result.created++; else result.updated++;
      } catch (error) { result.errors.push({ path: entry.path, message: errorMessage(error) }); }
    }
    return result;
  }

  close() { this.store?.close(); this.store = undefined; }
}
