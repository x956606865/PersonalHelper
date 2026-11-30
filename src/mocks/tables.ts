import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { TableDocument, TablesClient } from '../contracts/tables';
import {
  applyTableCommand,
  createBlankTable,
  createStarterTable,
  duplicateTableDocument,
  toTableSummary,
} from '../core/tables-commands';

export function createMockTablesClient(seed?: TableDocument[]): TablesClient {
  const now = () => new Date().toISOString();
  const docs = new Map<string, TableDocument>();
  const order: string[] = [];
  const listeners = new Set<() => void>();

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
      const doc = input.template === 'starter'
        ? { ...createStarterTable({ now: now() }), name: input.name.trim() }
        : createBlankTable({
            name: input.name,
            icon: input.icon,
            group: input.group ?? null,
            projectId: input.projectId ?? null,
            now: now(),
          });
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
      docs.set(tableId, res.value);
      notify();
      return success(structuredClone(res.value));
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
