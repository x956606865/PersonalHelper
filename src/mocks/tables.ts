import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { TableCustomTemplate, TableDocument, TablesClient } from '../contracts/tables';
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

export function createMockTablesClient(seed?: TableDocument[]): TablesClient {
  const now = () => new Date().toISOString();
  const docs = new Map<string, TableDocument>();
  const order: string[] = [];
  const customTemplates: TableCustomTemplate[] = [];
  const listeners = new Set<() => void>();
  const historyStack = new TableHistoryStack(50);

  for (const doc of seed ?? [createStarterTable({ now: now() })]) {
    docs.set(doc.id, structuredClone(doc));
    order.push(doc.id);
  }

  const notify = () => { for (const fn of listeners) fn(); };
  const missing = (tableId: string): Result<never> => ({
    ok: false,
    error: { code: 'NOT_FOUND', writeOutcome: 'not_committed', taskId: tableId, message: '找不到这张表格。' },
  });

  return {
    async list() {
      return success(order.map((id) => toTableSummary(docs.get(id)!)));
    },
    async get(tableId) {
      const doc = docs.get(tableId);
      return doc ? success(structuredClone(doc)) : missing(tableId);
    },
    async create(input) {
      const ts = now();
      let doc: TableDocument;
      if (input.csvImport) {
        const csvRes = createTableFromCsv({
          name: input.name,
          csvText: input.csvImport.csvText,
          hasHeader: input.csvImport.hasHeader,
          icon: input.icon,
          group: input.group ?? null,
          projectId: input.projectId ?? null,
          now: ts,
        });
        if (!csvRes.ok) return csvRes;
        doc = csvRes.value;
      } else if (input.customTemplateId) {
        const tpl = customTemplates.find((t) => t.id === input.customTemplateId);
        if (!tpl) return missing(input.customTemplateId);
        doc = instantiateCustomTemplate(tpl, {
          name: input.name,
          icon: input.icon,
          group: input.group ?? null,
          projectId: input.projectId ?? null,
          now: ts,
        });
      } else {
        doc = createTableFromBuiltinTemplate({
          template: input.template ?? 'blank',
          name: input.name,
          icon: input.icon,
          group: input.group,
          projectId: input.projectId ?? null,
          now: ts,
        });
      }
      docs.set(doc.id, doc);
      order.push(doc.id);
      notify();
      return success(structuredClone(doc));
    },
    async updateMeta(input) {
      const doc = docs.get(input.tableId);
      if (!doc) return missing(input.tableId);
      const updated: TableDocument = {
        ...doc,
        name: input.name !== undefined ? input.name.trim() : doc.name,
        icon: input.icon ?? doc.icon,
        group: input.group !== undefined ? input.group : doc.group,
        projectId: input.projectId !== undefined ? input.projectId : doc.projectId,
        updatedAt: now(),
      };
      docs.set(updated.id, updated);
      notify();
      return success(toTableSummary(updated));
    },
    async duplicate(tableId) {
      const src = docs.get(tableId);
      if (!src) return missing(tableId);
      const copy = duplicateTableDocument(src, now());
      docs.set(copy.id, copy);
      const idx = order.indexOf(tableId);
      if (idx >= 0) order.splice(idx + 1, 0, copy.id);
      else order.push(copy.id);
      notify();
      return success(structuredClone(copy));
    },
    async remove(tableId) {
      if (!docs.has(tableId)) return missing(tableId);
      docs.delete(tableId);
      historyStack.clear(tableId);
      const idx = order.indexOf(tableId);
      if (idx >= 0) order.splice(idx, 1);
      notify();
      return success(null);
    },
    async apply(tableId, command) {
      const doc = docs.get(tableId);
      if (!doc) return missing(tableId);
      const res = applyTableCommand(doc, command, now());
      if (!res.ok) return res;
      historyStack.record(tableId, doc, res.value);
      docs.set(tableId, res.value);
      notify();
      return success(structuredClone(res.value));
    },
    async undo(tableId) {
      const doc = docs.get(tableId);
      if (!doc) return missing(tableId);
      const restored = historyStack.undo(tableId, doc);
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
      const next = {
        ...restored,
        name: doc.name,
        icon: doc.icon,
        group: doc.group,
        projectId: doc.projectId,
        updatedAt: now(),
      };
      docs.set(tableId, next);
      notify();
      return success(structuredClone(next));
    },
    async redo(tableId) {
      const doc = docs.get(tableId);
      if (!doc) return missing(tableId);
      const restored = historyStack.redo(tableId, doc);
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
      const next = {
        ...restored,
        name: doc.name,
        icon: doc.icon,
        group: doc.group,
        projectId: doc.projectId,
        updatedAt: now(),
      };
      docs.set(tableId, next);
      notify();
      return success(structuredClone(next));
    },
    async history(tableId) {
      if (!docs.has(tableId)) return missing(tableId);
      return success(historyStack.state(tableId));
    },
    async listTemplates() {
      return success(customTemplates.map(toCustomTemplateSummary));
    },
    async saveTemplate(input) {
      const src = docs.get(input.tableId);
      if (!src) return missing(input.tableId);
      const tpl = extractCustomTemplate(src, {
        name: input.name,
        description: input.description ?? null,
        includeRows: input.includeRows ?? false,
        now: now(),
      });
      customTemplates.push(tpl);
      notify();
      return success(toCustomTemplateSummary(tpl));
    },
    async deleteTemplate(templateId) {
      const idx = customTemplates.findIndex((t) => t.id === templateId);
      if (idx < 0) return missing(templateId);
      customTemplates.splice(idx, 1);
      notify();
      return success(null);
    },
    async copyText() {
      return success(null);
    },
    async openLink() {
      return success(null);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
