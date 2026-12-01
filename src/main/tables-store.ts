import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import {
  tableCustomTemplateSchema,
  tableDocumentSchema,
  tableSummarySchema,
} from '../contracts/tables';
import type {
  CreateTableInput,
  SaveTableTemplateInput,
  TableCommand,
  TableCustomTemplate,
  TableCustomTemplateSummary,
  TableDocument,
  TableHistoryState,
  TableSummary,
  UpdateTableMetaInput,
} from '../contracts/tables';
import {
  applyTableCommand,
  createStarterTable,
  duplicateTableDocument,
  toTableSummary,
} from '../core/tables-commands';
import { TableHistoryStack } from '../core/tables-history';
import { createTableFromCsv } from '../core/tables-import';
import {
  createTableFromBuiltinTemplate,
  extractCustomTemplate,
  instantiateCustomTemplate,
  toCustomTemplateSummary,
} from '../core/tables-templates';
import { readJsonFile, writeJsonFile } from './json-file';

export interface TablesStore {
  list(): Promise<TableSummary[]>;
  get(tableId: string): Promise<Result<TableDocument>>;
  create(input: CreateTableInput): Promise<Result<TableDocument>>;
  updateMeta(input: UpdateTableMetaInput): Promise<Result<TableSummary>>;
  duplicate(tableId: string): Promise<Result<TableDocument>>;
  remove(tableId: string): Promise<Result<null>>;
  apply(tableId: string, command: TableCommand): Promise<Result<TableDocument>>;
  undo(tableId: string): Promise<Result<TableDocument>>;
  redo(tableId: string): Promise<Result<TableDocument>>;
  history(tableId: string): Promise<Result<TableHistoryState>>;
  listTemplates(): Promise<TableCustomTemplateSummary[]>;
  saveTemplate(input: SaveTableTemplateInput): Promise<Result<TableCustomTemplateSummary>>;
  deleteTemplate(templateId: string): Promise<Result<null>>;
}

const indexFileSchema = z.strictObject({
  version: z.literal(1),
  items: z.array(tableSummarySchema),
});

const templatesFileSchema = z.strictObject({
  version: z.literal(1),
  items: z.array(tableCustomTemplateSchema),
});

function notFound(tableId: string): Result<never> {
  return { ok: false, error: { code: 'NOT_FOUND', writeOutcome: 'not_committed', taskId: tableId, message: '找不到这张表格。' } };
}

function fileFailure(message: string): Result<never> {
  return { ok: false, error: { code: 'FILE_OPERATION_FAILED', writeOutcome: 'not_committed', message } };
}

/**
 * Per-table atomic JSON persistence under `userData/tables/`.
 * Business rules live entirely in `src/core/tables-commands.ts`; swapping storage later only replaces this class.
 */
export class FileTablesStore implements TablesStore {
  private readonly indexPath: string;
  private readonly templatesPath: string;
  private initialized: Promise<void> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private summaries: TableSummary[] = [];
  private customTemplates: TableCustomTemplate[] = [];
  private readonly cache = new Map<string, TableDocument>();
  private readonly historyStack = new TableHistoryStack(50);

  constructor(private readonly directory: string) {
    this.indexPath = path.join(directory, 'index.json');
    this.templatesPath = path.join(directory, 'templates.json');
  }

  private docPath(tableId: string): string {
    return path.join(this.directory, `${tableId}.json`);
  }

  private ensureReady(): Promise<void> {
    return (this.initialized ??= this.bootstrap());
  }

  private async bootstrap(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    if (existsSync(this.templatesPath)) {
      const savedTemplates = await readJsonFile(this.templatesPath, templatesFileSchema);
      this.customTemplates = savedTemplates?.items ?? [];
    }
    if (!existsSync(this.indexPath)) {
      const now = new Date().toISOString();
      const starter = createStarterTable({ now });
      this.cache.set(starter.id, starter);
      this.summaries = [toTableSummary(starter)];
      await writeJsonFile(this.docPath(starter.id), starter);
      await writeJsonFile(this.indexPath, { version: 1, items: this.summaries });
      return;
    }
    const saved = await readJsonFile(this.indexPath, indexFileSchema);
    this.summaries = saved?.items ?? [];
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      await this.ensureReady();
      return work();
    });
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async loadDocument(tableId: string): Promise<TableDocument | undefined> {
    const cached = this.cache.get(tableId);
    if (cached) return cached;
    const loaded = await readJsonFile(this.docPath(tableId), tableDocumentSchema);
    if (loaded && loaded.id === tableId) {
      this.cache.set(tableId, loaded);
      return loaded;
    }
    return undefined;
  }

  private async saveIndex(): Promise<void> {
    await writeJsonFile(this.indexPath, { version: 1, items: this.summaries });
  }

  async list(): Promise<TableSummary[]> {
    await this.ensureReady();
    await this.queue;
    return structuredClone(this.summaries);
  }

  async get(tableId: string): Promise<Result<TableDocument>> {
    await this.ensureReady();
    await this.queue;
    const doc = await this.loadDocument(tableId);
    return doc ? success(structuredClone(doc)) : notFound(tableId);
  }

  create(input: CreateTableInput): Promise<Result<TableDocument>> {
    return this.enqueue(async () => {
      const now = new Date().toISOString();
      let doc: TableDocument;
      if (input.csvImport) {
        const csvRes = createTableFromCsv({
          name: input.name,
          csvText: input.csvImport.csvText,
          hasHeader: input.csvImport.hasHeader,
          icon: input.icon,
          group: input.group ?? null,
          projectId: input.projectId ?? null,
          now,
        });
        if (!csvRes.ok) return csvRes;
        doc = csvRes.value;
      } else if (input.customTemplateId) {
        const tpl = this.customTemplates.find((t) => t.id === input.customTemplateId);
        if (!tpl) {
          return {
            ok: false,
            error: {
              code: 'NOT_FOUND',
              writeOutcome: 'not_committed',
              taskId: input.customTemplateId,
              message: '找不到所选的自定义模板。',
            },
          };
        }
        doc = instantiateCustomTemplate(tpl, {
          name: input.name,
          icon: input.icon,
          group: input.group ?? null,
          projectId: input.projectId ?? null,
          now,
        });
      } else {
        doc = createTableFromBuiltinTemplate({
          template: input.template ?? 'blank',
          name: input.name,
          icon: input.icon,
          group: input.group,
          projectId: input.projectId ?? null,
          now,
        });
      }
      try {
        await writeJsonFile(this.docPath(doc.id), doc);
        this.cache.set(doc.id, doc);
        this.summaries = [...this.summaries, toTableSummary(doc)];
        await this.saveIndex();
        return success(structuredClone(doc));
      } catch {
        return fileFailure('无法创建表格文件，请稍后重试。');
      }
    });
  }

  updateMeta(input: UpdateTableMetaInput): Promise<Result<TableSummary>> {
    return this.enqueue(async () => {
      const doc = await this.loadDocument(input.tableId);
      if (!doc) return notFound(input.tableId);
      const now = new Date().toISOString();
      const updated: TableDocument = {
        ...doc,
        name: input.name !== undefined ? input.name.trim() : doc.name,
        icon: input.icon ?? doc.icon,
        group: input.group !== undefined ? input.group : doc.group,
        projectId: input.projectId !== undefined ? input.projectId : doc.projectId,
        updatedAt: now,
      };
      try {
        await writeJsonFile(this.docPath(updated.id), updated);
        this.cache.set(updated.id, updated);
        const summary = toTableSummary(updated);
        this.summaries = this.summaries.map((item) => (item.id === updated.id ? summary : item));
        await this.saveIndex();
        return success(structuredClone(summary));
      } catch {
        return fileFailure('无法保存表格属性，请稍后重试。');
      }
    });
  }

  duplicate(tableId: string): Promise<Result<TableDocument>> {
    return this.enqueue(async () => {
      const source = await this.loadDocument(tableId);
      if (!source) return notFound(tableId);
      const copy = duplicateTableDocument(source, new Date().toISOString());
      try {
        await writeJsonFile(this.docPath(copy.id), copy);
        this.cache.set(copy.id, copy);
        const summary = toTableSummary(copy);
        const idx = this.summaries.findIndex((item) => item.id === tableId);
        const next = [...this.summaries];
        if (idx >= 0) next.splice(idx + 1, 0, summary);
        else next.push(summary);
        this.summaries = next;
        await this.saveIndex();
        return success(structuredClone(copy));
      } catch {
        return fileFailure('无法复制表格，请稍后重试。');
      }
    });
  }

  remove(tableId: string): Promise<Result<null>> {
    return this.enqueue(async () => {
      if (!this.summaries.some((item) => item.id === tableId)) return notFound(tableId);
      const previous = this.summaries;
      this.summaries = this.summaries.filter((item) => item.id !== tableId);
      this.cache.delete(tableId);
      this.historyStack.clear(tableId);
      try {
        await this.saveIndex();
        await rm(this.docPath(tableId), { force: true });
        return success(null);
      } catch {
        this.summaries = previous;
        return fileFailure('无法删除表格文件，请稍后重试。');
      }
    });
  }

  apply(tableId: string, command: TableCommand): Promise<Result<TableDocument>> {
    return this.enqueue(async () => {
      const current = await this.loadDocument(tableId);
      if (!current) return notFound(tableId);
      const outcome = applyTableCommand(current, command, new Date().toISOString());
      if (!outcome.ok) return outcome;
      const next = outcome.value;
      try {
        await writeJsonFile(this.docPath(next.id), next);
        this.historyStack.record(tableId, current, next);
        this.cache.set(next.id, next);
        const summary = toTableSummary(next);
        this.summaries = this.summaries.map((item) => (item.id === next.id ? summary : item));
        await this.saveIndex();
        return success(structuredClone(next));
      } catch {
        return fileFailure('表格改动未能保存，请稍后重试。');
      }
    });
  }

  undo(tableId: string): Promise<Result<TableDocument>> {
    return this.enqueue(async () => {
      const current = await this.loadDocument(tableId);
      if (!current) return notFound(tableId);
      const restored = this.historyStack.undo(tableId, current);
      if (!restored) {
        return {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            writeOutcome: 'not_committed',
            message: '当前没有可撤销的操作。',
            issues: [{ field: 'history', message: '当前没有可撤销的操作。' }],
          },
        };
      }
      const next: TableDocument = {
        ...restored,
        name: current.name,
        icon: current.icon,
        group: current.group,
        projectId: current.projectId,
        updatedAt: new Date().toISOString(),
      };
      try {
        await writeJsonFile(this.docPath(next.id), next);
        this.cache.set(next.id, next);
        const summary = toTableSummary(next);
        this.summaries = this.summaries.map((item) => (item.id === next.id ? summary : item));
        await this.saveIndex();
        return success(structuredClone(next));
      } catch {
        return fileFailure('撤销失败，无法写回表格文件。');
      }
    });
  }

  redo(tableId: string): Promise<Result<TableDocument>> {
    return this.enqueue(async () => {
      const current = await this.loadDocument(tableId);
      if (!current) return notFound(tableId);
      const restored = this.historyStack.redo(tableId, current);
      if (!restored) {
        return {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            writeOutcome: 'not_committed',
            message: '当前没有可重做的操作。',
            issues: [{ field: 'history', message: '当前没有可重做的操作。' }],
          },
        };
      }
      const next: TableDocument = {
        ...restored,
        name: current.name,
        icon: current.icon,
        group: current.group,
        projectId: current.projectId,
        updatedAt: new Date().toISOString(),
      };
      try {
        await writeJsonFile(this.docPath(next.id), next);
        this.cache.set(next.id, next);
        const summary = toTableSummary(next);
        this.summaries = this.summaries.map((item) => (item.id === next.id ? summary : item));
        await this.saveIndex();
        return success(structuredClone(next));
      } catch {
        return fileFailure('重做失败，无法写回表格文件。');
      }
    });
  }

  async history(tableId: string): Promise<Result<TableHistoryState>> {
    await this.ensureReady();
    await this.queue;
    if (!this.summaries.some((item) => item.id === tableId)) return notFound(tableId);
    return success(this.historyStack.state(tableId));
  }

  async listTemplates(): Promise<TableCustomTemplateSummary[]> {
    await this.ensureReady();
    await this.queue;
    return this.customTemplates.map(toCustomTemplateSummary);
  }

  saveTemplate(input: SaveTableTemplateInput): Promise<Result<TableCustomTemplateSummary>> {
    return this.enqueue(async () => {
      if (this.customTemplates.length >= 60) {
        return {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            writeOutcome: 'not_committed',
            message: '最多保存 60 个自定义模板，请先清理旧模板。',
            issues: [{ field: 'name', message: '模板数量已达上限' }],
          },
        };
      }
      const source = await this.loadDocument(input.tableId);
      if (!source) return notFound(input.tableId);
      const tpl = extractCustomTemplate(source, {
        name: input.name,
        description: input.description ?? null,
        includeRows: input.includeRows ?? false,
        now: new Date().toISOString(),
      });
      const next = [...this.customTemplates, tpl];
      try {
        await writeJsonFile(this.templatesPath, { version: 1, items: next });
        this.customTemplates = next;
        return success(toCustomTemplateSummary(tpl));
      } catch {
        return fileFailure('无法保存自定义模板，请稍后重试。');
      }
    });
  }

  deleteTemplate(templateId: string): Promise<Result<null>> {
    return this.enqueue(async () => {
      if (!this.customTemplates.some((t) => t.id === templateId)) {
        return {
          ok: false,
          error: {
            code: 'NOT_FOUND',
            writeOutcome: 'not_committed',
            taskId: templateId,
            message: '找不到要删除的模板。',
          },
        };
      }
      const next = this.customTemplates.filter((t) => t.id !== templateId);
      try {
        await writeJsonFile(this.templatesPath, { version: 1, items: next });
        this.customTemplates = next;
        return success(null);
      } catch {
        return fileFailure('无法删除自定义模板，请稍后重试。');
      }
    });
  }
}
